import { describe, expect, it } from "vitest";
import { loadState } from "../../src/domain/migrations.ts";
import { assignActivity, currentAssignment } from "../../src/domain/operations.ts";
import {
  activeCooldown,
  completeOperation,
  operationsNeedingAttention,
  pendingSteps,
  recordStep,
  reconcileStep,
  resolveAssignment,
  type StepPlan,
} from "../../src/domain/resolution.ts";
import { syncClock } from "../../src/domain/clock.ts";
import { mergeSecretRecords, parseSecretRecord } from "../../src/domain/secrets.ts";
import { DomainError, type WorldState } from "../../src/domain/types.ts";
import { degreeOfSuccess } from "../../src/rules/degree.ts";
import { contextFactory, emptyState, KYRA, makeRegistry, PARTY_A, VALEROS } from "../fixtures/helpers.ts";

const registry = makeRegistry();
const members = [VALEROS, KYRA];

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return "no-error";
}

const heal: StepPlan = { id: "heal", kind: "set-actor-hp", targetUuid: VALEROS, label: "Heal Valeros", params: { amount: 12 } };
const wounded: StepPlan = { id: "wounded", kind: "remove-condition", targetUuid: VALEROS, label: "Remove wounded", params: { slug: "wounded" } };

function dueTreatWounds(): { state: WorldState; id: string; ctx: ReturnType<typeof contextFactory> } {
  const ctx = contextFactory({ worldTime: 0 });
  const assigned = assignActivity(emptyState(), { rosterKey: PARTY_A, actorUuid: KYRA, activityId: "pf2e.treat-wounds", memberUuids: members, targetUuids: [VALEROS] }, ctx.next(), registry);
  const state = syncClock(syncClock(assigned.state, ctx.next(0)).state, ctx.next(600)).state;
  return { state, id: assigned.assignmentId!, ctx };
}

const success = { resolution: "rolled" as const, degree: 2 as const, secret: false, summary: "Healed 12." };

describe("degree of success for hand-entered totals (C1)", () => {
  it.each([
    [30, 20, null, 3],
    [20, 20, null, 2],
    [19, 20, null, 1],
    [10, 20, null, 0],
    [11, 20, null, 1],
    [19, 20, 20, 2],
    [10, 20, 20, 1],
    [30, 20, 1, 2],
    [20, 20, 1, 1],
    [40, 20, 20, 3],
    [-5, 20, 1, 0],
  ])("total %i vs DC %i (natural %s) → degree %i", (total, dc, natural, expected) => {
    expect(degreeOfSuccess(total, dc, natural)).toBe(expected);
  });

  it("rejects non-finite input", () => {
    expect(() => degreeOfSuccess(Number.NaN, 10)).toThrow(RangeError);
  });
});

