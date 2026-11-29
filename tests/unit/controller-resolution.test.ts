import { describe, expect, it, vi } from "vitest";
import { PrivateNotesStore, WorldStateStore, type StateIO } from "../../src/adapters/storage.ts";
import { ActivityController, type CheckRequest, type ControllerPorts, type Decision, type StepOutcome } from "../../src/app/controller.ts";
import { SECONDS_PER_DAY } from "../../src/constants.ts";
import { loadState } from "../../src/domain/migrations.ts";
import { operationsNeedingAttention, type StepPlan } from "../../src/domain/resolution.ts";
import type { SecretRecord } from "../../src/domain/secrets.ts";
import type { Degree, Operation, OperationStep, WorldState } from "../../src/domain/types.ts";
import { RAISE_A_SHIELD_EFFECT, SCOUTING_EFFECT } from "../../src/rules/encounter.ts";
import { PlannerRegistry, type ActivityPlanner, type ActorReading, type CheckResult, type DiceRequest, type PlanInput, type PlannedOutcome } from "../../src/rules/planners.ts";
import { actor, EZREN, GM_USER, idFactory, KYRA, makeRegistry, MERISIEL, PARTY_A, PARTY_B, PLAYER_ONE, roster, VALEROS } from "../fixtures/helpers.ts";

/**
 * Resolution, clock, downtime and handoff flows of the controller, with a fake for every port.
 * These are MOCKS: the store, executor, dice, check roller, clock and GM-only secret store are all
 * in-memory fakes. They prove the controller's ordering and permission logic given those ports;
 * they say nothing about the real Foundry/PF2e adapters (see docs/MANUAL-QA.md for runtime checks).
 * Copied and extended from the fake world in tests/unit/controller.test.ts.
 */

const NONE = { assignmentId: null, revision: null };
const GM_TWO = "GMUSER0000000002";
const IMMUNITY_EFFECT = "Compendium.pf2e.feat-effects.Item.IMMUNITYEFFECT01";

function reading(uuid: string, name: string, overrides: Partial<ActorReading> = {}): ActorReading {
  return {
    uuid,
    name,
    type: "character",
    level: 3,
    hp: { value: 20, max: 40, temp: 0 },
    dying: 0,
    wounded: 0,
    focus: null,
    skills: { medicine: { rank: 2, label: "Medicine" }, stealth: { rank: 1, label: "Stealth" } },
    feats: [],
    items: [],
    conModifier: 2,
    effects: [],
    initiativeStatistic: "perception",
    traits: ["humanoid"],
    ...overrides,
  };
}

interface PlanConfig {
  /** Steps the fake planner returns. */
  steps: (input: PlanInput) => StepPlan[];
  secretNote: string;
  /** Eligibility problems reported on the next re-check. */
  problems: string[];
  /** When true, the planner's rules make the outcome secret whatever the GM's decision said. */
  forceSecret: boolean;
}

function defaultSteps(input: PlanInput): StepPlan[] {
  const target = input.assignment.targetUuids[0] ?? input.assignment.actorUuid;
  return [
    { id: "heal", kind: "set-actor-hp", targetUuid: target, label: "Heal", params: { amount: input.dice.heal ?? 0 } },
    { id: "unwound", kind: "remove-condition", targetUuid: target, label: "Remove wounded", params: { slug: "wounded" } },
    { id: "immunity", kind: "apply-effect", targetUuid: target, label: "Immunity", params: { effectUuid: IMMUNITY_EFFECT, start: input.assignment.start } },
  ];
}

function makeRig() {
  let stored: unknown = {};
  let time = 1000;
  let activeGM = GM_USER;
  let writes = 0;
  /** When a number, that many more writes succeed and the next one fails. */
  let failAfter: number | null = null;
  const gms = new Set([GM_USER, GM_TWO]);
  const newId = idFactory("W");

  const config: PlanConfig = { steps: defaultSteps, secretNote: "", problems: [], forceSecret: false };
  const readings = new Map<string, ActorReading>([
    [VALEROS, reading(VALEROS, "Valeros")],
    [KYRA, reading(KYRA, "Kyra")],
    [MERISIEL, reading(MERISIEL, "Merisiel")],
    [EZREN, reading(EZREN, "Ezren")],
  ]);

  const readState = (): WorldState => loadState(structuredClone(stored)).state;

  /* -------- planners -------- */
  const healer: ActivityPlanner = {
    activityIds: ["pf2e.treat-wounds", "pf2e.identify-magic"],
    eligibility: () => ({ problems: [...config.problems], warnings: [], gmDecisions: [] }),
    dice: (input): DiceRequest[] => (input.degree !== null && input.degree >= 2 ? [{ key: "heal", formula: "2d8", label: "Healing", purpose: "healing" }] : []),
    plan: (input): PlannedOutcome => {
      const secret = input.secret || config.forceSecret;
      return {
        outcome: { resolution: input.method, degree: secret ? null : input.degree, secret, summary: secret ? "Resolved by the GM." : "Treated." },
        steps: config.steps(input),
        cooldowns: [],
        warnings: [],
        gmDecisions: [],
        keepOpen: false,
        secretNote: config.secretNote,
      };
    },
  };
  // A buggy planner that puts a secret degree into the public outcome.
  const leaky: ActivityPlanner = {
    activityIds: ["pf2e.repair"],
    plan: (input) => ({
      outcome: { resolution: input.method, degree: input.degree, secret: input.secret, summary: "Leaks." },
      steps: [],
      cooldowns: [],
      warnings: [],
      gmDecisions: [],
      keepOpen: false,
    }),
  };
  const earner: ActivityPlanner = {
    activityIds: ["pf2e.earn-income"],
    plan: (input) => healer.plan(input),
    accrue: (assignment, days) => ({ accruedCopper: (assignment.daysWorked + days) * 10 }),
  };
  const planners = new PlannerRegistry();
  planners.register(healer);
  planners.register(leaky);
  planners.register(earner);

  /* -------- other ports -------- */
  const secrets: SecretRecord[] = [];
  const secretStore = { save: vi.fn(async (record: SecretRecord) => void secrets.push(structuredClone(record))) };
  let nextCheck: CheckResult = { statistic: "medicine", dc: 23, total: 31, natural: 15, degree: 2, secret: true };
  const checks = { roll: vi.fn(async (_request: CheckRequest): Promise<CheckResult> => structuredClone(nextCheck)) };
  const dice = { roll: vi.fn(async (_request: DiceRequest, _options: { secret: boolean; actorUuid: string | null }) => 17) };
  const clock = {
    advance: vi.fn(async (seconds: number) => {
      time += seconds;
    }),
  };

  const executed: { stepId: string; operation: Operation; assignmentStatus: string | null }[] = [];
  const script = new Map<string, (StepOutcome | Error)[]>();
  const executor = {
    execute: vi.fn(async (operation: Operation, step: OperationStep, _worldTime: number): Promise<StepOutcome> => {
      // What the durable state says at the moment a document is about to change.
      const state = readState();
      const live = state.operations[operation.id]!;
      const assignment = live.rosterKey && live.assignmentId ? state.rosterStates[live.rosterKey]?.assignments[live.assignmentId] : undefined;
      executed.push({ stepId: step.id, operation: structuredClone(live), assignmentStatus: assignment?.status ?? null });
      const next = script.get(step.id)?.shift();
      if (next instanceof Error) throw next;
      return next ?? { status: "done" };
    }),
  };

  function client(userId: string, overrides: Partial<ControllerPorts> = {}): ActivityController {
    const isGM = gms.has(userId);
    const io: StateIO = {
      read: () => structuredClone(stored),
      write: async (value: WorldState) => {
        // The platform rule the module relies on: only users with SETTINGS_MODIFY can write.
        if (!isGM) throw new Error("server: user lacks SETTINGS_MODIFY");
        if (failAfter !== null) {
          if (failAfter === 0) {
            failAfter = null;
            throw new Error("simulated state write failure");
          }
          failAfter -= 1;
        }
        stored = JSON.parse(JSON.stringify(value));
        writes += 1;
      },
      canWrite: () => isGM,
      readBackups: () => [],
      writeBackups: async () => undefined,
    };
    const ports: ControllerPorts = {
      store: new WorldStateStore(io),
      notes: new PrivateNotesStore({ read: () => ({}), write: async () => undefined }),
      registry: makeRegistry(),
      planners,
      user: () => ({ id: userId, isGM, isActiveGM: userId === activeGM }),
      worldTime: () => time,
      newId,
      rosters: () => [
        roster(PARTY_A, "Party A", [VALEROS, KYRA, MERISIEL].map((uuid) => actor(uuid, uuid, { isOwner: isGM }))),
        roster(PARTY_B, "Party B", [actor(EZREN, "Ezren", { isOwner: isGM })]),
      ],
      proposals: () => [],
      writeProposal: async () => undefined,
      clearProposal: async () => undefined,
      userOwnsActor: () => isGM,
      autoAccept: () => false,
      readings: { actor: (uuid) => readings.get(uuid) ?? null, item: () => null },
      checks,
      dice,
      clock,
      executor,
      secrets: secretStore,
      ...overrides,
    };
    return new ActivityController(ports);
  }

  return {
    client,
    gm: () => client(GM_USER),
    player: () => client(PLAYER_ONE),
    state: readState,
    raw: () => JSON.stringify(stored),
    writes: () => writes,
    time: () => time,
    setTime: (value: number) => (time = value),
    setActiveGM: (id: string) => (activeGM = id),
    failWriteAfter: (n: number) => (failAfter = n),
    setNextCheck: (check: CheckResult) => (nextCheck = check),
    config,
    readings,
    secrets,
    secretStore,
    checks,
    dice,
    clock,
    executor,
    executed,
    /** Queue outcomes for a step ID; unscripted calls succeed. */
    script: (stepId: string, ...outcomes: (StepOutcome | Error)[]) => script.set(stepId, outcomes),
  };
}

