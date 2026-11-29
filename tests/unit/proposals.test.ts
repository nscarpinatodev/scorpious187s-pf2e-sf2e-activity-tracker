import { describe, expect, it } from "vitest";
import { LIMITS } from "../../src/constants.ts";
import { acceptProposal, assignActivity, evaluateProposal, rejectProposal } from "../../src/domain/operations.ts";
import { DomainError } from "../../src/domain/types.ts";
import { parseProposal } from "../../src/domain/validation.ts";
import { contextFactory, emptyState, EZREN, KYRA, makeRegistry, PARTY_A, PLAYER_ONE, proposal, VALEROS, currentIn } from "../fixtures/helpers.ts";

/**
 * A4: a proposed action passes through GM review; forged actor UUIDs, stale revisions and
 * malformed numbers fail safely. These are unit tests of the validation the GM's client runs.
 * They do not replace testing with a real non-GM client (see docs/MANUAL-QA.md).
 */

const registry = makeRegistry();
const members = [VALEROS, KYRA];
const envelope = (raw: unknown, overrides: Record<string, unknown> = {}) => ({
  rosterKey: PARTY_A,
  actorUuid: VALEROS,
  slot: "exploration",
  raw,
  memberUuids: members,
  ...overrides,
});

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return "no-error";
}

describe("parseProposal (untrusted input)", () => {
  it("accepts a well-formed proposal", () => {
    expect(parseProposal(proposal())).toEqual({ ok: true, proposal: proposal() });
  });

  it.each([
    ["an actor UUID (forged target)", { actorUuid: EZREN }],
    ["a user ID (forged author)", { userId: "GMUSER0000000001" }],
    ["an origin user", { originUserId: "GMUSER0000000001" }],
    ["a status", { status: "resolved" }],
    ["a roster key", { rosterKey: "Actor.PARTYBBBBBBBBBBB" }],
    ["targets", { targetUuids: [EZREN] }],
  ])("rejects a proposal that tries to set %s", (_label, extra) => {
    expect(parseProposal({ ...proposal(), ...extra })).toEqual({ ok: false, code: "unexpected-field" });
  });

  it.each([
    ["NaN revision", { baseRevision: Number.NaN }],
    ["infinite revision", { baseRevision: Infinity }],
    ["negative revision", { baseRevision: -1 }],
    ["fractional revision", { baseRevision: 1.5 }],
    ["string revision", { baseRevision: "0" }],
    ["fractional world time", { createdWorldTime: 12.25 }],
    ["NaN world time", { createdWorldTime: Number.NaN }],
    ["huge world time", { createdWorldTime: 1e308 }],
    ["string world time", { createdWorldTime: "1000" }],
  ])("rejects malformed numbers: %s", (_label, override) => {
    expect(parseProposal({ ...proposal(), ...override })).toEqual({ ok: false, code: "malformed-number" });
  });

  it.each([
    ["null", null],
    ["a string", "pf2e.scout"],
    ["an array", [proposal()]],
    ["a class instance", new Date()],
    ["bad id", { ...proposal(), id: "../../etc" }],
    ["bad mode", { ...proposal(), mode: "combat" }],
    ["activity id with markup", { ...proposal(), activityId: "<script>alert(1)</script>" }],
    ["non-string note", { ...proposal(), note: { toString: (): string => "x" } }],
    ["oversized note", { ...proposal(), note: "x".repeat(LIMITS.noteLength + 1) }],
    ["a base assignment ID that is not an ID", { ...proposal(), baseAssignmentId: "../x", baseRevision: 0 }],
    ["a base revision with no base assignment", { ...proposal(), baseAssignmentId: null, baseRevision: 0 }],
    ["a base assignment with no base revision", { ...proposal(), baseAssignmentId: "ASSIGNMENT000001", baseRevision: null }],
    ["a missing base assignment field", (({ baseAssignmentId: _omit, ...rest }) => rest)(proposal())],
  ])("rejects malformed proposals: %s", (_label, raw) => {
    expect(parseProposal(raw)).toMatchObject({ ok: false, code: "malformed" });
  });

  it("rejects an unsupported schema version", () => {
    expect(parseProposal({ ...proposal(), schema: 99 })).toEqual({ ok: false, code: "unsupported-schema" });
  });

  it("strips control characters from notes", () => {
    const parsed = parseProposal({ ...proposal(), note: "line one\u0000\nline two" });
    expect(parsed).toMatchObject({ ok: true, proposal: { note: "line one  line two" } });
  });
});

