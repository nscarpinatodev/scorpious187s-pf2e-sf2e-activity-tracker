import type { Degree } from "../domain/types.ts";
import { isDegree } from "../domain/validation.ts";
import type { CheckResult } from "./planners.ts";

/**
 * Asking a player to roll a check with the system's own inline check.
 *
 * The request is the PF2e `@Check` the system's GM "check prompt" posts (pf2e 8.7.2,
 * CheckPromptGenerator): `@Check[<statistic>|dc:<n>|traits:<…>]`, plus
 *  - `options:<marker>`: added to the roll's options (`extraRollOptions`), so the answering roll can
 *    be told apart from any other roll;
 *  - `roller:self`: the click rolls for the message's speaker, and only for a user who may update
 *    that actor (InlineRollLinks), so the right character rolls;
 *  - `showDC:gm` for a secret check, so the DC stays hidden from players.
 * With the `secret` trait the system makes a player's roll a blind roll: only GMs see the result
 * (`messageMode = "blind"`, CheckPF2e.roll). Like every Foundry blind roll, the numbers still reach
 * the rolling player's browser; the module then stores the details GM-only, as for its own rolls.
 *
 * Pure: no Foundry globals here.
 */

export const REQUEST_OPTION_PREFIX = "pf2eam:request:";

export interface CheckRequestSpec {
  requestId: string;
  statistic: string;
  dc: number | null;
  secret: boolean;
  /** The system action slug (for example "treat-wounds"), added as an `action:` trait. */
  actionSlug: string | null;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REQUEST_ID = /^[a-z0-9]{16}$/;

export function requestOption(requestId: string): string {
  return `${REQUEST_OPTION_PREFIX}${requestId}`;
}

/** The `@Check` text for a request. Every value is validated, so nothing else can be injected. */
export function checkRequestText(spec: CheckRequestSpec): string {
  if (!REQUEST_ID.test(spec.requestId)) throw new Error("invalid-request-id");
  if (!SLUG.test(spec.statistic)) throw new Error("invalid-statistic");
  if (spec.dc !== null && (!Number.isSafeInteger(spec.dc) || spec.dc < 0 || spec.dc > 200)) throw new Error("invalid-dc");
  if (spec.actionSlug !== null && !SLUG.test(spec.actionSlug)) throw new Error("invalid-action");
  const traits = [...(spec.actionSlug ? [`action:${spec.actionSlug}`] : []), ...(spec.secret ? ["secret"] : [])];
  const params = [
    spec.statistic,
    spec.dc === null ? null : `dc:${spec.dc}`,
    traits.length ? `traits:${traits.join(",")}` : null,
    `options:${requestOption(spec.requestId)}`,
    "roller:self",
    spec.secret ? "showDC:gm" : null,
  ].filter((p): p is string => p !== null);
  return `@Check[${params.join("|")}]`;
}

/** What the module reads from a chat message. Mirrors ChatMessagePF2e and CheckRoll fields. */
export interface CheckMessageReading {
  actorUuid: string | null;
  /** The posting user may roll for that actor (an owner, or a GM). */
  authorMayRoll: boolean;
  authorName: string;
  contextType: string | null;
  options: readonly string[];
  /** The statistic the roll used, when the system records it (`context.domains`). */
  domains: readonly string[];
  dc: number | null;
  total: number | null;
  natural: number | null;
  degree: unknown;
  isCheckRoll: boolean;
}

export type CheckMatch = { ok: true; check: CheckResult; rolledBy: string } | { ok: false; reason: string } | null;

/**
 * Whether a chat message is the answer to a request. Null when it is not about this request at all;
 * a reason when it carries the request's marker but cannot be accepted. Never trusts the message to
 * say who it is for: the actor, the roller's permission, the statistic and the DC are all checked.
 */
export function matchCheckResult(
  message: CheckMessageReading,
  expected: { requestId: string; actorUuid: string; statistic: string; dc: number | null; secret: boolean },
): CheckMatch {
  if (!message.options.includes(requestOption(expected.requestId))) return null;
  if (!message.isCheckRoll || !["skill-check", "perception-check"].includes(message.contextType ?? "")) return { ok: false, reason: "not-a-check" };
  if (message.actorUuid !== expected.actorUuid) return { ok: false, reason: "wrong-actor" };
  if (!message.authorMayRoll) return { ok: false, reason: "not-permitted" };
  if (!message.domains.includes(expected.statistic)) return { ok: false, reason: "wrong-statistic" };
  if (expected.dc !== null && message.dc !== expected.dc) return { ok: false, reason: "wrong-dc" };
  if (typeof message.total !== "number") return { ok: false, reason: "no-total" };
  const degree: Degree | null = isDegree(message.degree) ? message.degree : null;
  return {
    ok: true,
    rolledBy: message.authorName,
    check: {
      statistic: expected.statistic,
      dc: expected.dc,
      total: message.total,
      natural: message.natural,
      degree: expected.dc === null ? null : degree,
      secret: expected.secret,
    },
  };
}

/* ---------------------------------------- Rerolls ---------------------------------------- */

/**
 * The system's reroll (pf2e 8.7.2, CheckPF2e.rerollFromMessage) deletes the check's chat card and
 * posts a new one with the same context, plus the roll options `check:reroll` and, when a resource
 * was spent, `check:reroll:<resource>` (`hero-points`, `mythic-points`). The new card's roll is the
 * one kept (new, higher or lower), with the system's degree of success. The marker added to the
 * first roll's options is carried over, so the reroll of a check the module took can be found.
 */
export const REROLL_OPTION = "check:reroll";

export type RerollKeep = "new" | "higher" | "lower";

/** Which reroll a roll's options describe, or null when it is not a reroll. */
export function rerollOf(options: readonly string[]): { resource: string | null } | null {
  if (!options.includes(REROLL_OPTION)) return null;
  const spent = options.find((o) => o.startsWith(`${REROLL_OPTION}:`));
  return { resource: spent ? spent.slice(REROLL_OPTION.length + 1) : null };
}

/**
 * Whether a chat message is the system's reroll of a check the module already took. Null when it
 * is not about that check. A marked roll that is not a reroll (the request clicked again) is
 * refused, and so is a reroll that claims a Hero Point or Mythic Point the character did not
 * actually lose (`spent` reads the sheet). Otherwise the same checks as the first roll apply.
 */
export function matchReroll(
  message: CheckMessageReading,
  expected: { requestId: string; actorUuid: string; statistic: string; dc: number | null; secret: boolean },
  spent: (resource: string) => boolean,
): CheckMatch {
  if (!message.options.includes(requestOption(expected.requestId))) return null;
  const reroll = rerollOf(message.options);
  if (!reroll) return { ok: false, reason: "not-a-reroll" };
  if (reroll.resource !== null && !spent(reroll.resource)) return { ok: false, reason: "resource-not-spent" };
  const match = matchCheckResult(message, expected);
  if (!match?.ok) return match;
  return { ...match, check: { ...match.check, reroll } };
}

/**
 * The result to keep after a reroll the module rolled itself (a secret check with no chat card),
 * with the system's rule: keep the new roll, or the higher or lower total (a tie keeps the new one).
 */
export function keepRoll(first: CheckResult, second: CheckResult, keep: RerollKeep, resource: string | null): CheckResult {
  const old = first.total;
  const fresh = second.total;
  const keepOld = old !== null && fresh !== null && ((keep === "higher" && old > fresh) || (keep === "lower" && old < fresh));
  return { ...(keepOld ? first : second), reroll: { resource } };
}