type Rig = ReturnType<typeof makeRig>;

/** Valeros starts Treat Wounds on Kyra at t=1000; due at t=1600. */
async function startTreatment(rig: Rig): Promise<string> {
  const { assignmentId } = await rig.gm().assign(PARTY_A, VALEROS, "pf2e.treat-wounds", NONE, { targetUuids: [KYRA] });
  return assignmentId!;
}

function assignmentOf(rig: Rig, id: string) {
  return rig.state().rosterStates[PARTY_A]!.assignments[id]!;
}

function manual(degree: Degree, secret = false): Decision {
  return { method: "manual", statistic: "medicine", dc: 20, degree, secret };
}

/** Starts treatment and advances the clock until it is due. */
async function dueTreatment(rig: Rig): Promise<string> {
  const id = await startTreatment(rig);
  await rig.gm().advanceClock(rig.time(), 600);
  expect(assignmentOf(rig, id).status).toBe("due");
  return id;
}

/* ---------------------------------------- Preview and apply ---------------------------------------- */

describe("preview", () => {
  it("changes nothing, and rolls the planner's dice with the system roller", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    const before = rig.raw();
    const preview = await rig.gm().preview(PARTY_A, id, manual(2));
    expect(rig.raw()).toBe(before);
    expect(rig.dice.roll).toHaveBeenCalledTimes(1);
    expect(rig.dice.roll).toHaveBeenCalledWith(expect.objectContaining({ key: "heal" }), { secret: false, actorUuid: VALEROS });
    expect(preview).toMatchObject({ rosterKey: PARTY_A, assignmentId: id, expectedRevision: assignmentOf(rig, id).revision, dice: { heal: 17 }, problems: [] });
    expect(preview.plan.steps.map((s) => s.id)).toEqual(["heal", "unwound", "immunity"]);
    expect(preview.plan.steps[0]!.params).toEqual({ amount: 17 });
    expect(rig.executor.execute).not.toHaveBeenCalled();
  });

  it("keeps dice already rolled when rebuilt after a reroll, unless the formula changed", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    const first = await rig.gm().preview(PARTY_A, id, manual(2));
    expect(first.diceFormulas).toEqual({ heal: "2d8" });
    const again = await rig.gm().preview(PARTY_A, id, manual(3), first);
    expect(rig.dice.roll).toHaveBeenCalledTimes(1);
    expect(again.dice).toEqual({ heal: 17 });
    // A failure needs no dice; a later success rolls them afresh.
    const failed = await rig.gm().preview(PARTY_A, id, manual(1), again);
    expect(failed.dice).toEqual({});
    await rig.gm().preview(PARTY_A, id, manual(2), failed);
    expect(rig.dice.roll).toHaveBeenCalledTimes(2);
  });

  it("re-checks eligibility and reports problems found since the assignment started", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    rig.config.problems = ["patient-dying"];
    const preview = await rig.gm().preview(PARTY_A, id, manual(2));
    expect(preview.problems).toEqual(["patient-dying"]);
  });

  it("requires a degree for a manual decision and a check for a rolled one", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    await expect(rig.gm().preview(PARTY_A, id, { method: "manual", degree: null, secret: false })).rejects.toMatchObject({ code: "invalid-outcome" });
    await expect(rig.gm().preview(PARTY_A, id, { method: "rolled", check: null, secret: false })).rejects.toMatchObject({ code: "invalid-outcome" });
  });
});

