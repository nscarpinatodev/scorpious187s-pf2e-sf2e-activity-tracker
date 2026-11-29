import { describe, expect, it } from "vitest";
import { checkRequestText, keepRoll, matchCheckResult, matchReroll, requestOption, rerollOf, type CheckMessageReading } from "../../src/rules/check-request.ts";

/*
 * Player-rolled checks: the request text the system's inline check reads, and which rolls are
 * accepted as the answer. Mock-level: hand-built message readings, no Foundry.
 */

const ID = "abc123def456gh78";
const KYRA = "Actor.KYRA000000000001";

describe("checkRequestText", () => {
  it("builds the system's inline check, marked so the answer can be found, rolled by the speaker", () => {
    expect(checkRequestText({ requestId: ID, statistic: "medicine", dc: 20, secret: false, actionSlug: "treat-wounds" })).toBe(
      "@Check[medicine|dc:20|traits:action:treat-wounds|options:pf2eam:request:abc123def456gh78|roller:self]",
    );
  });

  it("adds the secret trait and hides the DC from players for a secret check", () => {
    expect(checkRequestText({ requestId: ID, statistic: "arcana", dc: 16, secret: true, actionSlug: "identify-magic" })).toBe(
      "@Check[arcana|dc:16|traits:action:identify-magic,secret|options:pf2eam:request:abc123def456gh78|roller:self|showDC:gm]",
    );
  });

  it("leaves the DC out when there is none", () => {
    expect(checkRequestText({ requestId: ID, statistic: "perception", dc: null, secret: false, actionSlug: null })).toBe(
      "@Check[perception|options:pf2eam:request:abc123def456gh78|roller:self]",
    );
  });

  it("refuses anything that could inject other parameters", () => {
    expect(() => checkRequestText({ requestId: ID, statistic: "medicine|dc:5", dc: 20, secret: false, actionSlug: null })).toThrow();
    expect(() => checkRequestText({ requestId: ID, statistic: "medicine", dc: 20.5, secret: false, actionSlug: null })).toThrow();
    expect(() => checkRequestText({ requestId: ID, statistic: "medicine", dc: 20, secret: false, actionSlug: "treat]wounds" })).toThrow();
    expect(() => checkRequestText({ requestId: "Short", statistic: "medicine", dc: 20, secret: false, actionSlug: null })).toThrow();
  });
});

describe("matchCheckResult", () => {
  const expected = { requestId: ID, actorUuid: KYRA, statistic: "medicine", dc: 20, secret: false };
  const message = (overrides: Partial<CheckMessageReading> = {}): CheckMessageReading => ({
    actorUuid: KYRA,
    authorMayRoll: true,
    authorName: "Sam",
    contextType: "skill-check",
    options: ["action:treat-wounds", requestOption(ID)],
    domains: ["medicine", "skill-check", "check"],
    dc: 20,
    total: 24,
    natural: 14,
    degree: 2,
    isCheckRoll: true,
    ...overrides,
  });

  it("accepts the requested roll and reads the system's own degree", () => {
    expect(matchCheckResult(message(), expected)).toEqual({
      ok: true,
      rolledBy: "Sam",
      check: { statistic: "medicine", dc: 20, total: 24, natural: 14, degree: 2, secret: false },
    });
  });

  it("ignores every message that is not about this request", () => {
    expect(matchCheckResult(message({ options: ["action:treat-wounds"] }), expected)).toBeNull();
    expect(matchCheckResult(message({ options: [requestOption("zzzzzzzzzzzzzzzz")] }), expected)).toBeNull();
  });

  it.each([
    ["not-a-check", { isCheckRoll: false }],
    ["not-a-check", { contextType: "damage-roll" }],
    ["wrong-actor", { actorUuid: "Actor.OTHER00000000001" }],
    ["not-permitted", { authorMayRoll: false }],
    ["wrong-statistic", { domains: ["athletics", "skill-check"] }],
    ["wrong-dc", { dc: 5 }],
    ["no-total", { total: null }],
  ] as const)("refuses a marked roll that fails a check: %s", (reason, overrides) => {
    expect(matchCheckResult(message(overrides), expected)).toEqual({ ok: false, reason });
  });

  it("keeps a secret check secret and records no degree without a DC", () => {
    expect(matchCheckResult(message(), { ...expected, secret: true })).toMatchObject({ ok: true, check: { secret: true } });
    expect(matchCheckResult(message({ dc: null }), { ...expected, dc: null })).toMatchObject({ ok: true, check: { dc: null, degree: null } });
  });
});