describe("resolving assignments", () => {
  it("refuses to resolve a timed task before it is due unless the GM gives a reason", () => {
    const ctx = contextFactory({ worldTime: 0 });
    const assigned = assignActivity(emptyState(), { rosterKey: PARTY_A, actorUuid: KYRA, activityId: "pf2e.treat-wounds", memberUuids: members }, ctx.next(), registry);
    const command = { rosterKey: PARTY_A, assignmentId: assigned.assignmentId!, expectedRevision: 0, outcome: success, steps: [] };
    expect(code(() => resolveAssignment(assigned.state, command, ctx.next()))).toBe("not-due");
    const early = resolveAssignment(assigned.state, { ...command, earlyReason: "The party waited" }, ctx.next());
    expect(currentAssignment(early.state, PARTY_A, KYRA, "task")).toBeNull();
    expect(early.state.history.at(-1)).toMatchObject({ kind: "resolved", reasonCode: "early", degree: 2 });
  });

  it("finishes at once when there is nothing to change", () => {
    const { state, id, ctx } = dueTreatWounds();
    const result = resolveAssignment(state, { rosterKey: PARTY_A, assignmentId: id, expectedRevision: 1, outcome: success, steps: [] }, ctx.next());
    expect(result.operationId).toBeNull();
    expect(result.state.rosterStates[PARTY_A]!.assignments[id]).toMatchObject({ status: "resolved", outcome: { degree: 2, summary: "Healed 12." } });
  });

  it("writes the operation and every step before anything is applied", () => {
    const { state, id, ctx } = dueTreatWounds();
    const result = resolveAssignment(state, { rosterKey: PARTY_A, assignmentId: id, expectedRevision: 1, outcome: success, steps: [heal, wounded] }, ctx.next());
    const op = result.state.operations[result.operationId!]!;
    expect(op).toMatchObject({ status: "applying", closesAssignment: true, assignmentId: id });
    expect(op.steps.map((s) => [s.id, s.status])).toEqual([["heal", "pending"], ["wounded", "pending"]]);
    expect(result.state.rosterStates[PARTY_A]!.assignments[id]).toMatchObject({ status: "resolving", operationId: op.id });
    expect(pendingSteps(result.state, op.id).map((s) => s.id)).toEqual(["heal", "wounded"]);
  });

  it("records the cooldown from the rule-defined start, not from resolution time (D2)", () => {
    const { state, id, ctx } = dueTreatWounds();
    const result = resolveAssignment(
      state,
      { rosterKey: PARTY_A, assignmentId: id, expectedRevision: 1, outcome: success, steps: [], cooldowns: [{ activityId: "pf2e.treat-wounds", targetUuid: VALEROS, start: 0, expires: 3600 }] },
      ctx.next(900),
    );
    expect(activeCooldown(result.state, "pf2e.treat-wounds", VALEROS, 3599)).not.toBeNull();
    expect(activeCooldown(result.state, "pf2e.treat-wounds", VALEROS, 3600)).toBeNull();
  });

  it("never stores a secret degree publicly", () => {
    const { state, id, ctx } = dueTreatWounds();
    const command = { rosterKey: PARTY_A, assignmentId: id, expectedRevision: 1, steps: [] };
    expect(code(() => resolveAssignment(state, { ...command, outcome: { resolution: "rolled", degree: 3, secret: true, summary: "" } }, ctx.next()))).toBe("secret-leak");
    const ok = resolveAssignment(state, { ...command, outcome: { resolution: "rolled", degree: null, secret: true, summary: "Resolved by the GM." } }, ctx.next());
    expect(JSON.stringify(ok.state)).not.toMatch(/"degree":[0-3]/);
    // Tampered stored state is refused on load, too.
    const tampered = JSON.parse(JSON.stringify(ok.state));
    tampered.rosterStates[PARTY_A].assignments[id].outcome.degree = 3;
    expect(loadState(tampered).status).toBe("corrupt");
  });

  it("rejects stale revisions and replays", () => {
    const { state, id, ctx } = dueTreatWounds();
    expect(code(() => resolveAssignment(state, { rosterKey: PARTY_A, assignmentId: id, expectedRevision: 0, outcome: success, steps: [] }, ctx.next()))).toBe("stale-revision");
    const op = ctx.next();
    const first = resolveAssignment(state, { rosterKey: PARTY_A, assignmentId: id, expectedRevision: 1, outcome: success, steps: [heal] }, op);
    const replay = resolveAssignment(first.state, { rosterKey: PARTY_A, assignmentId: id, expectedRevision: 1, outcome: success, steps: [heal] }, op);
    expect(replay.changed).toBe(false);
  });

  it("keeps a travel activity open when recording a check", () => {
    const ctx = contextFactory({ worldTime: 0 });
    const assigned = assignActivity(emptyState(), { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.search", memberUuids: members }, ctx.next(), registry);
    const result = resolveAssignment(
      assigned.state,
      { rosterKey: PARTY_A, assignmentId: assigned.assignmentId!, expectedRevision: 0, outcome: { resolution: "rolled", degree: null, secret: true, summary: "" }, steps: [], keepOpen: true },
      ctx.next(),
    );
    expect(currentAssignment(result.state, PARTY_A, VALEROS, "travel")).toMatchObject({ status: "active" });
    expect(result.state.history.at(-1)).toMatchObject({ kind: "check-recorded", degree: null });
  });

  it("rejects malformed steps", () => {
    const { state, id, ctx } = dueTreatWounds();
    const bad = (steps: StepPlan[]) => code(() => resolveAssignment(state, { rosterKey: PARTY_A, assignmentId: id, expectedRevision: 1, outcome: success, steps }, ctx.next()));
    expect(bad([heal, heal])).toBe("invalid-steps");
    expect(bad([{ ...heal, kind: "run-macro" as never }])).toBe("invalid-steps");
    expect(bad([{ ...heal, params: { fn: (() => 1) as never } }])).toBe("invalid-steps");
    expect(bad([{ ...heal, targetUuid: "not a uuid" }])).toBe("invalid-steps");
  });
});

describe("applying steps and reconciling (B3)", () => {
  function opened() {
    const { state, id, ctx } = dueTreatWounds();
    const result = resolveAssignment(state, { rosterKey: PARTY_A, assignmentId: id, expectedRevision: 1, outcome: success, steps: [heal, wounded] }, ctx.next());
    return { state: result.state, id, opId: result.operationId!, ctx };
  }

  it("resolves the assignment once every step is done", () => {
    const opening = opened();
    const { id, opId, ctx } = opening;
    let { state } = opening;
    state = recordStep(state, { operationId: opId, stepId: "heal", status: "done" }, ctx.next()).state;
    state = recordStep(state, { operationId: opId, stepId: "wounded", status: "done" }, ctx.next()).state;
    state = completeOperation(state, { operationId: opId }, ctx.next()).state;
    expect(state.operations[opId]!.status).toBe("applied");
    expect(state.rosterStates[PARTY_A]!.assignments[id]!.status).toBe("resolved");
    expect(operationsNeedingAttention(state)).toHaveLength(0);
  });

  it("stops at a failure and waits for a GM decision", () => {
    const opening = opened();
    const { id, opId, ctx } = opening;
    let { state } = opening;
    state = recordStep(state, { operationId: opId, stepId: "heal", status: "uncertain", error: "network" }, ctx.next()).state;
    expect(code(() => completeOperation(state, { operationId: opId }, ctx.next()))).toBe("steps-pending");
    // The executor stops after a non-done step, so the next step stays pending; a GM sees it.
    expect(operationsNeedingAttention(state).map((op) => op.id)).toEqual([opId]);
    // GM checked the sheet: the healing did land.
    state = reconcileStep(state, { operationId: opId, stepId: "heal", action: "mark-done", note: "HP is right" }, ctx.next()).state;
    state = recordStep(state, { operationId: opId, stepId: "wounded", status: "done" }, ctx.next()).state;
    state = completeOperation(state, { operationId: opId }, ctx.next()).state;
    expect(state.rosterStates[PARTY_A]!.assignments[id]!.status).toBe("resolved");
    expect(state.history.some((h) => h.kind === "operation-reconciled" && h.reasonCode === "mark-done")).toBe(true);
  });

  it("marks the assignment partly applied when a step fails for good", () => {
    const opening = opened();
    const { id, opId, ctx } = opening;
    let { state } = opening;
    state = recordStep(state, { operationId: opId, stepId: "heal", status: "done" }, ctx.next()).state;
    state = recordStep(state, { operationId: opId, stepId: "wounded", status: "failed", error: "no permission" }, ctx.next()).state;
    state = completeOperation(state, { operationId: opId }, ctx.next()).state;
    expect(state.operations[opId]!.status).toBe("failed-partial");
    expect(state.rosterStates[PARTY_A]!.assignments[id]!.status).toBe("failed-partial");
    // Retry puts the step back in the queue and the assignment back to resolving.
    state = reconcileStep(state, { operationId: opId, stepId: "wounded", action: "retry" }, ctx.next()).state;
    expect(pendingSteps(state, opId).map((s) => s.id)).toEqual(["wounded"]);
    expect(state.rosterStates[PARTY_A]!.assignments[id]!.status).toBe("resolving");
  });

  it("refuses to record a step twice or reconcile a step that succeeded", () => {
    const opening = opened();
    const { opId, ctx } = opening;
    let { state } = opening;
    state = recordStep(state, { operationId: opId, stepId: "heal", status: "done" }, ctx.next()).state;
    expect(code(() => recordStep(state, { operationId: opId, stepId: "heal", status: "done" }, ctx.next()))).toBe("step-not-pending");
    expect(code(() => reconcileStep(state, { operationId: opId, stepId: "heal", action: "retry" }, ctx.next()))).toBe("step-not-failed");
  });

  it("blocks a new resolution while an operation is unfinished", () => {
    const { state, id, ctx } = opened();
    expect(code(() => resolveAssignment(state, { rosterKey: PARTY_A, assignmentId: id, expectedRevision: 2, outcome: success, steps: [] }, ctx.next()))).toBe("operation-in-progress");
  });

  it("survives a reload mid-operation: the stored operation validates and still lists its pending steps", () => {
    const { state, opId } = opened();
    const reloaded = loadState(JSON.parse(JSON.stringify(state)));
    expect(reloaded.status).toBe("ok");
    expect(pendingSteps(reloaded.state, opId).map((s) => s.id)).toEqual(["heal", "wounded"]);
  });
});

describe("secret records", () => {
  const record = {
    id: "SECRET0000000001",
    rosterKey: PARTY_A,
    assignmentId: "AAAAAAAAAAAAAAA1",
    actorUuid: KYRA,
    activityId: "pf2e.identify-magic",
    statistic: "arcana",
    dc: 25,
    total: 31,
    natural: 14,
    degree: 2,
    note: "It's a +1 longsword",
    worldTime: 100,
  };

  it("accepts a well-formed record and rejects tampered ones", () => {
    expect(parseSecretRecord(record)).toEqual(record);
    expect(parseSecretRecord({ ...record, degree: 7 })).toBeNull();
    expect(parseSecretRecord({ ...record, natural: 21 })).toBeNull();
    expect(parseSecretRecord({ ...record, dc: 12.5 })).toBeNull();
    expect(parseSecretRecord({ ...record, actorUuid: "<img>" })).toBeNull();
    expect(parseSecretRecord("junk")).toBeNull();
  });

  it("merges records from several GMs, newest wins, junk dropped, bounded", () => {
    const newer = { ...record, note: "Actually cursed", worldTime: 200 };
    const merged = mergeSecretRecords([record, "junk"], [newer], [{ ...record, id: "SECRET0000000002" }]);
    expect(merged.map((r) => [r.id, r.note])).toEqual([
      ["SECRET0000000002", "It's a +1 longsword"],
      ["SECRET0000000001", "Actually cursed"],
    ]);
    const many = Array.from({ length: 600 }, (_, i) => ({ ...record, id: `S${String(i).padStart(15, "0")}`, worldTime: i }));
    expect(mergeSecretRecords(many)).toHaveLength(500);
  });
});