describe("apply", () => {
  it("writes the operation with all its steps before the executor runs, then completes it", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    const preview = await rig.gm().preview(PARTY_A, id, manual(2));
    const operationId = await rig.gm().apply(preview);
    expect(operationId).not.toBeNull();

    // At the moment the first document change was attempted, the whole plan was already durable.
    const first = rig.executed[0]!;
    expect(first.stepId).toBe("heal");
    expect(first.operation).toMatchObject({ id: operationId, status: "applying", kind: "resolve", assignmentId: id });
    expect(first.operation.steps.map((s) => [s.id, s.status])).toEqual([
      ["heal", "pending"],
      ["unwound", "pending"],
      ["immunity", "pending"],
    ]);
    expect(first.assignmentStatus).toBe("resolving");
    // Each later step sees the earlier ones recorded as done.
    expect(rig.executed[1]!.operation.steps.map((s) => s.status)).toEqual(["done", "pending", "pending"]);
    expect(rig.executed[2]!.operation.steps.map((s) => s.status)).toEqual(["done", "done", "pending"]);

    const state = rig.state();
    expect(state.operations[operationId!]).toMatchObject({ status: "applied" });
    expect(state.operations[operationId!]!.steps.every((s) => s.status === "done")).toBe(true);
    expect(assignmentOf(rig, id)).toMatchObject({ status: "resolved", outcome: { resolution: "manual", degree: 2, secret: false, operationId } });
    expect(rig.executor.execute).toHaveBeenCalledTimes(3);
  });

  it("resolves at once, without an operation, when there is nothing to change", async () => {
    const rig = makeRig();
    rig.config.steps = () => [];
    const id = await dueTreatment(rig);
    const operationId = await rig.gm().apply(await rig.gm().preview(PARTY_A, id, manual(1)));
    expect(operationId).toBeNull();
    expect(assignmentOf(rig, id).status).toBe("resolved");
    expect(rig.executor.execute).not.toHaveBeenCalled();
  });

  it("refuses to resolve a timed task before it is due, and writes nothing", async () => {
    const rig = makeRig();
    const id = await startTreatment(rig);
    const preview = await rig.gm().preview(PARTY_A, id, manual(2));
    const before = rig.raw();
    await expect(rig.gm().apply(preview)).rejects.toMatchObject({ code: "not-due" });
    await expect(rig.gm().apply(preview, { earlyReason: "   " })).rejects.toMatchObject({ code: "not-due" });
    expect(rig.raw()).toBe(before);
    expect(rig.executor.execute).not.toHaveBeenCalled();
  });

  it("resolves early when the GM gives a reason, and logs it", async () => {
    const rig = makeRig();
    const id = await startTreatment(rig);
    const preview = await rig.gm().preview(PARTY_A, id, manual(2));
    const operationId = await rig.gm().apply(preview, { earlyReason: "Interrupted by an ambush" });
    expect(assignmentOf(rig, id).status).toBe("resolved");
    expect(rig.state().history.find((h) => h.kind === "resolved")).toMatchObject({ reasonCode: "early", note: expect.stringContaining("Interrupted by an ambush") });
    expect(rig.state().operations[operationId!]!.status).toBe("applied");
  });

  it("refuses a preview made before the clock moved (here it marked the task due)", async () => {
    const rig = makeRig();
    const id = await startTreatment(rig);
    const preview = await rig.gm().preview(PARTY_A, id, manual(2));
    await rig.gm().advanceClock(1000, 600);
    const before = rig.raw();
    await expect(rig.gm().apply(preview, { earlyReason: "x" })).rejects.toMatchObject({ code: "clock-moved" });
    expect(rig.raw()).toBe(before);
    expect(rig.executor.execute).not.toHaveBeenCalled();
  });

  it("refuses applying the same preview twice", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    const preview = await rig.gm().preview(PARTY_A, id, manual(2));
    await rig.gm().apply(preview);
    await expect(rig.gm().apply(preview)).rejects.toMatchObject({ code: "stale-revision" });
    expect(rig.executor.execute).toHaveBeenCalledTimes(3);
  });

  it("refuses a preview computed at a world time that has since changed, even if the assignment did not", async () => {
    const rig = makeRig();
    const id = await startTreatment(rig);
    const preview = await rig.gm().preview(PARTY_A, id, manual(2));
    expect(preview.worldTime).toBe(1000);
    rig.setTime(1100); // moved by another module; the task is still active, its revision unchanged
    const before = rig.raw();
    await expect(rig.gm().apply(preview, { earlyReason: "Ambush" })).rejects.toMatchObject({ code: "clock-moved" });
    expect(rig.raw()).toBe(before);
    expect(rig.executor.execute).not.toHaveBeenCalled();

    // A fresh preview at the new time is accepted.
    const fresh = await rig.gm().preview(PARTY_A, id, manual(2));
    expect(fresh.worldTime).toBe(1100);
    await rig.gm().apply(fresh, { earlyReason: "Ambush" });
    expect(assignmentOf(rig, id).status).toBe("resolved");
  });

  it("refuses to apply a preview with eligibility problems unless the GM gives a reason", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    rig.config.problems = ["patient-dying"];
    const preview = await rig.gm().preview(PARTY_A, id, manual(2));
    const before = rig.raw();
    await expect(rig.gm().apply(preview)).rejects.toMatchObject({ code: "not-eligible" });
    await expect(rig.gm().apply(preview, { overrideReason: "   " })).rejects.toMatchObject({ code: "not-eligible" });
    // An early reason is not an override reason.
    await expect(rig.gm().apply(preview, { earlyReason: "x" })).rejects.toMatchObject({ code: "not-eligible" });
    expect(rig.raw()).toBe(before);
    expect(rig.executor.execute).not.toHaveBeenCalled();

    await rig.gm().apply(preview, { overrideReason: "Stabilised by a cleric first" });
    expect(assignmentOf(rig, id).status).toBe("resolved");
    expect(rig.executor.execute).toHaveBeenCalledTimes(3);
  });

  it("logs the GM's override reason with the resolution", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    rig.config.problems = ["patient-dying"];
    await rig.gm().apply(await rig.gm().preview(PARTY_A, id, manual(2)), { overrideReason: "Stabilised by a cleric first" });
    expect(assignmentOf(rig, id).overrideReason).toBe("Stabilised by a cleric first");
    const entry = rig.state().history.find((h) => h.kind === "resolved" && h.assignmentId === id);
    expect(entry).toMatchObject({ reasonCode: "override" });
    expect(entry!.note).toContain("Stabilised by a cleric first");
  });
});

/* ---------------------------------------- Failures and continuing ---------------------------------------- */

