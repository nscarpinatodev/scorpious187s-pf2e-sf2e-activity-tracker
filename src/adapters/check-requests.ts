import { checkRequestText, matchCheckResult, matchReroll, requestOption, type CheckMessageReading, type CheckRequestSpec, type RerollKeep } from "../rules/check-request.ts";
import type { CheckResult } from "../rules/planners.ts";
import { logError } from "./foundry.ts";

/**
 * Posting a check request to the players who own a character, and catching their roll.
 * Uses only the system's inline check and core chat messages (see src/rules/check-request.ts).
 * Runs on the GM's client.
 */

type UserLike = { id: string; name: string; isGM: boolean; active: boolean };
type ActorLike = { uuid: string; name: string; testUserPermission(user: UserLike, level: string): boolean };
type RollLike = { constructor: { name: string }; total?: unknown; naturalResult?: unknown; degreeOfSuccess?: unknown };
type MessageLike = {
  id: string;
  actor?: { uuid?: string } | null;
  author?: UserLike | null;
  rolls?: RollLike[];
  /** The system's own flag scope: `pf2e` in pf2e worlds, `sf2e` in sf2e worlds (runtime-checked, sf2e 1.7.2). */
  flags?: Record<string, { context?: CheckContext } | undefined>;
};
type CheckContext = { type?: unknown; options?: unknown; domains?: unknown; dc?: { value?: unknown } | null };

/**
 * The check context the system stores on a roll's chat message. Each system uses its own flag scope:
 * pf2e writes `flags.pf2e.context`, sf2e 1.7.2 writes `flags.sf2e.context` (observed at runtime, Run 11).
 */
export function checkContext(message: { flags?: Record<string, { context?: CheckContext } | undefined> } | null | undefined, systemId: string = game.system.id): CheckContext | undefined {
  return message?.flags?.[systemId]?.context;
}
type ChatMessageClass = {
  create(data: Record<string, unknown>): Promise<unknown>;
  getSpeaker(options: { actor: unknown }): Record<string, unknown>;
};

function actorOf(uuid: string): ActorLike | null {
  try {
    return (fromUuidSync(uuid, { strict: false }) as ActorLike | null) ?? null;
  } catch {
    return null;
  }
}

/** Connected players (not GMs) who own the character and so can roll for it. */
export function rollersFor(actorUuid: string): { id: string; name: string }[] {
  const actor = actorOf(actorUuid);
  if (!actor) return [];
  return (game.users.filter((u) => u.active && !u.isGM) as unknown as UserLike[])
    .filter((u) => actor.testUserPermission(u, "OWNER"))
    .map((u) => ({ id: u.id, name: u.name }));
}

/** A new marker for a check, added to its roll options so its card and any reroll can be found. */
export function newCheckMarker(): string {
  return foundry.utils.randomID(16).toLowerCase().replace(/[^a-z0-9]/g, "0");
}
const newRequestId = newCheckMarker;

/** Posts the request, spoken by the character and whispered to its owners and the GMs. */
export async function postCheckRequest(input: Omit<CheckRequestSpec, "requestId"> & { actorUuid: string; label: string; requestId?: string }): Promise<string> {
  const actor = actorOf(input.actorUuid);
  if (!actor) throw new Error("missing-actor");
  const requestId = input.requestId ?? newRequestId();
  const text = checkRequestText({ requestId, statistic: input.statistic, dc: input.dc, secret: input.secret, actionSlug: input.actionSlug });
  const recipients = (game.users.filter(() => true) as unknown as UserLike[]).filter((u) => u.isGM || actor.testUserPermission(u, "OWNER")).map((u) => u.id);
  const ChatMessage = getDocumentClass("ChatMessage") as unknown as ChatMessageClass;
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor: `<h4 class="action"><strong>${foundry.utils.escapeHTML(input.label)}</strong></h4>`,
    content: `<p>${text}</p>`,
    whisper: recipients,
  });
  return requestId;
}

