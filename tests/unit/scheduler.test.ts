import { describe, expect, it } from "vitest";
import { nextClockEvent, previewAdvance, syncClock } from "../../src/domain/clock.ts";
import { grantDowntime, remainingDays, spendDowntime } from "../../src/domain/downtime.ts";
import { loadState } from "../../src/domain/migrations.ts";
import { assignActivity, currentAssignment, laneAssignments, transitionAssignment } from "../../src/domain/operations.ts";
import { DomainError, type WorldState } from "../../src/domain/types.ts";
import { contextFactory, emptyState, EZREN, KYRA, makeRegistry, MERISIEL, PARTY_A, VALEROS } from "../fixtures/helpers.ts";

const registry = makeRegistry();
const members = [VALEROS, KYRA, MERISIEL, EZREN];

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return "no-error";
}

function assign(state: WorldState, ctx: ReturnType<typeof contextFactory>, actorUuid: string, activityId: string, extra: Record<string, unknown> = {}, at?: number) {
  return assignActivity(state, { rosterKey: PARTY_A, actorUuid, activityId, memberUuids: members, ...extra }, ctx.next(at), registry);
}

describe("lanes: travel and tasks", () => {
  it("keeps a travel activity and a task side by side, suspending travel while the task runs", () => {
    const ctx = contextFactory({ worldTime: 0 });
    let state = assign(emptyState(), ctx, VALEROS, "pf2e.scout").state;
    state = assign(state, ctx, VALEROS, "pf2e.refocus").state;
    expect(currentAssignment(state, PARTY_A, VALEROS, "task")).toMatchObject({ activityId: "pf2e.refocus", status: "active", due: 600 });
    const travel = currentAssignment(state, PARTY_A, VALEROS, "travel")!;
    expect(travel).toMatchObject({ activityId: "pf2e.scout", status: "paused" });
    expect(travel.suspendedBy).toBe(currentAssignment(state, PARTY_A, VALEROS, "task")!.id);
    expect(state.history.map((h) => h.kind)).toContain("suspended");
  });

  it("resumes travel when the task ends, and refuses a manual resume while suspended", () => {
    const ctx = contextFactory({ worldTime: 0 });
    let state = assign(emptyState(), ctx, VALEROS, "pf2e.scout").state;
    state = assign(state, ctx, VALEROS, "pf2e.refocus").state;
    const travel = currentAssignment(state, PARTY_A, VALEROS, "travel")!;
    expect(code(() => transitionAssignment(state, { rosterKey: PARTY_A, assignmentId: travel.id, to: "active", expectedRevision: travel.revision }, ctx.next(), registry))).toBe("suspended");
    const task = currentAssignment(state, PARTY_A, VALEROS, "task")!;
    state = transitionAssignment(state, { rosterKey: PARTY_A, assignmentId: task.id, to: "cancelled", expectedRevision: task.revision }, ctx.next(), registry).state;
    expect(currentAssignment(state, PARTY_A, VALEROS, "travel")).toMatchObject({ status: "active", suspendedBy: null });
    expect(state.history.map((h) => h.kind)).toContain("resumed");
  });

  it("starts a travel choice made during a task as paused until the task ends", () => {
    const ctx = contextFactory({ worldTime: 0 });
    let state = assign(emptyState(), ctx, VALEROS, "pf2e.refocus").state;
    state = assign(state, ctx, VALEROS, "pf2e.search").state;
    expect(currentAssignment(state, PARTY_A, VALEROS, "travel")).toMatchObject({ status: "paused" });
  });

  it("refuses a second task while one is unfinished (B2)", () => {
    const ctx = contextFactory({ worldTime: 0 });
    const state = assign(emptyState(), ctx, KYRA, "pf2e.treat-wounds").state;
    expect(code(() => assign(state, ctx, KYRA, "pf2e.repair"))).toBe("lane-busy");
  });

  it("allows a GM override with a reason, and logs it (B2)", () => {
    const ctx = contextFactory({ worldTime: 0 });
    let state = assign(emptyState(), ctx, KYRA, "pf2e.treat-wounds").state;
    const first = currentAssignment(state, PARTY_A, KYRA, "task")!;
    state = assign(state, ctx, KYRA, "pf2e.repair", { overrideReason: "Quick Repair lets her do both" }).state;
    expect(state.rosterStates[PARTY_A]!.assignments[first.id]!.status).toBe("cancelled");
    expect(currentAssignment(state, PARTY_A, KYRA, "task")).toMatchObject({ activityId: "pf2e.repair", overrideReason: "Quick Repair lets her do both" });
    expect(state.history.find((h) => h.kind === "conflict-overridden")).toMatchObject({ reasonCode: "override", note: "Quick Repair lets her do both" });
  });

  it("refuses an override reason made only of spaces", () => {
    const ctx = contextFactory({ worldTime: 0 });
    const state = assign(emptyState(), ctx, KYRA, "pf2e.treat-wounds").state;
    expect(code(() => assign(state, ctx, KYRA, "pf2e.repair", { overrideReason: "   " }))).toBe("lane-busy");
  });

  it("queues a task after the current one, finishing at distinct boundaries (B2: 10 + 20 minutes)", () => {
    const ctx = contextFactory({ worldTime: 1000 });
    let state = assign(emptyState(), ctx, KYRA, "pf2e.treat-wounds").state;
    state = assign(state, ctx, KYRA, "pf2e.decipher-writing", { placement: "queue", durationSeconds: 1200 }).state;
    const queued = laneAssignments(state, PARTY_A, KYRA, "task");
    expect(queued.map((a) => [a.activityId, a.status, a.plannedStart, a.due])).toEqual([
      ["pf2e.treat-wounds", "active", 1000, 1600],
      ["pf2e.decipher-writing", "scheduled", 1600, 2800],
    ]);
  });

  it("cannot queue after work with no known end", () => {
    const ctx = contextFactory({ worldTime: 0 });
    const state = assign(emptyState(), ctx, KYRA, "pf2e.decipher-writing").state; // GM-set duration, none given
    expect(code(() => assign(state, ctx, KYRA, "pf2e.refocus", { placement: "queue" }))).toBe("cannot-queue");
  });

  it("validates GM-set durations", () => {
    const ctx = contextFactory({ worldTime: 0 });
    expect(code(() => assign(emptyState(), ctx, KYRA, "pf2e.decipher-writing", { durationSeconds: 0 }))).toBe("invalid-duration");
    expect(code(() => assign(emptyState(), ctx, KYRA, "pf2e.decipher-writing", { durationSeconds: 1.5 }))).toBe("invalid-duration");
    expect(code(() => assign(emptyState(), ctx, KYRA, "pf2e.decipher-writing", { durationSeconds: 99_999_999 }))).toBe("invalid-duration");
    expect(assign(emptyState(), ctx, KYRA, "pf2e.decipher-writing", { durationSeconds: 3600 }).state.rosterStates[PARTY_A]).toBeDefined();
  });

  it("keeps the time left when a task is paused, and restarts the timer on resume", () => {
    const ctx = contextFactory({ worldTime: 0 });
    let state = assign(emptyState(), ctx, KYRA, "pf2e.treat-wounds").state; // due 600
    const task = () => currentAssignment(state, PARTY_A, KYRA, "task")!;
    state = transitionAssignment(state, { rosterKey: PARTY_A, assignmentId: task().id, to: "paused", expectedRevision: task().revision }, ctx.next(200), registry).state;
    expect(task()).toMatchObject({ status: "paused", due: null, remainingSeconds: 400 });
    state = transitionAssignment(state, { rosterKey: PARTY_A, assignmentId: task().id, to: "active", expectedRevision: task().revision }, ctx.next(5000), registry).state;
    expect(task()).toMatchObject({ status: "active", due: 5400, remainingSeconds: null });
  });
});