describe("evaluateProposal", () => {
  it("accepts a current proposal", () => {
    expect(evaluateProposal(emptyState(), envelope(proposal()), registry)).toMatchObject({ status: "valid" });
  });

  it("rejects a proposal for an actor outside the roster", () => {
    expect(evaluateProposal(emptyState(), envelope(proposal(), { actorUuid: EZREN }), registry)).toMatchObject({
      status: "invalid",
      code: "not-a-member",
    });
  });

  it("rejects unknown activities and mode mismatches", () => {
    expect(evaluateProposal(emptyState(), envelope(proposal({ activityId: "pf2e.teleport" })), registry)).toMatchObject({ code: "unknown-activity" });
    // Claims exploration but names a downtime activity.
    expect(evaluateProposal(emptyState(), envelope(proposal({ activityId: "pf2e.craft" })), registry)).toMatchObject({ code: "mode-mismatch" });
    // Sits in the downtime slot but claims exploration.
    expect(evaluateProposal(emptyState(), envelope(proposal(), { slot: "downtime" }), registry)).toMatchObject({ code: "mode-mismatch" });
  });

  it("rejects a stale proposal once the actor's activity has changed", () => {
    const ctx = contextFactory();
    const assigned = assignActivity(emptyState(), { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members }, ctx.next(), registry);
    const state = assigned.state;
    expect(evaluateProposal(state, envelope(proposal({ baseRevision: null })), registry)).toMatchObject({ status: "invalid", code: "stale" });
    expect(evaluateProposal(state, envelope(proposal({ baseAssignmentId: assigned.assignmentId, baseRevision: 0 })), registry)).toMatchObject({ status: "valid" });
  });

  it("rejects a proposal based on an assignment that was replaced by a new one at the same revision", () => {
    // Found in runtime QA against a real world: the GM replaced the activity, the new assignment
    // started at revision 0 like the old one, and the player's older proposal still looked current.
    const ctx = contextFactory();
    const first = assignActivity(emptyState(), { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.scout", memberUuids: members }, ctx.next(), registry);
    const playerSaw = proposal({ activityId: "pf2e.hustle", baseAssignmentId: first.assignmentId, baseRevision: 0 });
    expect(evaluateProposal(first.state, envelope(playerSaw), registry)).toMatchObject({ status: "valid" });

    const replaced = assignActivity(first.state, { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members }, ctx.next(), registry);
    expect(currentIn(replaced.state, PARTY_A, VALEROS, "exploration")).toMatchObject({ activityId: "pf2e.defend", revision: 0 });
    expect(evaluateProposal(replaced.state, envelope(playerSaw), registry)).toMatchObject({ status: "invalid", code: "stale" });
    expect(code(() => acceptProposal(replaced.state, { ...envelope(playerSaw), attestedUserId: PLAYER_ONE }, ctx.next(), registry))).toBe("stale");
    expect(currentIn(replaced.state, PARTY_A, VALEROS, "exploration")?.activityId).toBe("pf2e.defend");
  });

  it("reports the proposal ID of an invalid proposal when one is readable", () => {
    expect(evaluateProposal(emptyState(), envelope({ ...proposal(), actorUuid: EZREN }), registry)).toEqual({
      status: "invalid",
      code: "unexpected-field",
      proposalId: "PROPOSAL00000001",
    });
    expect(evaluateProposal(emptyState(), envelope("garbage"), registry)).toEqual({ status: "invalid", code: "malformed", proposalId: null });
  });
});

describe("acceptProposal", () => {
  it("creates the assignment for the actor the proposal sits on and records the attested author", () => {
    const ctx = contextFactory();
    const result = acceptProposal(emptyState(), { ...envelope(proposal()), attestedUserId: PLAYER_ONE }, ctx.next(), registry);
    expect(currentIn(result.state, PARTY_A, VALEROS, "exploration")).toMatchObject({
      activityId: "pf2e.scout",
      status: "active",
      originUserId: PLAYER_ONE,
    });
    expect(result.state.processedProposals).toEqual(["PROPOSAL00000001"]);
    expect(result.state.history.at(-1)).toMatchObject({ kind: "proposal-accepted", originUserId: PLAYER_ONE, userId: "GMUSER0000000001" });
  });

  it("records an unknown author as null rather than guessing", () => {
    const ctx = contextFactory();
    const result = acceptProposal(emptyState(), { ...envelope(proposal()), attestedUserId: null }, ctx.next(), registry);
    expect(currentIn(result.state, PARTY_A, VALEROS, "exploration")?.originUserId).toBeNull();
  });

  it("is a no-op when the same proposal is accepted again by a different operation", () => {
    const ctx = contextFactory();
    const first = acceptProposal(emptyState(), { ...envelope(proposal()), attestedUserId: PLAYER_ONE }, ctx.next(), registry);
    const second = acceptProposal(first.state, { ...envelope(proposal()), attestedUserId: PLAYER_ONE }, ctx.next(), registry);
    expect(second.changed).toBe(false);
    expect(Object.keys(second.state.rosterStates[PARTY_A]!.assignments)).toHaveLength(1);
    expect(second.state.history.filter((h) => h.kind === "proposal-accepted")).toHaveLength(1);
  });

  it("throws with the evaluation code when the proposal is no longer valid", () => {
    const ctx = contextFactory();
    const state = assignActivity(emptyState(), { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members }, ctx.next(), registry).state;
    expect(code(() => acceptProposal(state, { ...envelope(proposal()), attestedUserId: PLAYER_ONE }, ctx.next(), registry))).toBe("stale");
    expect(code(() => acceptProposal(state, { ...envelope({ ...proposal(), actorUuid: EZREN }), attestedUserId: PLAYER_ONE }, ctx.next(), registry))).toBe(
      "unexpected-field",
    );
  });

  it("supersedes the previous activity when the proposal was based on it", () => {
    const ctx = contextFactory();
    const assigned = assignActivity(emptyState(), { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members }, ctx.next(), registry);
    const result = acceptProposal(
      assigned.state,
      { ...envelope(proposal({ baseAssignmentId: assigned.assignmentId, baseRevision: 0 })), attestedUserId: PLAYER_ONE },
      ctx.next(),
      registry,
    );
    expect(currentIn(result.state, PARTY_A, VALEROS, "exploration")?.activityId).toBe("pf2e.scout");
    expect(result.state.history.map((h) => h.kind)).toEqual(["assigned", "superseded", "proposal-accepted"]);
  });

  it("replaces busy downtime work only with a GM reason, and logs it", () => {
    const ctx = contextFactory();
    const assigned = assignActivity(emptyState(), { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.craft", memberUuids: members }, ctx.next(), registry);
    const raw = proposal({ mode: "downtime", activityId: "pf2e.earn-income", baseAssignmentId: assigned.assignmentId, baseRevision: 0 });
    const downtime = { ...envelope(raw, { slot: "downtime" }), attestedUserId: PLAYER_ONE };
    expect(evaluateProposal(assigned.state, downtime, registry)).toMatchObject({ status: "valid", replaces: true });
    expect(code(() => acceptProposal(assigned.state, downtime, ctx.next(), registry))).toBe("lane-busy");
    expect(code(() => acceptProposal(assigned.state, { ...downtime, overrideReason: "  " }, ctx.next(), registry))).toBe("lane-busy");
    const result = acceptProposal(assigned.state, { ...downtime, overrideReason: "Shop closed" }, ctx.next(), registry);
    expect(currentIn(result.state, PARTY_A, VALEROS, "downtime")).toMatchObject({ activityId: "pf2e.earn-income", status: "active", overrideReason: "Shop closed" });
    expect(result.state.rosterStates[PARTY_A]!.assignments[assigned.assignmentId!]!.status).toBe("cancelled");
    expect(result.state.history.find((h) => h.kind === "conflict-overridden")).toMatchObject({ note: "Shop closed" });
  });

  it("does not mark a free lane as replacing anything", () => {
    const raw = proposal({ mode: "downtime", activityId: "pf2e.earn-income" });
    expect(evaluateProposal(emptyState(), envelope(raw, { slot: "downtime" }), registry)).toMatchObject({ status: "valid", replaces: false });
  });
});

describe("rejectProposal", () => {
  it("records the rejection and prevents the proposal from being accepted later", () => {
    const ctx = contextFactory();
    const rejected = rejectProposal(
      emptyState(),
      { rosterKey: PARTY_A, actorUuid: VALEROS, proposalId: "PROPOSAL00000001", activityId: "pf2e.scout", reasonCode: "declined", attestedUserId: PLAYER_ONE },
      ctx.next(),
    );
    expect(rejected.state.history.at(-1)).toMatchObject({ kind: "proposal-rejected", reasonCode: "declined", originUserId: PLAYER_ONE });
    const accept = acceptProposal(rejected.state, { ...envelope(proposal()), attestedUserId: PLAYER_ONE }, ctx.next(), registry);
    expect(accept.changed).toBe(false);
    expect(currentIn(accept.state, PARTY_A, VALEROS, "exploration")).toBeNull();
  });

  it("does not log the same rejection twice", () => {
    const ctx = contextFactory();
    const command = { rosterKey: PARTY_A, actorUuid: VALEROS, proposalId: "PROPOSAL00000001", activityId: null, reasonCode: "stale", attestedUserId: null };
    const first = rejectProposal(emptyState(), command, ctx.next());
    const second = rejectProposal(first.state, command, ctx.next());
    expect(second.changed).toBe(false);
    expect(first.state.history).toHaveLength(1);
  });

  it("bounds the processed-proposal list", () => {
    const ctx = contextFactory();
    let state = emptyState();
    for (let i = 0; i < LIMITS.processedProposals + 10; i++) {
      state = rejectProposal(
        state,
        { rosterKey: PARTY_A, actorUuid: VALEROS, proposalId: `P${String(i).padStart(15, "0")}`, activityId: null, reasonCode: "declined", attestedUserId: null },
        ctx.next(),
      ).state;
    }
    expect(state.processedProposals).toHaveLength(LIMITS.processedProposals);
  });
});