describe("rerolls", () => {
  const expected = { requestId: ID, actorUuid: KYRA, statistic: "medicine", dc: 20, secret: false };
  const rerolled = (extra: string[], overrides: Partial<CheckMessageReading> = {}): CheckMessageReading => ({
    actorUuid: KYRA,
    authorMayRoll: true,
    authorName: "Sam",
    contextType: "skill-check",
    options: ["action:treat-wounds", requestOption(ID), "check:reroll", ...extra],
    domains: ["medicine", "skill-check"],
    dc: 20,
    total: 9,
    natural: 3,
    degree: 0,
    isCheckRoll: true,
    ...overrides,
  });
  const spentAll = () => true;

  it("reads which reroll the system made from its roll options", () => {
    expect(rerollOf(["check:reroll"])).toEqual({ resource: null });
    expect(rerollOf(["check:reroll", "check:reroll:hero-points"])).toEqual({ resource: "hero-points" });
    expect(rerollOf(["action:treat-wounds"])).toBeNull();
  });

  it("accepts the system's reroll of the check, with the kept roll and what paid for it", () => {
    expect(matchReroll(rerolled(["check:reroll:hero-points"]), expected, spentAll)).toEqual({
      ok: true,
      rolledBy: "Sam",
      check: { statistic: "medicine", dc: 20, total: 9, natural: 3, degree: 0, secret: false, reroll: { resource: "hero-points" } },
    });
  });

  it("ignores other checks, and refuses a marked roll that is not a reroll", () => {
    expect(matchReroll(rerolled([], { options: ["check:reroll"] }), expected, spentAll)).toBeNull();
    expect(matchReroll(rerolled([], { options: [requestOption(ID)] }), expected, spentAll)).toEqual({ ok: false, reason: "not-a-reroll" });
  });

  it("refuses a Hero Point reroll when the character's Hero Points did not go down", () => {
    expect(matchReroll(rerolled(["check:reroll:hero-points"]), expected, () => false)).toEqual({ ok: false, reason: "resource-not-spent" });
    // A plain reroll spends nothing.
    expect(matchReroll(rerolled([]), expected, () => false)).toMatchObject({ ok: true });
  });

  it("still checks the actor, the roller's permission, the statistic and the DC", () => {
    expect(matchReroll(rerolled([], { actorUuid: "Actor.OTHER00000000001" }), expected, spentAll)).toEqual({ ok: false, reason: "wrong-actor" });
    expect(matchReroll(rerolled([], { authorMayRoll: false }), expected, spentAll)).toEqual({ ok: false, reason: "not-permitted" });
    expect(matchReroll(rerolled([], { dc: 10 }), expected, spentAll)).toEqual({ ok: false, reason: "wrong-dc" });
  });

  it("keeps rolls by the system's rule: new, higher or lower, a tie keeps the new roll", () => {
    const a = { statistic: "arcana", dc: 20, total: 18, natural: 8, degree: 1 as const, secret: true };
    const b = { statistic: "arcana", dc: 20, total: 22, natural: 12, degree: 2 as const, secret: true };
    expect(keepRoll(a, b, "new", null)).toMatchObject({ total: 22, reroll: { resource: null } });
    expect(keepRoll(b, a, "new", "hero-points")).toMatchObject({ total: 18, reroll: { resource: "hero-points" } });
    expect(keepRoll(b, a, "higher", null)).toMatchObject({ total: 22 });
    expect(keepRoll(a, b, "lower", null)).toMatchObject({ total: 18 });
    expect(keepRoll(a, { ...b, total: 18, natural: 9 }, "higher", null)).toMatchObject({ natural: 9 });
  });
});