describe("failed steps", () => {
  it("stop the run and leave the operation needing attention", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    rig.script("unwound", { status: "failed", error: "invalid-condition" });
    const operationId = await rig.gm().apply(await rig.gm().preview(PARTY_A, id, manual(2)));
    expect(rig.executed.map((e) => e.stepId)).toEqual(["heal", "unwound"]);
    const operation = rig.state().operations[operationId!]!;
    expect(operation.status).toBe("applying");
    expect(operation.steps.map((s) => [s.id, s.status, s.error])).toEqual([
      ["heal", "done", null],
      ["unwound", "failed", "invalid-condition"],
      ["immunity", "pending", null],
    ]);
    expect(operationsNeedingAttention(rig.state()).map((op) => op.id)).toEqual([operationId]);
    expect(assignmentOf(rig, id).status).toBe("resolving");
  });

  it("an executor that throws is recorded as uncertain, never guessed", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    rig.script("heal", new Error("socket closed"));
    const operationId = await rig.gm().apply(await rig.gm().preview(PARTY_A, id, manual(2)));
    expect(rig.executed.map((e) => e.stepId)).toEqual(["heal"]);
    expect(rig.state().operations[operationId!]!.steps[0]).toMatchObject({ status: "uncertain", error: "socket closed" });
  });

  it("a failure on the last step closes the operation as failed-partial, for a GM to reconcile", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    rig.script("immunity", { status: "failed", error: "missing-effect" });
    const operationId = await rig.gm().apply(await rig.gm().preview(PARTY_A, id, manual(2)));
    expect(rig.state().operations[operationId!]!.status).toBe("failed-partial");
    expect(assignmentOf(rig, id).status).toBe("failed-partial");
    expect(operationsNeedingAttention(rig.state()).map((op) => op.id)).toEqual([operationId]);

    await rig.gm().reconcile(operationId!, "immunity", "skip", "Applied by hand");
    expect(rig.state().operations[operationId!]!.status).toBe("applied");
    expect(assignmentOf(rig, id).status).toBe("resolved");
    expect(rig.executor.execute).toHaveBeenCalledTimes(3);
  });

  it("do not let later steps run while an earlier step is failed or uncertain, until a GM reconciles it", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    rig.script("heal", new Error("socket closed"));
    const operationId = await rig.gm().apply(await rig.gm().preview(PARTY_A, id, manual(2)));
    expect(rig.executed.map((e) => e.stepId)).toEqual(["heal"]);
    rig.executed.length = 0;

    // The manager's "Continue" button calls continueOperation directly: nothing after "heal" runs.
    const before = rig.raw();
    await rig.gm().continueOperation(operationId!);
    expect(rig.executed).toEqual([]);
    expect(rig.raw()).toBe(before);
    expect(rig.state().operations[operationId!]!.steps.map((s) => s.status)).toEqual(["uncertain", "pending", "pending"]);

    // The GM checks the sheet, sees the healing happened, and marks it done: the rest then runs.
    await rig.gm().reconcile(operationId!, "heal", "mark-done");
    expect(rig.executed.map((e) => e.stepId)).toEqual(["unwound", "immunity"]);
    expect(rig.state().operations[operationId!]!.status).toBe("applied");
    expect(assignmentOf(rig, id).status).toBe("resolved");
  });

  it("a failed middle step also blocks the steps after it", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    rig.script("unwound", { status: "failed", error: "busy" });
    const operationId = await rig.gm().apply(await rig.gm().preview(PARTY_A, id, manual(2)));
    rig.executed.length = 0;
    await rig.gm().continueOperation(operationId!);
    expect(rig.executed).toEqual([]);
    await rig.gm().reconcile(operationId!, "unwound", "skip");
    expect(rig.executed.map((e) => e.stepId)).toEqual(["immunity"]);
    expect(rig.state().operations[operationId!]!.steps.map((s) => s.status)).toEqual(["done", "skipped", "done"]);
    expect(rig.state().operations[operationId!]!.status).toBe("applied");
  });
});

describe("continueOperation", () => {
  it("after a GM retry, resumes only the pending steps", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    rig.script("unwound", { status: "failed", error: "busy" });
    const operationId = await rig.gm().apply(await rig.gm().preview(PARTY_A, id, manual(2)));
    rig.executed.length = 0;

    await rig.gm().reconcile(operationId!, "unwound", "retry");
    expect(rig.executed.map((e) => e.stepId)).toEqual(["unwound", "immunity"]);
    expect(rig.state().operations[operationId!]!.status).toBe("applied");
    expect(assignmentOf(rig, id).status).toBe("resolved");
  });

  it("after an interrupted session, re-runs only the step whose result was never recorded", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    const preview = await rig.gm().preview(PARTY_A, id, manual(2));
    // Writes: 1 resolve, 2 record "heal", then the write recording "unwound" is lost.
    rig.failWriteAfter(2);
    await expect(rig.gm().apply(preview)).rejects.toThrow("simulated state write failure");
    const stuck = Object.values(rig.state().operations)[0]!;
    expect(stuck.steps.map((s) => s.status)).toEqual(["done", "pending", "pending"]);
    rig.executed.length = 0;

    // A fresh client (after a reload) continues: "heal" is not repeated; "unwound" is attempted again
    // (its executor is receipt-guarded or idempotent), then "immunity".
    await rig.gm().continueOperation(stuck.id);
    expect(rig.executed.map((e) => e.stepId)).toEqual(["unwound", "immunity"]);
    expect(rig.state().operations[stuck.id]!.status).toBe("applied");
  });

  it("does nothing more for a finished operation", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    const operationId = await rig.gm().apply(await rig.gm().preview(PARTY_A, id, manual(2)));
    const before = rig.raw();
    await rig.gm().continueOperation(operationId!);
    expect(rig.executor.execute).toHaveBeenCalledTimes(3);
    expect(rig.raw()).toBe(before);
  });

  it("waits on a manual step until the GM marks it done", async () => {
    const rig = makeRig();
    rig.config.steps = (input) => [
      { id: "ask", kind: "manual", targetUuid: null, label: "GM: describe the scar", params: {} },
      ...defaultSteps(input).slice(0, 1),
    ];
    const id = await dueTreatment(rig);
    const operationId = await rig.gm().apply(await rig.gm().preview(PARTY_A, id, manual(2)));
    // Steps run in order: nothing after the manual step runs until the GM has done it.
    expect(rig.executed.map((e) => e.stepId)).toEqual([]);
    expect(rig.state().operations[operationId!]!.status).toBe("applying");
    await rig.gm().reconcile(operationId!, "ask", "mark-done");
    expect(rig.executed.map((e) => e.stepId)).toEqual(["heal"]);
    expect(rig.state().operations[operationId!]!.status).toBe("applied");
    expect(rig.executor.execute).toHaveBeenCalledTimes(1);
  });

  it("refuses an unknown operation, and reports a missing executor as unsupported", async () => {
    const rig = makeRig();
    await expect(rig.gm().continueOperation("NOPE000000000001")).rejects.toMatchObject({ code: "unknown-operation" });
    const id = await dueTreatment(rig);
    const bare = rig.client(GM_USER, { executor: undefined });
    await expect(bare.apply(await bare.preview(PARTY_A, id, manual(2)))).rejects.toMatchObject({ code: "unsupported" });
  });
});

/* ---------------------------------------- Secret checks ---------------------------------------- */

