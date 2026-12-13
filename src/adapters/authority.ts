import { CALENDAR_PROPOSAL_FLAG, MODULE_ID, PROPOSAL_FLAG_KEYS } from "../constants.ts";
import type { CalendarProposal } from "../domain/plan-proposals.ts";
import type { ActivityMode, ProposalPayload } from "../domain/types.ts";
import { ACTIVITY_MODES, DomainError } from "../domain/types.ts";
import type { SlotProposal } from "../ui/manager/view-model.ts";
import { resolveActor } from "./pf2e.ts";

/**
 * How a player's request reaches the GM, and what can be trusted about it.
 *
 * A player cannot write the module's state (see storage.ts). To ask for something they write a
 * PROPOSAL into a flag on an actor they own. That write goes through Foundry's ordinary document
 * update path, where the server checks the user's ownership of that actor before accepting it
 * (dist/database/backend/server-backend.mjs, `canUserModify`). So:
 *
 *  - WHICH ACTOR a proposal is about is not something the client tells us. It is the document the
 *    proposal sits on, and the server only let an owner put it there.
 *  - WHO wrote it is known when this client watched the write arrive: the server stamps every
 *    document operation with the session's user ID before broadcasting it, and that is the
 *    `userId` argument of the `updateActor` hook. It is not known after a reload, and is then
 *    recorded as unknown rather than guessed.
 *  - EVERYTHING ELSE in the proposal is untrusted input, validated by the GM's client before use.
 *
 * No socket messages are used. A socket payload proves nothing about its sender and is not relied on.
 *
 * A proposal is not secret: actor flags are readable by every client.
 */

const MODES: readonly ActivityMode[] = ACTIVITY_MODES;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readSlot(actor: FoundryActor, mode: ActivityMode): unknown {
  return actor.flags[MODULE_ID]?.[PROPOSAL_FLAG_KEYS[mode]];
}

/** Remembers, for this session only, which user the server reported for each proposal write. */
export class AttestationTracker {
  readonly #seen = new Map<string, { userId: string; proposalId: unknown }>();

  static #key(actorUuid: string, mode: ActivityMode | "calendar"): string {
    return `${actorUuid}|${mode}`;
  }

  /**
   * Call from the `updateActor` hook. `userId` must be the hook's own fourth argument (set by the
   * server), never a value taken from document data.
   */
  observe(actor: FoundryActor, changed: unknown, userId: string): void {
    const scope = isRecord(changed) && isRecord(changed.flags) ? changed.flags[MODULE_ID] : undefined;
    if (!isRecord(scope)) return;
    for (const mode of MODES) {
      if (!Object.hasOwn(scope, PROPOSAL_FLAG_KEYS[mode])) continue;
      const key = AttestationTracker.#key(actor.uuid, mode);
      const raw = readSlot(actor, mode);
      if (isRecord(raw)) this.#seen.set(key, { userId, proposalId: raw.id });
      else this.#seen.delete(key);
    }
    if (Object.hasOwn(scope, CALENDAR_PROPOSAL_FLAG) || Object.hasOwn(scope, `-=${CALENDAR_PROPOSAL_FLAG}`)) {
      const key = AttestationTracker.#key(actor.uuid, "calendar");
      const raw = actor.flags[MODULE_ID]?.[CALENDAR_PROPOSAL_FLAG];
      if (isRecord(raw)) this.#seen.set(key, { userId, proposalId: raw.id });
      else this.#seen.delete(key);
    }
  }

  /** The attested author of the proposal currently in the slot, or null if this client did not see it written. */
  lookup(actorUuid: string, mode: ActivityMode | "calendar", raw: unknown): string | null {
    const seen = this.#seen.get(AttestationTracker.#key(actorUuid, mode));
    if (!seen || !isRecord(raw) || raw.id !== seen.proposalId) return null;
    return seen.userId;
  }
}

export interface ProposalChange {
  /** The slot that changed: an activity request for a mode, or a downtime calendar plan. */
  slot: ActivityMode | "calendar";
  /** "set": a proposal is in the slot now. "cleared": the slot was emptied (withdrawn, accepted or rejected). */
  state: "set" | "cleared";
  /** The proposal now in the slot (raw, unvalidated), when set. */
  raw: unknown;
}

/** True when an update's flag scope names a key: set, or removed (Foundry's `-=key` and `==key` forms). */
function mentions(scope: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(scope, key) || Object.hasOwn(scope, `-=${key}`) || Object.hasOwn(scope, `==${key}`);
}