describe("clock (B1, B3)", () => {
  it("three ten-minute tasks: one 600-second advance makes all three due once (B1)", () => {
    const ctx = contextFactory({ worldTime: 0 });
    let state = assign(emptyState(), ctx, VALEROS, "pf2e.refocus").state;
    state = assign(state, ctx, KYRA, "pf2e.treat-wounds").state;
    state = assign(state, ctx, MERISIEL, "pf2e.repair").state;
    expect(previewAdvance(state, 0, 600).filter((e) => e.kind === "due")).toHaveLength(3);
    state = syncClock(state, ctx.next(0)).state; // baseline
    const result = syncClock(state, ctx.next(600));
    state = result.state;
    expect([VALEROS, KYRA, MERISIEL].map((a) => currentAssignment(state, PARTY_A, a, "task")!.status)).toEqual(["due", "due", "due"]);
    expect(state.history.filter((h) => h.kind === "became-due")).toHaveLength(3);
    // Same time again: nothing more happens.
    const again = syncClock(state, ctx.next(600));
    expect(again.changed).toBe(false);
  });

  it("does not make a task due one second early", () => {
    const ctx = contextFactory({ worldTime: 0 });
    let state = assign(emptyState(), ctx, KYRA, "pf2e.treat-wounds").state;
    state = syncClock(state, ctx.next(599)).state;
    expect(currentAssignment(state, PARTY_A, KYRA, "task")!.status).toBe("active");
  });

  it("starts queued work at its planned time and makes it due within the same jump", () => {
    const ctx = contextFactory({ worldTime: 1000 });
    let state = assign(emptyState(), ctx, KYRA, "pf2e.treat-wounds").state;
    state = assign(state, ctx, KYRA, "pf2e.decipher-writing", { placement: "queue", durationSeconds: 1200 }).state;
    state = syncClock(state, ctx.next(1000)).state;
    state = syncClock(state, ctx.next(5000)).state;
    const [first, second] = Object.values(state.rosterStates[PARTY_A]!.assignments).sort((a, b) => a.plannedStart! - b.plannedStart!);
    expect(first).toMatchObject({ status: "due" });
    // Queued work starts at its planned time, not when the clock jumped: no time is credited early or late.
    expect(second).toMatchObject({ status: "due", start: 1600, due: 2800 });
    expect(state.history.map((h) => h.kind).filter((k) => k === "became-active" || k === "became-due")).toEqual(["became-due", "became-active", "became-due"]);
  });

  it("records a rewind without undoing anything (B3)", () => {
    const ctx = contextFactory({ worldTime: 0 });
    let state = assign(emptyState(), ctx, KYRA, "pf2e.treat-wounds").state;
    state = syncClock(state, ctx.next(700)).state;
    const before = currentAssignment(state, PARTY_A, KYRA, "task")!;
    expect(before.status).toBe("due");
    const result = syncClock(state, ctx.next(100));
    expect(result.rewoundBy).toBe(600);
    expect(currentAssignment(result.state, PARTY_A, KYRA, "task")!.status).toBe("due");
    expect(result.state.history.at(-1)).toMatchObject({ kind: "clock-rewound", note: "600" });
  });

  it("never resolves anything because time passed", () => {
    const ctx = contextFactory({ worldTime: 0 });
    let state = assign(emptyState(), ctx, KYRA, "pf2e.treat-wounds").state;
    state = syncClock(state, ctx.next(86_400 * 30)).state;
    expect(currentAssignment(state, PARTY_A, KYRA, "task")!.status).toBe("due");
    expect(Object.keys(state.operations)).toHaveLength(0);
  });

  it("reports the next event", () => {
    const ctx = contextFactory({ worldTime: 50 });
    const state = assign(emptyState(), ctx, KYRA, "pf2e.treat-wounds").state;
    expect(nextClockEvent(state, 50)).toBe(650);
    expect(nextClockEvent(state, 700)).toBeNull();
  });

  it("drops expired cooldowns", () => {
    const ctx = contextFactory({ worldTime: 0 });
    const state: WorldState = { ...emptyState(), cooldowns: { "pf2e.treat-wounds|Actor.KYRA000000000001": { key: "pf2e.treat-wounds|Actor.KYRA000000000001", activityId: "pf2e.treat-wounds", targetUuid: KYRA, start: 0, expires: 3600, operationId: null } } };
    expect(Object.keys(syncClock(state, ctx.next(3599)).state.cooldowns)).toHaveLength(1);
    expect(Object.keys(syncClock(state, ctx.next(3600)).state.cooldowns)).toHaveLength(0);
  });
});