describe("secret checks", () => {
  /** Keys that would carry secret check details if they leaked into public state. */
  function leakedKeys(state: WorldState): string[] {
    const found: string[] = [];
    JSON.stringify(state, (key, value: unknown) => {
      if (["total", "natural", "dc"].includes(key)) found.push(key);
      return value;
    });
    return found;
  }

  it("rollCheck uses the system roller, keeps the details GM-only, and changes no world state", async () => {
    const rig = makeRig();
    const { assignmentId } = await rig.gm().assign(PARTY_A, KYRA, "pf2e.identify-magic", NONE);
    const before = rig.raw();
    const result = await rig.gm().rollCheck(PARTY_A, assignmentId!, { statistic: "arcana", dc: 23, secret: true, label: "Identify Magic" });
    expect(result).toMatchObject({ total: 31, dc: 23, degree: 2 });
    expect(rig.checks.roll).toHaveBeenCalledWith({ actorUuid: KYRA, statistic: "arcana", dc: 23, secret: true, label: "Identify Magic", rollOptions: [] });
    expect(rig.raw()).toBe(before);
    expect(rig.secrets).toHaveLength(1);
    expect(rig.secrets[0]).toMatchObject({ assignmentId, actorUuid: KYRA, activityId: "pf2e.identify-magic", dc: 23, total: 31, natural: 15, degree: 2 });
  });

  it("rerollCheck rerolls a cardless secret check with the system roller, spends the Hero Point, and keeps the new roll", async () => {
    let heroPoints = 1;
    const resources = { value: vi.fn(() => heroPoints), spend: vi.fn(async () => void (heroPoints -= 1)) };
    const rig = makeRig();
    const gm = rig.client(GM_USER, { resources });
    const { assignmentId } = await gm.assign(PARTY_A, KYRA, "pf2e.identify-magic", NONE);
    const first = await gm.rollCheck(PARTY_A, assignmentId!, { statistic: "arcana", dc: 23, secret: true, label: "Identify Magic" });
    rig.setNextCheck({ statistic: "arcana", dc: 23, total: 12, natural: 2, degree: 0, secret: true });
    const kept = await gm.rerollCheck(PARTY_A, assignmentId!, first, { label: "Identify Magic", rollOptions: ["action:identify-magic"], resource: "hero-points", keep: "higher" });
    // A Hero Point always keeps the new roll, even a worse one.
    expect(kept).toMatchObject({ total: 12, degree: 0, reroll: { resource: "hero-points" } });
    expect(rig.checks.roll).toHaveBeenLastCalledWith(expect.objectContaining({ secret: true, rollOptions: ["action:identify-magic", "check:reroll", "check:reroll:hero-points"] }));
    expect(resources.spend).toHaveBeenCalledWith(KYRA, "hero-points");
    expect(heroPoints).toBe(0);
    // Both rolls are kept in the GM-only store.
    expect(rig.secrets.map((s) => s.total)).toEqual([31, 12]);
    await expect(gm.rerollCheck(PARTY_A, assignmentId!, kept, { label: "x", resource: null, keep: "new" })).rejects.toMatchObject({ code: "already-rerolled" });
  });

  it("rerollCheck refuses a Hero Point the character does not have, before rolling", async () => {
    const resources = { value: vi.fn(() => 0), spend: vi.fn(async () => undefined) };
    const rig = makeRig();
    const gm = rig.client(GM_USER, { resources });
    const { assignmentId } = await gm.assign(PARTY_A, KYRA, "pf2e.identify-magic", NONE);
    const first = await gm.rollCheck(PARTY_A, assignmentId!, { statistic: "arcana", dc: 23, secret: true, label: "x" });
    await expect(gm.rerollCheck(PARTY_A, assignmentId!, first, { label: "x", resource: "hero-points", keep: "new" })).rejects.toMatchObject({ code: "no-resource" });
    await expect(gm.rerollCheck(PARTY_A, assignmentId!, first, { label: "x", resource: "mythic-points", keep: "new" })).rejects.toMatchObject({ code: "unsupported" });
    expect(rig.checks.roll).toHaveBeenCalledTimes(1);
    expect(resources.spend).not.toHaveBeenCalled();
  });

  it("rerollCheck without a resource keeps the higher roll when asked", async () => {
    const rig = makeRig();
    const { assignmentId } = await rig.gm().assign(PARTY_A, KYRA, "pf2e.identify-magic", NONE);
    const first = await rig.gm().rollCheck(PARTY_A, assignmentId!, { statistic: "arcana", dc: 23, secret: true, label: "x" });
    rig.setNextCheck({ statistic: "arcana", dc: 23, total: 12, natural: 2, degree: 0, secret: true });
    const kept = await rig.gm().rerollCheck(PARTY_A, assignmentId!, first, { label: "x", resource: null, keep: "higher" });
    expect(kept).toMatchObject({ total: 31, degree: 2, reroll: { resource: null } });
  });

  it("rollCheck refuses malformed statistics and DCs", async () => {
    const rig = makeRig();
    const { assignmentId } = await rig.gm().assign(PARTY_A, KYRA, "pf2e.identify-magic", NONE);
    await expect(rig.gm().rollCheck(PARTY_A, assignmentId!, { statistic: "Arcana!", dc: 10, secret: false, label: "x" })).rejects.toMatchObject({ code: "invalid-statistic" });
    await expect(rig.gm().rollCheck(PARTY_A, assignmentId!, { statistic: "arcana", dc: 201, secret: false, label: "x" })).rejects.toMatchObject({ code: "invalid-dc" });
    await expect(rig.gm().rollCheck(PARTY_A, assignmentId!, { statistic: "arcana", dc: 1.5, secret: false, label: "x" })).rejects.toMatchObject({ code: "invalid-dc" });
    expect(rig.checks.roll).not.toHaveBeenCalled();
  });

  it("a secret outcome's total, DC and degree reach only the GM-only store, never world state", async () => {
    const rig = makeRig();
    rig.config.secretNote = "The ring is cursed: wearer cannot remove it";
    const id = await dueTreatment(rig);
    const check: CheckResult = { statistic: "medicine", dc: 23, total: 31, natural: 15, degree: 2, secret: true };
    const preview = await rig.gm().preview(PARTY_A, id, { method: "rolled", check, secret: true });
    expect(rig.dice.roll).toHaveBeenCalledWith(expect.anything(), { secret: true, actorUuid: VALEROS });
    await rig.gm().apply(preview);

    const state = rig.state();
    expect(assignmentOf(rig, id).outcome).toMatchObject({ resolution: "rolled", degree: null, secret: true, summary: "Resolved by the GM." });
    expect(state.history.every((h) => h.degree === null)).toBe(true);
    expect(leakedKeys(state)).toEqual([]);
    expect(rig.raw()).not.toContain("cursed");

    expect(rig.secrets).toHaveLength(1);
    expect(rig.secrets[0]).toMatchObject({ assignmentId: id, statistic: "medicine", dc: 23, total: 31, natural: 15, degree: 2, note: rig.config.secretNote });
  });

  it("a hand-decided secret degree is kept GM-only too", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    await rig.gm().apply(await rig.gm().preview(PARTY_A, id, manual(3, true)));
    expect(assignmentOf(rig, id).outcome).toMatchObject({ degree: null, secret: true });
    expect(rig.state().history.every((h) => h.degree === null)).toBe(true);
    expect(rig.secrets[0]).toMatchObject({ degree: 3 });
  });

  it("keeps the DC and statistic of a hand-decided secret result in the GM-only record", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    const preview = await rig.gm().preview(PARTY_A, id, manual(3, true));
    expect(preview.check).toEqual({ statistic: "medicine", dc: 20, total: null, natural: null, degree: 3, secret: true });
    await rig.gm().apply(preview);
    expect(rig.secrets).toHaveLength(1);
    expect(rig.secrets[0]).toMatchObject({ statistic: "medicine", dc: 20, total: null, natural: null, degree: 3 });
    expect(leakedKeys(rig.state())).toEqual([]);
  });

  it("refuses an outcome whose planner leaked a secret degree, and writes and saves nothing", async () => {
    const rig = makeRig();
    const { assignmentId } = await rig.gm().assign(PARTY_A, KYRA, "pf2e.repair", NONE);
    await rig.gm().advanceClock(rig.time(), 600);
    const preview = await rig.gm().preview(PARTY_A, assignmentId!, manual(0, true));
    const before = rig.raw();
    await expect(rig.gm().apply(preview)).rejects.toMatchObject({ code: "secret-leak" });
    expect(rig.raw()).toBe(before);
    expect(rig.secrets).toHaveLength(0);
  });

  it("treats a rolled check marked secret as secret even if the decision flag is false", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    const check: CheckResult = { statistic: "medicine", dc: 23, total: 31, natural: 15, degree: 2, secret: true };
    const preview = await rig.gm().preview(PARTY_A, id, { method: "rolled", check, secret: false });
    expect(preview.decision.secret).toBe(true);
    expect(preview.plan.outcome).toMatchObject({ degree: null, secret: true });
    // The dice were rolled as secret too.
    expect(rig.dice.roll).toHaveBeenCalledWith(expect.anything(), { secret: true, actorUuid: VALEROS });
    await rig.gm().apply(preview);
    expect(assignmentOf(rig, id).outcome).toMatchObject({ degree: null, secret: true });
    expect(rig.state().history.every((h) => h.degree === null)).toBe(true);
    expect(leakedKeys(rig.state())).toEqual([]);
    expect(rig.secrets[0]).toMatchObject({ dc: 23, total: 31, natural: 15, degree: 2 });
  });

  it("treats an outcome the planner's rules made secret as secret, and saves it GM-only", async () => {
    const rig = makeRig();
    rig.config.forceSecret = true;
    const id = await dueTreatment(rig);
    const preview = await rig.gm().preview(PARTY_A, id, manual(1, false));
    expect(preview.decision.secret).toBe(true);
    await rig.gm().apply(preview);
    expect(assignmentOf(rig, id).outcome).toMatchObject({ degree: null, secret: true });
    expect(rig.secrets[0]).toMatchObject({ statistic: "medicine", dc: 20, degree: 1 });
  });

  it("refuses a secret outcome before writing anything when the GM-only store is unavailable", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    const noSecrets = rig.client(GM_USER, { secrets: undefined });
    const preview = await noSecrets.preview(PARTY_A, id, manual(2, true));
    const before = rig.raw();
    await expect(noSecrets.apply(preview)).rejects.toMatchObject({ code: "unsupported" });
    expect(rig.raw()).toBe(before);
    expect(assignmentOf(rig, id).status).toBe("due");
    expect(rig.executor.execute).not.toHaveBeenCalled();
    // A public outcome needs no GM-only store.
    await noSecrets.apply(await noSecrets.preview(PARTY_A, id, manual(2)));
    expect(assignmentOf(rig, id).status).toBe("resolved");
  });
});