function read(message: MessageLike, actorUuid: string): CheckMessageReading {
  const context = checkContext(message);
  const roll = message.rolls?.[0];
  const author = message.author ?? null;
  const actor = actorOf(actorUuid);
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
  const dc = context?.dc?.value;
  return {
    actorUuid: message.actor?.uuid ?? null,
    authorMayRoll: !!author && (author.isGM || (!!actor && actor.testUserPermission(author, "OWNER"))),
    authorName: author?.name ?? "",
    contextType: typeof context?.type === "string" ? context.type : null,
    options: strings(context?.options),
    domains: strings(context?.domains),
    dc: typeof dc === "number" ? dc : null,
    total: typeof roll?.total === "number" ? roll.total : null,
    natural: typeof roll?.naturalResult === "number" ? roll.naturalResult : null,
    degree: roll?.degreeOfSuccess,
    isCheckRoll: roll?.constructor?.name === "CheckRoll",
  };
}

/** What a chat message says about a check, judged against the actor it speaks for. */
export function readCheckMessage(message: unknown): CheckMessageReading | null {
  const m = message as MessageLike;
  const actorUuid = m?.actor?.uuid;
  if (typeof actorUuid !== "string") return null;
  return read(m, actorUuid);
}

export interface CheckWait {
  /** Resolves with the player's roll, or null if cancelled. */
  result: Promise<{ check: CheckResult; rolledBy: string } | null>;
  cancel(): void;
}

/**
 * Listens for the answering roll. Only the first acceptable roll counts; a roll that carries the
 * request's marker but fails a check (another character, someone without permission, a different
 * skill or DC) is logged and ignored.
 */
export function waitForCheck(expected: { requestId: string; actorUuid: string; statistic: string; dc: number | null; secret: boolean }): CheckWait {
  let hookId: number | null = null;
  let settle: (value: { check: CheckResult; rolledBy: string } | null) => void = () => undefined;
  const result = new Promise<{ check: CheckResult; rolledBy: string } | null>((resolve) => (settle = resolve));
  const stop = () => {
    if (hookId !== null) Hooks.off("createChatMessage", hookId);
    hookId = null;
  };
  hookId = Hooks.on("createChatMessage", ((message: MessageLike) => {
    try {
      const match = matchCheckResult(read(message, expected.actorUuid), expected);
      if (match === null) return;
      if (!match.ok) {
        logError(`Ignored a roll for check request ${expected.requestId}: ${match.reason}.`);
        return;
      }
      stop();
      settle({ check: match.check, rolledBy: match.rolledBy });
    } catch (error) {
      logError("Could not read a rolled check.", error);
    }
  }) as never);
  return {
    result,
    cancel: () => {
      stop();
      settle(null);
    },
  };
}

/* ---------------------------------------- Rerolls ---------------------------------------- */

type ResourceActor = {
  isOfType?(type: string): boolean;
  master?: ResourceActor | null;
  getResource?(slug: string): { slug: string; value: number } | null;
  updateResource?(slug: string, value: number): Promise<unknown>;
};
type CardLike = MessageLike & { isRerollable?: boolean };
type CheckClass = { rerollFromMessage?(message: unknown, options: { resource?: string; keep?: RerollKeep }): Promise<unknown> };

/** Resources the system's reroll can spend (pf2e 8.7.2, CheckPF2e.rerollFromMessage). */
export const REROLL_RESOURCES = ["hero-points", "mythic-points"] as const;

/** The character whose resources pay for a reroll: a familiar's rerolls use its master's (as the system does). */
function payer(actorUuid: string): ResourceActor | null {
  const actor = actorOf(actorUuid) as unknown as ResourceActor | null;
  if (!actor) return null;
  return actor.isOfType?.("familiar") ? (actor.master ?? null) : actor;
}

/** How many of a resource the character has, or null when the sheet has none. */
export function resourceValue(actorUuid: string, resource: string): number | null {
  const value = payer(actorUuid)?.getResource?.(resource)?.value;
  return typeof value === "number" ? value : null;
}

/** Spends one of a resource with the system's own helper, as its reroll does. */
export async function spendResource(actorUuid: string, resource: string): Promise<void> {
  const actor = payer(actorUuid);
  const value = resourceValue(actorUuid, resource);
  if (!actor?.updateResource || value === null || value < 1) throw new Error("no-resource");
  await actor.updateResource(resource, value - 1);
}