describe("downtime days (B4)", () => {
  it("seven days to four characters gives each seven, and does not touch the clock", () => {
    const ctx = contextFactory({ worldTime: 0 });
    const state = grantDowntime(emptyState(), { rosterKey: PARTY_A, actorUuids: members, memberUuids: members, days: 7 }, ctx.next()).state;
    for (const actor of members) expect(remainingDays(state, PARTY_A, actor)).toBe(7);
    expect(state.lastWorldTime).toBeNull();
  });

  it("spends only what each actor has, on their current downtime activity, never going negative", () => {
    const ctx = contextFactory({ worldTime: 0 });
    let state = grantDowntime(emptyState(), { rosterKey: PARTY_A, actorUuids: [VALEROS, KYRA], memberUuids: members, days: 3 }, ctx.next()).state;
    state = assign(state, ctx, VALEROS, "pf2e.earn-income").state;
    state = assign(state, ctx, MERISIEL, "pf2e.earn-income").state; // no budget
    const result = spendDowntime(state, { rosterKey: PARTY_A, days: 5 }, ctx.next());
    expect(result.worked).toEqual([expect.objectContaining({ actorUuid: VALEROS, days: 3, totalDays: 3 })]);
    expect(remainingDays(result.state, PARTY_A, VALEROS)).toBe(0);
    expect(remainingDays(result.state, PARTY_A, KYRA)).toBe(3); // no activity: nothing spent
    expect(currentAssignment(result.state, PARTY_A, VALEROS, "downtime")!.daysWorked).toBe(3);
    // Nothing left to spend: no change, no history.
    const again = spendDowntime(result.state, { rosterKey: PARTY_A, days: 1 }, ctx.next());
    expect(again.changed).toBe(false);
  });

  it("lets the activity's rules update job data in the same write", () => {
    const ctx = contextFactory({ worldTime: 0 });
    let state = grantDowntime(emptyState(), { rosterKey: PARTY_A, actorUuids: [VALEROS], memberUuids: members, days: 2 }, ctx.next()).state;
    state = assign(state, ctx, VALEROS, "pf2e.earn-income").state;
    const result = spendDowntime(state, { rosterKey: PARTY_A, days: 2, accrue: (a, days) => ({ accrued: days * 50, before: a.daysWorked }) }, ctx.next());
    expect(currentAssignment(result.state, PARTY_A, VALEROS, "downtime")!.job).toEqual({ accrued: 100, before: 0 });
  });

  it("validates days and membership", () => {
    const ctx = contextFactory({ worldTime: 0 });
    expect(code(() => grantDowntime(emptyState(), { rosterKey: PARTY_A, actorUuids: [VALEROS], memberUuids: members, days: 0 }, ctx.next()))).toBe("invalid-days");
    expect(code(() => grantDowntime(emptyState(), { rosterKey: PARTY_A, actorUuids: [VALEROS], memberUuids: members, days: 2.5 }, ctx.next()))).toBe("invalid-days");
    expect(code(() => grantDowntime(emptyState(), { rosterKey: PARTY_A, actorUuids: ["Actor.STRANGER00000001"], memberUuids: members, days: 1 }, ctx.next()))).toBe("not-a-member");
  });

  it("refuses a second downtime activity without an override", () => {
    const ctx = contextFactory({ worldTime: 0 });
    const state = assign(emptyState(), ctx, VALEROS, "pf2e.earn-income").state;
    expect(code(() => assign(state, ctx, VALEROS, "pf2e.craft"))).toBe("lane-busy");
  });
});