/* ---------------------------------------- Permissions ---------------------------------------- */

describe("a non-GM", () => {
  it("cannot preview, apply, roll, continue, reconcile, move the clock, grant or spend days, or hand off", async () => {
    const rig = makeRig();
    const id = await dueTreatment(rig);
    const preview = await rig.gm().preview(PARTY_A, id, manual(2));
    const before = rig.raw();
    vi.clearAllMocks(); // forget the GM's own setup calls (advance, dice)
    const player = rig.player();
    const denied = { code: "not-permitted" };

    await expect(player.preview(PARTY_A, id, manual(2))).rejects.toMatchObject(denied);
    await expect(player.apply(preview)).rejects.toMatchObject(denied);
    await expect(player.apply(preview, { earlyReason: "please" })).rejects.toMatchObject(denied);
    await expect(player.rollCheck(PARTY_A, id, { statistic: "medicine", dc: 15, secret: false, label: "x" })).rejects.toMatchObject(denied);
    await expect(player.continueOperation("ANYOPERATION0001")).rejects.toMatchObject(denied);
    await expect(player.reconcile("ANYOPERATION0001", "heal", "mark-done")).rejects.toMatchObject(denied);
    await expect(player.advanceClock(rig.time(), 600)).rejects.toMatchObject(denied);
    await expect(player.grantDowntime(PARTY_A, [VALEROS], 3)).rejects.toMatchObject(denied);
    await expect(player.spendDowntime(PARTY_A, 1, true)).rejects.toMatchObject(denied);
    expect(() => player.previewHandoff(PARTY_A)).toThrow(expect.objectContaining(denied));
    await expect(player.applyHandoff(PARTY_A, { steps: [], lines: [], gmDecisions: [], summary: "" })).rejects.toMatchObject(denied);
    // syncClock is background upkeep: a player's client silently does nothing.
    await expect(player.syncClock()).resolves.toEqual({ rewoundBy: 0 });

    expect(rig.raw()).toBe(before);
    expect(rig.clock.advance).not.toHaveBeenCalled();
    expect(rig.checks.roll).not.toHaveBeenCalled();
    expect(rig.executor.execute).not.toHaveBeenCalled();
    expect(rig.dice.roll).not.toHaveBeenCalled();
    expect(rig.secretStore.save).not.toHaveBeenCalled();
  });
});

/* ---------------------------------------- Clock ---------------------------------------- */