/**
 * Which proposal slots an actor update touched, read from the actor as it is after the update.
 * Call from the `updateActor` hook, to tell a GM that a request arrived and a player that theirs
 * was answered. Tells nothing about who wrote it: use the hook's own `userId` for that.
 */
export function proposalChanges(actor: Pick<FoundryActor, "flags">, changed: unknown): ProposalChange[] {
  const scope = isRecord(changed) && isRecord(changed.flags) ? changed.flags[MODULE_ID] : undefined;
  if (!isRecord(scope)) return [];
  const slots: [ProposalChange["slot"], string][] = [...MODES.map((mode): [ProposalChange["slot"], string] => [mode, PROPOSAL_FLAG_KEYS[mode]]), ["calendar", CALENDAR_PROPOSAL_FLAG]];
  const changes: ProposalChange[] = [];
  for (const [slot, key] of slots) {
    if (!mentions(scope, key)) continue;
    const raw = actor.flags[MODULE_ID]?.[key];
    changes.push(isRecord(raw) ? { slot, state: "set", raw } : { slot, state: "cleared", raw: null });
  }
  return changes;
}

/** Reads the pending proposals on the given actors. Contents are raw and unvalidated. */
export function readProposals(actorUuids: readonly string[], attestations: AttestationTracker): SlotProposal[] {
  const proposals: SlotProposal[] = [];
  for (const uuid of new Set(actorUuids)) {
    const actor = resolveActor(uuid);
    if (!actor) continue;
    for (const mode of MODES) {
      const raw = readSlot(actor, mode);
      if (raw === undefined || raw === null) continue;
      proposals.push({ actorUuid: uuid, slot: mode, raw, attestedUserId: attestations.lookup(uuid, mode, raw) });
    }
  }
  return proposals;
}

/** Player side: writes a proposal onto an actor the current user owns. The server enforces ownership. */
export async function writeProposal(actorUuid: string, payload: ProposalPayload): Promise<void> {
  const actor = resolveActor(actorUuid);
  if (!actor) throw new DomainError("missing-actor", "That actor no longer exists.");
  if (!actor.isOwner) throw new DomainError("not-permitted", "You do not own that actor.");
  await actor.setFlag(MODULE_ID, PROPOSAL_FLAG_KEYS[payload.mode], payload);
}

/** Removes a proposal slot. Allowed for the actor's owners (withdraw) and for GMs (after processing). */
export async function clearProposal(actorUuid: string, mode: ActivityMode): Promise<void> {
  const actor = resolveActor(actorUuid);
  if (!actor) return;
  if (readSlot(actor, mode) === undefined) return;
  await actor.unsetFlag(MODULE_ID, PROPOSAL_FLAG_KEYS[mode]);
}

/** True when the named user currently owns the actor. Re-checked by the GM's client at execution time. */
export function userOwnsActor(userId: string, actorUuid: string): boolean {
  const user = game.users.get(userId);
  const actor = resolveActor(actorUuid);
  return Boolean(user && actor && actor.testUserPermission(user, CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER));
}

/* ---------------------------------------- Calendar proposals ---------------------------------------- */

/** Reads players' proposed calendar days on the given actors. Raw and unvalidated. */
export function readCalendarProposals(actorUuids: readonly string[], attestations: AttestationTracker): { actorUuid: string; raw: unknown; attestedUserId: string | null }[] {
  const found: { actorUuid: string; raw: unknown; attestedUserId: string | null }[] = [];
  for (const uuid of new Set(actorUuids)) {
    const actor = resolveActor(uuid);
    const raw = actor?.flags[MODULE_ID]?.[CALENDAR_PROPOSAL_FLAG];
    if (raw === undefined || raw === null) continue;
    found.push({ actorUuid: uuid, raw, attestedUserId: attestations.lookup(uuid, "calendar", raw) });
  }
  return found;
}

/** Player side: writes proposed days onto an actor the current user owns. The server enforces ownership. */
export async function writeCalendarProposal(actorUuid: string, payload: CalendarProposal): Promise<void> {
  const actor = resolveActor(actorUuid);
  if (!actor) throw new DomainError("missing-actor", "That actor no longer exists.");
  if (!actor.isOwner) throw new DomainError("not-permitted", "You do not own that actor.");
  await actor.setFlag(MODULE_ID, CALENDAR_PROPOSAL_FLAG, payload);
}

export async function clearCalendarProposal(actorUuid: string): Promise<void> {
  const actor = resolveActor(actorUuid);
  if (!actor || actor.flags[MODULE_ID]?.[CALENDAR_PROPOSAL_FLAG] === undefined) return;
  await actor.unsetFlag(MODULE_ID, CALENDAR_PROPOSAL_FLAG);
}
