import { describe, expect, it } from "vitest";
import { LIMITS } from "../../src/constants.ts";
import {
  assignActivity,
  createRoster,
  deleteRoster,
  transitionAssignment,
  updateRoster,
} from "../../src/domain/operations.ts";
import { DomainError, type WorldState } from "../../src/domain/types.ts";
import { parseWorldState } from "../../src/domain/validation.ts";
import { STATE_SCHEMA_VERSION } from "../../src/constants.ts";
import { contextFactory, emptyState, EZREN, KYRA, makeRegistry, MERISIEL, PARTY_A, PARTY_B, VALEROS, currentIn } from "../fixtures/helpers.ts";

const registry = makeRegistry();
const members = [VALEROS, KYRA, MERISIEL];

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return "no-error";
}

describe("assignActivity", () => {
  it("creates an active, track-only assignment and logs it", () => {
    const ctx = contextFactory();
    const result = assignActivity(
      emptyState(),
      { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members },
      ctx.next(),
      registry,
    );
    expect(result.changed).toBe(true);
    const assignment = currentIn(result.state, PARTY_A, VALEROS, "exploration");
    expect(assignment).toMatchObject({
      actorUuid: VALEROS,
      activityId: "pf2e.defend",
      mode: "exploration",
      status: "active",
      revision: 0,
      visibility: "public",
      due: null,
      originUserId: null,
    });
    expect(result.state.revision).toBe(1);
    expect(result.state.history).toHaveLength(1);
    expect(result.state.history[0]).toMatchObject({ kind: "assigned", actorUuid: VALEROS, toStatus: "active", resolution: null });
  });

  it("does not mutate the input state", () => {
    const ctx = contextFactory();
    const before = emptyState();
    const snapshot = structuredClone(before);
    assignActivity(before, { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members }, ctx.next(), registry);
    expect(before).toEqual(snapshot);
  });

  it("produces state that passes strict validation", () => {
    const ctx = contextFactory();
    const { state } = assignActivity(
      emptyState(),
      { rosterKey: PARTY_A, actorUuid: KYRA, activityId: "pf2e.treat-wounds", memberUuids: members },
      ctx.next(),
      registry,
    );
    expect(() => parseWorldState(JSON.parse(JSON.stringify(state)), STATE_SCHEMA_VERSION)).not.toThrow();
  });

  it("sets a due time from world time for fixed-duration activities (B1: parallel, not summed)", () => {
    // Three PCs start ten-minute tasks at the same world time: all are due at t+600, not t+1800.
    const ctx = contextFactory({ worldTime: 5000 });
    let state = emptyState();
    for (const [actorUuid, activityId] of [
      [VALEROS, "pf2e.refocus"],
      [KYRA, "pf2e.treat-wounds"],
      [MERISIEL, "pf2e.repair"],
    ] as const) {
      state = assignActivity(state, { rosterKey: PARTY_A, actorUuid, activityId, memberUuids: members }, ctx.next(), registry).state;
    }
    const dues = [VALEROS, KYRA, MERISIEL].map((uuid) => currentIn(state, PARTY_A, uuid, "exploration")?.due);
    expect(dues).toEqual([5600, 5600, 5600]);
  });

  it("starts the timer at assignment time, crediting no earlier time (B2)", () => {
    const ctx = contextFactory({ worldTime: 5000 });
    let state = assignActivity(
      emptyState(),
      { rosterKey: PARTY_A, actorUuid: KYRA, activityId: "pf2e.treat-wounds", memberUuids: members },
      ctx.next(),
      registry,
    ).state;
    state = assignActivity(
      state,
      { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.refocus", memberUuids: members },
      ctx.next(5300),
      registry,
    ).state;
    expect(currentIn(state, PARTY_A, KYRA, "exploration")?.due).toBe(5600);
    expect(currentIn(state, PARTY_A, VALEROS, "exploration")?.due).toBe(5900);
  });

  it("supersedes the actor's previous activity in the same mode and logs both", () => {
    const ctx = contextFactory();
    let state = assignActivity(
      emptyState(),
      { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members },
      ctx.next(),
      registry,
    ).state;
    const first = currentIn(state, PARTY_A, VALEROS, "exploration")!;
    state = assignActivity(state, { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.scout", memberUuids: members }, ctx.next(), registry).state;

    expect(currentIn(state, PARTY_A, VALEROS, "exploration")?.activityId).toBe("pf2e.scout");
    expect(state.rosterStates[PARTY_A]!.assignments[first.id]).toMatchObject({ status: "cancelled", revision: 1 });
    expect(state.history.map((h) => h.kind)).toEqual(["assigned", "superseded", "assigned"]);
    expect(state.history[1]).toMatchObject({ reasonCode: "superseded", fromStatus: "active", toStatus: "cancelled" });
    // Exactly one occupying exploration assignment remains.
    const occupying = Object.values(state.rosterStates[PARTY_A]!.assignments).filter((a) => a.actorUuid === VALEROS && a.status === "active");
    expect(occupying).toHaveLength(1);
  });

  it("keeps exploration and downtime assignments independent", () => {
    const ctx = contextFactory();
    let state = assignActivity(
      emptyState(),
      { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members },
      ctx.next(),
      registry,
    ).state;
    state = assignActivity(state, { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.earn-income", memberUuids: members }, ctx.next(), registry).state;
    expect(currentIn(state, PARTY_A, VALEROS, "exploration")?.activityId).toBe("pf2e.defend");
    expect(currentIn(state, PARTY_A, VALEROS, "downtime")?.activityId).toBe("pf2e.earn-income");
  });

  it("keeps parties isolated from each other (A2)", () => {
    const ctx = contextFactory();
    let state = assignActivity(
      emptyState(),
      { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members },
      ctx.next(),
      registry,
    ).state;
    state = assignActivity(state, { rosterKey: PARTY_B, actorUuid: EZREN, activityId: "pf2e.search", memberUuids: [EZREN] }, ctx.next(), registry).state;
    expect(Object.values(state.rosterStates[PARTY_A]!.assignments).map((a) => a.actorUuid)).toEqual([VALEROS]);
    expect(Object.values(state.rosterStates[PARTY_B]!.assignments).map((a) => a.actorUuid)).toEqual([EZREN]);
    expect(currentIn(state, PARTY_B, VALEROS, "exploration")).toBeNull();
  });

  it("rejects an actor that is not a member of the roster", () => {
    const ctx = contextFactory();
    expect(
      code(() => assignActivity(emptyState(), { rosterKey: PARTY_A, actorUuid: EZREN, activityId: "pf2e.scout", memberUuids: members }, ctx.next(), registry)),
    ).toBe("not-a-member");
  });

  it("rejects unknown activities, malformed actors and malformed roster keys", () => {
    const ctx = contextFactory();
    const base = { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.scout", memberUuids: members };
    expect(code(() => assignActivity(emptyState(), { ...base, activityId: "pf2e.fly-to-the-moon" }, ctx.next(), registry))).toBe("unknown-activity");
    expect(code(() => assignActivity(emptyState(), { ...base, actorUuid: "<img onerror=x>" }, ctx.next(), registry))).toBe("invalid-actor");
    expect(code(() => assignActivity(emptyState(), { ...base, rosterKey: "__proto__" }, ctx.next(), registry))).toBe("invalid-roster");
    expect(code(() => assignActivity(emptyState(), { ...base, rosterKey: "roster:UNKNOWN000000001" }, ctx.next(), registry))).toBe("unknown-roster");
  });

  it("rejects a request based on a stale view of the actor", () => {
    const ctx = contextFactory();
    const state = assignActivity(
      emptyState(),
      { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members },
      ctx.next(),
      registry,
    ).state;
    // The caller believed the actor had no activity.
    expect(
      code(() =>
        assignActivity(
          state,
          { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.scout", memberUuids: members, expectedCurrent: { assignmentId: null, revision: null } },
          ctx.next(),
          registry,
        ),
      ),
    ).toBe("stale-revision");
  });

  it("rejects a request based on an assignment that has since been replaced, even at the same revision", () => {
    // Found in runtime QA: a replacement assignment starts again at revision 0, so comparing
    // revisions alone treated "replaced" as "unchanged".
    const ctx = contextFactory();
    const first = assignActivity(emptyState(), { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members }, ctx.next(), registry);
    const seen = { assignmentId: first.assignmentId, revision: 0 };
    const replaced = assignActivity(first.state, { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.search", memberUuids: members }, ctx.next(), registry);
    expect(currentIn(replaced.state, PARTY_A, VALEROS, "exploration")?.revision).toBe(0);
    expect(
      code(() =>
        assignActivity(replaced.state, { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.scout", memberUuids: members, expectedCurrent: seen }, ctx.next(), registry),
      ),
    ).toBe("stale-revision");
    // Based on the real current assignment, it goes through.
    const current = { assignmentId: replaced.assignmentId, revision: 0 };
    expect(
      assignActivity(replaced.state, { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.scout", memberUuids: members, expectedCurrent: current }, ctx.next(), registry).changed,
    ).toBe(true);
  });

  it("suppresses a replay of the same operation (duplicate click)", () => {
    const ctx = contextFactory();
    const operation = ctx.next();
    const command = { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members };
    const first = assignActivity(emptyState(), command, operation, registry);
    const replay = assignActivity(first.state, command, operation, registry);
    expect(replay.changed).toBe(false);
    expect(replay.state).toBe(first.state);
    expect(Object.keys(first.state.rosterStates[PARTY_A]!.assignments)).toHaveLength(1);
  });

  it("rejects a malformed operation context instead of recording bad data", () => {
    const ctx = contextFactory();
    const command = { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members };
    expect(code(() => assignActivity(emptyState(), command, { ...ctx.next(), worldTime: 12.5 }, registry))).toBe("invalid-operation");
    expect(code(() => assignActivity(emptyState(), command, { ...ctx.next(), worldTime: Number.NaN }, registry))).toBe("invalid-operation");
    expect(code(() => assignActivity(emptyState(), command, { ...ctx.next(), operationId: "short" }, registry))).toBe("invalid-operation");
  });
});

describe("transitionAssignment", () => {
  function assigned(activityId = "pf2e.defend"): { state: WorldState; id: string; ctx: ReturnType<typeof contextFactory> } {
    const ctx = contextFactory();
    const result = assignActivity(emptyState(), { rosterKey: PARTY_A, actorUuid: VALEROS, activityId, memberUuids: members }, ctx.next(), registry);
    return { state: result.state, id: result.assignmentId!, ctx };
  }

  it("pauses, resumes and finishes, bumping the revision each time", () => {
    const { state: s0, id, ctx } = assigned();
    const s1 = transitionAssignment(s0, { rosterKey: PARTY_A, assignmentId: id, to: "paused", expectedRevision: 0 }, ctx.next(), registry).state;
    const s2 = transitionAssignment(s1, { rosterKey: PARTY_A, assignmentId: id, to: "active", expectedRevision: 1 }, ctx.next(), registry).state;
    const s3 = transitionAssignment(s2, { rosterKey: PARTY_A, assignmentId: id, to: "resolved", expectedRevision: 2 }, ctx.next(), registry).state;
    expect(s3.rosterStates[PARTY_A]!.assignments[id]).toMatchObject({ status: "resolved", revision: 3 });
    expect(currentIn(s3, PARTY_A, VALEROS, "exploration")).toBeNull();
  });

  it("records how a finished activity was decided, never as rolled", () => {
    const noCheck = assigned("pf2e.refocus");
    const afterNoCheck = transitionAssignment(
      noCheck.state,
      { rosterKey: PARTY_A, assignmentId: noCheck.id, to: "resolved", expectedRevision: 0 },
      noCheck.ctx.next(),
      registry,
    ).state;
    expect(afterNoCheck.history.at(-1)).toMatchObject({ kind: "status-changed", resolution: "no-check" });

    const manual = assigned("pf2e.treat-wounds");
    const afterManual = transitionAssignment(
      manual.state,
      { rosterKey: PARTY_A, assignmentId: manual.id, to: "resolved", expectedRevision: 0 },
      manual.ctx.next(),
      registry,
    ).state;
    expect(afterManual.history.at(-1)).toMatchObject({ resolution: "manual" });
    expect([...afterNoCheck.history, ...afterManual.history].some((h) => h.resolution === "rolled")).toBe(false);
  });

  it("rejects stale revisions (two GMs acting on the same row)", () => {
    const { state: s0, id, ctx } = assigned();
    const s1 = transitionAssignment(s0, { rosterKey: PARTY_A, assignmentId: id, to: "paused", expectedRevision: 0 }, ctx.next(), registry).state;
    expect(
      code(() => transitionAssignment(s1, { rosterKey: PARTY_A, assignmentId: id, to: "cancelled", expectedRevision: 0 }, ctx.next(), registry)),
    ).toBe("stale-revision");
  });

  it("rejects invalid transitions and unknown assignments", () => {
    const { state, id, ctx } = assigned();
    expect(code(() => transitionAssignment(state, { rosterKey: PARTY_A, assignmentId: id, to: "needs-adjudication", expectedRevision: 0 }, ctx.next(), registry))).toBe(
      "invalid-transition",
    );
    expect(
      code(() => transitionAssignment(state, { rosterKey: PARTY_A, assignmentId: "MISSING000000001", to: "cancelled", expectedRevision: 0 }, ctx.next(), registry)),
    ).toBe("unknown-assignment");
    expect(code(() => transitionAssignment(state, { rosterKey: PARTY_B, assignmentId: id, to: "cancelled", expectedRevision: 0 }, ctx.next(), registry))).toBe(
      "unknown-assignment",
    );
  });

  it("cannot reopen a finished assignment", () => {
    const { state: s0, id, ctx } = assigned();
    const s1 = transitionAssignment(s0, { rosterKey: PARTY_A, assignmentId: id, to: "cancelled", expectedRevision: 0 }, ctx.next(), registry).state;
    expect(code(() => transitionAssignment(s1, { rosterKey: PARTY_A, assignmentId: id, to: "active", expectedRevision: 1 }, ctx.next(), registry))).toBe(
      "invalid-transition",
    );
  });

  it("a replayed transition changes nothing", () => {
    const { state: s0, id, ctx } = assigned();
    const operation = ctx.next();
    const command = { rosterKey: PARTY_A, assignmentId: id, to: "resolved", expectedRevision: 0 } as const;
    const first = transitionAssignment(s0, command, operation, registry);
    const replay = transitionAssignment(first.state, command, operation, registry);
    expect(replay.changed).toBe(false);
    expect(first.state.history.filter((h) => h.kind === "status-changed")).toHaveLength(1);
  });
});

describe("bounded storage", () => {
  it("caps history and finished assignments without losing live ones", () => {
    const ctx = contextFactory();
    let state = emptyState();
    const total = LIMITS.history + 30;
    for (let i = 0; i < total; i++) {
      state = assignActivity(
        state,
        { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: i % 2 ? "pf2e.scout" : "pf2e.defend", memberUuids: members },
        ctx.next(1000 + i),
        registry,
      ).state;
    }
    expect(state.history).toHaveLength(LIMITS.history);
    const all = Object.values(state.rosterStates[PARTY_A]!.assignments);
    expect(all.filter((a) => a.status === "cancelled")).toHaveLength(LIMITS.finishedAssignmentsPerRoster);
    expect(all.filter((a) => a.status === "active")).toHaveLength(1);
    expect(state.revision).toBe(total);
    expect(new Set(state.history.map((h) => h.id)).size).toBe(state.history.length);
  });
});

describe("custom rosters", () => {
  it("creates, updates and deletes a roster", () => {
    const ctx = contextFactory();
    const created = createRoster(emptyState(), { name: "  Hirelings  ", actorUuids: [EZREN, EZREN, KYRA] }, ctx.next());
    expect(created.rosterKey).toMatch(/^roster:[A-Za-z0-9]{16}$/);
    const id = created.rosterKey!.slice("roster:".length);
    expect(created.state.rosters[id]).toMatchObject({ name: "Hirelings", actorUuids: [EZREN, KYRA] });

    const updated = updateRoster(created.state, { rosterId: id, name: "Retainers", actorUuids: [EZREN] }, ctx.next()).state;
    expect(updated.rosters[id]).toMatchObject({ name: "Retainers", actorUuids: [EZREN] });

    const withWork = assignActivity(updated, { rosterKey: created.rosterKey!, actorUuid: EZREN, activityId: "pf2e.search", memberUuids: [EZREN] }, ctx.next(), registry).state;
    const deleted = deleteRoster(withWork, { rosterId: id }, ctx.next()).state;
    expect(deleted.rosters[id]).toBeUndefined();
    expect(deleted.rosterStates[created.rosterKey!]).toBeUndefined();
    // History survives deletion.
    expect(deleted.history.map((h) => h.kind)).toEqual(["roster-created", "roster-updated", "assigned", "roster-deleted"]);
  });

  it("validates names and members", () => {
    const ctx = contextFactory();
    expect(code(() => createRoster(emptyState(), { name: "   ", actorUuids: [] }, ctx.next()))).toBe("invalid-roster");
    expect(code(() => createRoster(emptyState(), { name: "Crew", actorUuids: ["not a uuid"] }, ctx.next()))).toBe("invalid-actor");
    expect(code(() => updateRoster(emptyState(), { rosterId: "MISSING000000001", name: "Crew", actorUuids: [] }, ctx.next()))).toBe("unknown-roster");
    expect(code(() => deleteRoster(emptyState(), { rosterId: "MISSING000000001" }, ctx.next()))).toBe("unknown-roster");
  });
});