describe("clock", () => {
  it("previewClock lists what would start or become due, and changes nothing", async () => {
    const rig = makeRig();
    const id = await startTreatment(rig);
    const before = rig.raw();
    expect(rig.gm().previewClock(599)).toEqual({ from: 1000, to: 1599, events: [] });
    expect(rig.gm().previewClock(600)).toEqual({
      from: 1000,
      to: 1600,
      events: [{ kind: "due", at: 1600, rosterKey: PARTY_A, assignmentId: id, actorUuid: VALEROS, activityId: "pf2e.treat-wounds" }],
    });
    expect(rig.raw()).toBe(before);
    expect(rig.clock.advance).not.toHaveBeenCalled();
    for (const bad of [0, -60, 1.5, Number.NaN, 31_536_001]) expect(() => rig.gm().previewClock(bad)).toThrow(expect.objectContaining({ code: "invalid-advance" }));
  });

  it("advanceClock calls the clock once and only marks work due, never resolving or applying it", async () => {
    const rig = makeRig();
    const id = await startTreatment(rig);
    await rig.gm().advanceClock(1000, 3600);
    expect(rig.clock.advance).toHaveBeenCalledTimes(1);
    expect(rig.clock.advance).toHaveBeenCalledWith(3600);
    expect(assignmentOf(rig, id)).toMatchObject({ status: "due", outcome: null, operationId: null });
    expect(rig.state().history.map((h) => h.kind)).not.toContain("resolved");
    expect(Object.keys(rig.state().operations)).toHaveLength(0);
    expect(rig.executor.execute).not.toHaveBeenCalled();
    expect(rig.checks.roll).not.toHaveBeenCalled();
    expect(rig.dice.roll).not.toHaveBeenCalled();
  });

  it("refuses when the clock moved after the preview ('clock-moved'), without advancing", async () => {
    const rig = makeRig();
    await startTreatment(rig);
    const { from } = rig.gm().previewClock(600);
    rig.setTime(1060); // another GM or module moved the clock
    await expect(rig.gm().advanceClock(from, 600)).rejects.toMatchObject({ code: "clock-moved" });
    expect(rig.clock.advance).not.toHaveBeenCalled();
  });

  it("refuses an invalid span before touching the clock", async () => {
    const rig = makeRig();
    await expect(rig.gm().advanceClock(1000, 0)).rejects.toMatchObject({ code: "invalid-advance" });
    await expect(rig.gm().advanceClock(1000, 2.5)).rejects.toMatchObject({ code: "invalid-advance" });
    expect(rig.clock.advance).not.toHaveBeenCalled();
  });

  it("reports an unavailable clock as unsupported", async () => {
    const rig = makeRig();
    await expect(rig.client(GM_USER, { clock: undefined }).advanceClock(1000, 60)).rejects.toMatchObject({ code: "unsupported" });
  });

  it("syncClock runs only on the active GM, and is idempotent", async () => {
    const rig = makeRig();
    const id = await startTreatment(rig);
    rig.setTime(1600); // moved by something else (another module, a macro)
    await rig.client(GM_TWO).syncClock();
    expect(assignmentOf(rig, id).status).toBe("active");

    await rig.gm().syncClock();
    expect(assignmentOf(rig, id).status).toBe("due");
    const after = rig.raw();
    await rig.gm().syncClock();
    expect(rig.raw()).toBe(after);
  });

  it("a non-active GM's advance moves the clock once and leaves syncing to the active GM", async () => {
    const rig = makeRig();
    const id = await startTreatment(rig);
    await rig.client(GM_TWO).advanceClock(1000, 600);
    expect(rig.clock.advance).toHaveBeenCalledTimes(1);
    expect(assignmentOf(rig, id).status).toBe("active");
    await rig.gm().syncClock();
    expect(assignmentOf(rig, id).status).toBe("due");
  });

  it("syncClock reports a rewind and does not undo anything", async () => {
    const rig = makeRig();
    const id = await startTreatment(rig);
    await rig.gm().advanceClock(1000, 600);
    rig.setTime(1300);
    expect(await rig.gm().syncClock()).toEqual({ rewoundBy: 300 });
    expect(assignmentOf(rig, id).status).toBe("due");
    expect(rig.state().history.at(-1)).toMatchObject({ kind: "clock-rewound", note: "300" });
  });
});

/* ---------------------------------------- Downtime ---------------------------------------- */

describe("downtime", () => {
  async function party(rig: Rig): Promise<string[]> {
    const ids: string[] = [];
    for (const uuid of [VALEROS, KYRA, MERISIEL]) {
      const { assignmentId } = await rig.gm().assign(PARTY_A, uuid, "pf2e.earn-income", NONE);
      ids.push(assignmentId!);
    }
    return ids;
  }

  it("grants days to each named member separately", async () => {
    const rig = makeRig();
    await rig.gm().grantDowntime(PARTY_A, [VALEROS, KYRA], 7, "Week in town");
    expect(rig.state().rosterStates[PARTY_A]!.downtime).toEqual({ [VALEROS]: { granted: 7, spent: 0 }, [KYRA]: { granted: 7, spent: 0 } });
    expect(rig.clock.advance).not.toHaveBeenCalled();
  });

  it("will not grant to a non-member or an invalid number of days", async () => {
    const rig = makeRig();
    await expect(rig.gm().grantDowntime(PARTY_A, [EZREN], 3)).rejects.toMatchObject({ code: "not-a-member" });
    await expect(rig.gm().grantDowntime(PARTY_A, [VALEROS], 0)).rejects.toMatchObject({ code: "invalid-days" });
    await expect(rig.gm().grantDowntime("Actor.NOPARTY000000001", [VALEROS], 1)).rejects.toMatchObject({ code: "unknown-roster" });
    expect(rig.writes()).toBe(0);
  });

  it("spending with advanceClock advances the clock once for the whole party", async () => {
    const rig = makeRig();
    await party(rig);
    await rig.gm().grantDowntime(PARTY_A, [VALEROS, KYRA, MERISIEL], 5);
    const worked = await rig.gm().spendDowntime(PARTY_A, 3, true);
    expect(worked.map((w) => [w.actorUuid, w.days])).toEqual([
      [VALEROS, 3],
      [KYRA, 3],
      [MERISIEL, 3],
    ]);
    expect(rig.clock.advance).toHaveBeenCalledTimes(1);
    expect(rig.clock.advance).toHaveBeenCalledWith(3 * SECONDS_PER_DAY);
    expect(rig.time()).toBe(1000 + 3 * SECONDS_PER_DAY);
    const budgets = rig.state().rosterStates[PARTY_A]!.downtime;
    expect(Object.values(budgets)).toEqual([
      { granted: 5, spent: 3 },
      { granted: 5, spent: 3 },
      { granted: 5, spent: 3 },
    ]);
  });

  it("spending without advanceClock leaves the clock alone, and accrues job data in the same write", async () => {
    const rig = makeRig();
    const [valeros] = await party(rig);
    await rig.gm().grantDowntime(PARTY_A, [VALEROS], 2);
    const writesBefore = rig.writes();
    const worked = await rig.gm().spendDowntime(PARTY_A, 5, false);
    expect(worked).toEqual([{ rosterKey: PARTY_A, assignmentId: valeros, actorUuid: VALEROS, activityId: "pf2e.earn-income", days: 2, totalDays: 2 }]);
    expect(rig.writes()).toBe(writesBefore + 1);
    expect(assignmentOf(rig, valeros!)).toMatchObject({ daysWorked: 2, job: { accruedCopper: 20 } });
    expect(rig.clock.advance).not.toHaveBeenCalled();
    expect(rig.time()).toBe(1000);
  });

  it("refuses an invalid number of days before moving the clock", async () => {
    const rig = makeRig();
    await party(rig);
    await rig.gm().grantDowntime(PARTY_A, [VALEROS], 2);
    await expect(rig.gm().spendDowntime(PARTY_A, 0, true)).rejects.toMatchObject({ code: "invalid-days" });
    expect(rig.clock.advance).not.toHaveBeenCalled();
  });

  it("checks the clock can be advanced before spending days, so days and clock move together", async () => {
    const rig = makeRig();
    await party(rig);
    await rig.gm().grantDowntime(PARTY_A, [VALEROS, KYRA], 3);
    const before = rig.raw();
    const noClock = rig.client(GM_USER, { clock: undefined });
    await expect(noClock.spendDowntime(PARTY_A, 2, true)).rejects.toMatchObject({ code: "unsupported" });
    expect(rig.raw()).toBe(before);
    expect(rig.state().rosterStates[PARTY_A]!.downtime[VALEROS]).toEqual({ granted: 3, spent: 0 });
    // Without a clock advance, the same client can still spend days.
    expect(await noClock.spendDowntime(PARTY_A, 2, false)).toHaveLength(2);
  });

  it("refuses an invalid number of days before spending or checking the clock, with or without an advance", async () => {
    const rig = makeRig();
    await party(rig);
    await rig.gm().grantDowntime(PARTY_A, [VALEROS], 3);
    const before = rig.raw();
    for (const days of [0, -1, 1.5, 366]) {
      await expect(rig.gm().spendDowntime(PARTY_A, days, true)).rejects.toMatchObject({ code: "invalid-days" });
      await expect(rig.gm().spendDowntime(PARTY_A, days, false)).rejects.toMatchObject({ code: "invalid-days" });
    }
    expect(rig.raw()).toBe(before);
    expect(rig.clock.advance).not.toHaveBeenCalled();
  });

  it.todo(
    // Still open, narrowly: the clock port and span are checked before spending, but "clock-moved" is
    // only detected after the days are written (advanceClock compares the time read before the write).
    // If another GM moves the clock during that write, the days stay spent and the clock does not move.
    // src/app/controller.ts:466-474
    "never leaves days spent without the clock advance when the clock moves during the write",
  );
});