/** The latest chat card of a check the module took, found by its marker; null when none is posted. */
export function findCheckCard(requestId: string): CardLike | null {
  const marker = requestOption(requestId);
  const messages = (game as unknown as { messages: { contents: CardLike[] } }).messages.contents;
  for (let i = messages.length - 1; i >= 0; i--) {
    const options = checkContext(messages[i])?.options;
    if (Array.isArray(options) && options.includes(marker)) return messages[i]!;
  }
  return null;
}

export interface RerollChoice {
  resource: string | null;
  keep: RerollKeep;
}

function systemCheck(): CheckClass | null {
  const check = (game as unknown as { pf2e?: { Check?: CheckClass } }).pf2e?.Check;
  return typeof check?.rerollFromMessage === "function" ? check : null;
}

/**
 * The rerolls the system offers for a check: on its chat card when there is one (the system's own
 * menu: a Hero Point or Mythic Point keeps the new roll; otherwise keep new, higher or lower), or,
 * for a secret check with no card, a Hero Point and the plain rerolls. None once rerolled.
 */
export function rerollChoices(actorUuid: string, card: CardLike | null): RerollChoice[] {
  if (card && (card.isRerollable !== true || !systemCheck())) return [];
  // A Mythic Point reroll changes the proficiency modifier (the system does that on the card), so
  // without a card only a Hero Point is offered.
  const resources = REROLL_RESOURCES.filter((r) => (card !== null || r === "hero-points") && (resourceValue(actorUuid, r) ?? 0) > 0);
  return [...resources.map((resource) => ({ resource, keep: "new" as const })), ...(["new", "lower", "higher"] as const).map((keep) => ({ resource: null, keep }))];
}

/** Rerolls a check's card with the system's reroll; the new card is caught by watchRerolls. */
export async function rerollCard(card: CardLike, choice: RerollChoice): Promise<void> {
  const check = systemCheck();
  if (!check) throw new Error("unsupported");
  await check.rerollFromMessage!(card, choice.resource ? { resource: choice.resource } : { keep: choice.keep });
}

export interface RerollWatch {
  /** The accepted reroll, once one has arrived. */
  latest(): { check: CheckResult; rolledBy: string } | null;
  /** Called once when a reroll is accepted. */
  onReroll(listener: () => void): void;
  stop(): void;
}

/**
 * Listens for the system's reroll of a check the module took, made from the card's chat menu by
 * the player or a GM. Accepts one reroll, after the checks in matchReroll; a resource it claims to
 * have spent must really have gone down since the check was taken.
 */
export function watchRerolls(expected: { requestId: string; actorUuid: string; statistic: string; dc: number | null; secret: boolean }): RerollWatch {
  const before = new Map(REROLL_RESOURCES.map((r) => [r, resourceValue(expected.actorUuid, r)]));
  const spent = (resource: string) => {
    const was = before.get(resource as (typeof REROLL_RESOURCES)[number]);
    const now = resourceValue(expected.actorUuid, resource);
    return typeof was === "number" && typeof now === "number" && now < was;
  };
  let accepted: { check: CheckResult; rolledBy: string } | null = null;
  const listeners: (() => void)[] = [];
  let hookId: number | null = Hooks.on("createChatMessage", ((message: MessageLike) => {
    try {
      const match = matchReroll(read(message, expected.actorUuid), expected, spent);
      if (match === null) return;
      if (!match.ok) {
        logError(`Ignored a roll for check ${expected.requestId}: ${match.reason}.`);
        return;
      }
      stop();
      accepted = { check: match.check, rolledBy: match.rolledBy };
      for (const listener of listeners.splice(0)) listener();
    } catch (error) {
      logError("Could not read a rerolled check.", error);
    }
  }) as never);
  function stop() {
    if (hookId !== null) Hooks.off("createChatMessage", hookId);
    hookId = null;
  }
  return {
    latest: () => accepted,
    onReroll: (listener) => {
      if (accepted) listener();
      else listeners.push(listener);
    },
    stop,
  };
}
