import { checkRequestText, matchCheckResult, type CheckMessageReading, type CheckRequestSpec } from "../rules/check-request.ts";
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
  flags?: { pf2e?: { context?: { type?: unknown; options?: unknown; domains?: unknown; dc?: { value?: unknown } | null } } };
};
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

function newRequestId(): string {
  return foundry.utils.randomID(16).toLowerCase().replace(/[^a-z0-9]/g, "0");
}

/** Posts the request, spoken by the character and whispered to its owners and the GMs. */
export async function postCheckRequest(input: Omit<CheckRequestSpec, "requestId"> & { actorUuid: string; label: string }): Promise<string> {
  const actor = actorOf(input.actorUuid);
  if (!actor) throw new Error("missing-actor");
  const requestId = newRequestId();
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
  const context = message.flags?.pf2e?.context;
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