/* ---------------------------------------- Encounter handoff ---------------------------------------- */

describe("encounter handoff", () => {
  async function travelling(rig: Rig): Promise<void> {
    await rig.gm().assign(PARTY_A, VALEROS, "pf2e.avoid-notice", NONE);
    await rig.gm().assign(PARTY_A, KYRA, "pf2e.scout", NONE);
    await rig.gm().assign(PARTY_A, MERISIEL, "pf2e.defend", NONE);
    rig.readings.set(MERISIEL, {
      ...rig.readings.get(MERISIEL)!,
      items: [
        {
          uuid: `${MERISIEL}.Item.SHIELD0000000001`,
          name: "Steel Shield",
          slug: "steel-shield",
          type: "shield",
          level: 0,
          rarity: "common",
          hp: { value: 20, max: 20, brokenThreshold: 10 },
          hardness: 5,
          equipped: true,
          held: true,
          identified: true,
        },
      ],
    });
  }

  it("previewHandoff plans from live readings and the current travel activities, changing nothing", async () => {
    const rig = makeRig();
    await travelling(rig);
    const before = rig.raw();
    const plan = rig.gm().previewHandoff(PARTY_A);
    expect(rig.raw()).toBe(before);
    expect(plan.steps.map((s) => [s.kind, s.targetUuid, s.params])).toEqual([
      ["set-initiative-statistic", VALEROS, { to: "stealth", from: "perception" }],
      ["apply-effect", VALEROS, { effectUuid: SCOUTING_EFFECT }],
      ["apply-effect", KYRA, { effectUuid: SCOUTING_EFFECT }],
      ["apply-effect", MERISIEL, { effectUuid: SCOUTING_EFFECT }],
      ["apply-effect", MERISIEL, { effectUuid: RAISE_A_SHIELD_EFFECT }],
    ]);
    expect(rig.executor.execute).not.toHaveBeenCalled();
  });

  it("applyHandoff writes one operation with every step, then performs them in order", async () => {
    const rig = makeRig();
    await travelling(rig);
    const plan = rig.gm().previewHandoff(PARTY_A);
    const operationId = await rig.gm().applyHandoff(PARTY_A, plan);
    expect(rig.executed).toHaveLength(5);
    expect(rig.executed[0]!.operation).toMatchObject({ id: operationId, kind: "encounter-handoff", status: "applying", assignmentId: null });
    expect(rig.executed[0]!.operation.steps).toHaveLength(5);
    expect(rig.executed[0]!.operation.steps.every((s) => s.status === "pending")).toBe(true);
    expect(rig.executed.map((e) => e.stepId)).toEqual(plan.steps.map((s) => s.id));
    expect(rig.state().operations[operationId!]!.status).toBe("applied");
  });

  it("applies nothing for an empty plan", async () => {
    const rig = makeRig();
    const plan = rig.gm().previewHandoff(PARTY_B);
    expect(plan.steps).toEqual([]);
    expect(await rig.gm().applyHandoff(PARTY_B, plan)).toBeNull();
    expect(rig.writes()).toBe(0);
  });

  it("refuses an unknown roster, and needs the readings capability", async () => {
    const rig = makeRig();
    expect(() => rig.gm().previewHandoff("Actor.NOPARTY000000001")).toThrow(expect.objectContaining({ code: "unknown-roster" }));
    expect(() => rig.client(GM_USER, { readings: undefined }).previewHandoff(PARTY_A)).toThrow(expect.objectContaining({ code: "unsupported" }));
  });

  it("refuses to apply the same handoff twice at the same world time, from this GM or another", async () => {
    const rig = makeRig();
    await travelling(rig);
    const plan = rig.gm().previewHandoff(PARTY_A);
    await rig.gm().applyHandoff(PARTY_A, plan);
    const before = rig.raw();
    await expect(rig.gm().applyHandoff(PARTY_A, plan)).rejects.toMatchObject({ code: "duplicate-handoff" });
    await expect(rig.client(GM_TWO).applyHandoff(PARTY_A, plan)).rejects.toMatchObject({ code: "duplicate-handoff" });
    expect(rig.raw()).toBe(before);
    expect(rig.executor.execute).toHaveBeenCalledTimes(5);
    expect(Object.values(rig.state().operations).filter((op) => op.kind === "encounter-handoff")).toHaveLength(1);
  });

  it("allows a new handoff for a later encounter, and handoffs for different parties at once", async () => {
    const rig = makeRig();
    await travelling(rig);
    await rig.gm().assign(PARTY_B, EZREN, "pf2e.avoid-notice", NONE);
    await rig.gm().applyHandoff(PARTY_A, rig.gm().previewHandoff(PARTY_A));
    expect(await rig.gm().applyHandoff(PARTY_B, rig.gm().previewHandoff(PARTY_B))).not.toBeNull();
    rig.setTime(rig.time() + 3600);
    expect(await rig.gm().applyHandoff(PARTY_A, rig.gm().previewHandoff(PARTY_A))).not.toBeNull();
    expect(Object.values(rig.state().operations).filter((op) => op.kind === "encounter-handoff")).toHaveLength(3);
  });

  it.todo(
    // planHandoff() only recognises pf2e activity IDs ("pf2e.scout", "pf2e.avoid-notice", ...) and
    // pf2e compendium effect UUIDs, so in an sf2e world (activity IDs "sf2e.*") the handoff never
    // plans a step. src/rules/encounter.ts:22-24, 56, 64, 93
    "plans the handoff for sf2e activities with sf2e's own effects",
  );
});