describe("migration from schema 1", () => {
  const v1 = {
    schemaVersion: 1,
    revision: 3,
    rosters: {},
    rosterStates: {
      [PARTY_A]: {
        rosterKey: PARTY_A,
        revision: 2,
        assignments: {
          AAAAAAAAAAAAAAA1: {
            id: "AAAAAAAAAAAAAAA1", actorUuid: KYRA, activityId: "pf2e.treat-wounds", mode: "exploration", inputs: {}, targetUuids: [],
            plannedStart: 100, start: 100, due: 700, status: "active", revision: 0, originUserId: null,
            sourceRule: { publication: "Pathfinder Player Core", remaster: true, compendiumUuid: null }, visibility: "public",
            operationId: null, note: "", createdWorldTime: 100, updatedWorldTime: 100,
          },
          AAAAAAAAAAAAAAA2: {
            id: "AAAAAAAAAAAAAAA2", actorUuid: VALEROS, activityId: "pf2e.scout", mode: "exploration", inputs: {}, targetUuids: [],
            plannedStart: 100, start: 100, due: null, status: "active", revision: 1, originUserId: null,
            sourceRule: { publication: "Pathfinder Player Core", remaster: true, compendiumUuid: null }, visibility: "public",
            operationId: null, note: "", createdWorldTime: 100, updatedWorldTime: 100,
          },
          AAAAAAAAAAAAAAA3: {
            id: "AAAAAAAAAAAAAAA3", actorUuid: VALEROS, activityId: "pf2e.earn-income", mode: "downtime", inputs: {}, targetUuids: [],
            plannedStart: 100, start: 100, due: null, status: "active", revision: 0, originUserId: null,
            sourceRule: { publication: "Pathfinder Player Core", remaster: true, compendiumUuid: null }, visibility: "public",
            operationId: null, note: "", createdWorldTime: 100, updatedWorldTime: 100,
          },
        },
      },
    },
    history: [
      { id: "HHHHHHHHHHHHHHH1", kind: "assigned", worldTime: 100, recordedAt: "2026-01-01T00:00:00Z", rosterKey: PARTY_A, actorUuid: KYRA, activityId: "pf2e.treat-wounds", assignmentId: "AAAAAAAAAAAAAAA1", userId: null, originUserId: null, fromStatus: null, toStatus: "active", resolution: null, reasonCode: null, note: "" },
    ],
    processedProposals: [],
  };

  it("upgrades lanes, durations and new fields without losing anything (F2)", () => {
    const result = loadState(structuredClone(v1));
    expect(result.status).toBe("migrated");
    const a = result.state.rosterStates[PARTY_A]!.assignments;
    expect(a.AAAAAAAAAAAAAAA1).toMatchObject({ lane: "task", durationSeconds: 600, due: 700, daysWorked: 0, outcome: null, job: {} });
    expect(a.AAAAAAAAAAAAAAA2).toMatchObject({ lane: "travel", durationSeconds: null, revision: 1 });
    expect(a.AAAAAAAAAAAAAAA3).toMatchObject({ lane: "downtime" });
    expect(result.state.rosterStates[PARTY_A]!.downtime).toEqual({});
    expect(result.state).toMatchObject({ operations: {}, cooldowns: {}, lastWorldTime: null, revision: 3 });
    expect(result.state.history[0]).toMatchObject({ degree: null, kind: "assigned" });
  });

  it("is repeat-safe: loading the upgraded state again changes nothing", () => {
    const once = loadState(structuredClone(v1));
    const twice = loadState(JSON.parse(JSON.stringify(once.state)));
    expect(twice.status).toBe("ok");
    expect(twice.state).toEqual(once.state);
  });

  it("does not mutate the stored value", () => {
    const raw = structuredClone(v1);
    loadState(raw);
    expect(raw).toEqual(v1);
  });
});
