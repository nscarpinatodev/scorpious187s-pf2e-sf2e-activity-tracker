import { describe, expect, it, vi } from "vitest";
import { PrivateNotesStore, WorldStateStore, type StateIO } from "../../src/adapters/storage.ts";
import { ActivityController, type CheckRequest, type ControllerPorts, type ResultCard, type StepOutcome } from "../../src/app/controller.ts";
import { loadState } from "../../src/domain/migrations.ts";
import type { CalendarProposal } from "../../src/domain/plan-proposals.ts";
import type { Operation, OperationStep, WorldState } from "../../src/domain/types.ts";
import { requestOption, type CheckMessageReading } from "../../src/rules/check-request.ts";
import { DOWNTIME_PLANNERS } from "../../src/rules/downtime-planners.ts";
import { PlannerRegistry, type ActorReading, type CheckResult } from "../../src/rules/planners.ts";
import { actor, GM_USER, idFactory, KYRA, makeRegistry, PARTY_A, PLAYER_ONE, roster, VALEROS } from "../fixtures/helpers.ts";

/*
 * The controller's downtime calendar, automatic income and chat cards, with the real PF2e downtime
 * rules and a fake for every Foundry port (store, roller, executor, chat, actor flags). MOCKS: they
 * prove ordering and checks given those ports, not the Foundry adapters (see docs/MANUAL-QA.md).
 */

function reading(uuid: string, name: string): ActorReading {
  return {
    uuid,
    name,
    type: "character",
    level: 3,
    hp: { value: 10, max: 40, temp: 0 },
    dying: 0,
    wounded: 0,
    focus: null,
    skills: { crafting: { rank: 2, label: "Crafting" }, society: { rank: 1, label: "Society" } },
    feats: [],
    items: [],
    conModifier: 2,
    traits: [],
  };
}

function makeRig() {
  let stored: unknown = {};
  let time = 10_000;
  let user = { id: GM_USER, isGM: true, isActiveGM: true };
  const io: StateIO = {
    read: () => structuredClone(stored),
    write: async (value: WorldState) => {
      if (!user.isGM) throw new Error("server: user lacks SETTINGS_MODIFY");
      stored = JSON.parse(JSON.stringify(value));
    },
    canWrite: () => user.isGM,
    readBackups: () => [],
    writeBackups: async () => undefined,
  };
  const planners = new PlannerRegistry();
  for (const planner of DOWNTIME_PLANNERS) planners.register(planner);
  let nextCheck: CheckResult = { statistic: "crafting", dc: 18, total: 22, natural: 12, degree: 2, secret: false };
  const checks = { roll: vi.fn(async (_request: CheckRequest): Promise<CheckResult> => structuredClone(nextCheck)) };
  const executed: OperationStep[] = [];
  const executor = {
    execute: vi.fn(async (_operation: Operation, step: OperationStep): Promise<StepOutcome> => {
      executed.push(structuredClone(step));
      return { status: "done" };
    }),
  };
  const cards: ResultCard[] = [];
  let heroPoints = 1;
  const flags = new Map<string, CalendarProposal>();
  const ports: ControllerPorts = {
    store: new WorldStateStore(io),
    notes: new PrivateNotesStore({ read: () => ({}), write: async () => undefined }),
    registry: makeRegistry("pf2e"),
    planners,
    user: () => user,
    worldTime: () => time,
    newId: idFactory("C"),
    rosters: () => [roster(PARTY_A, "Party A", [actor(KYRA, "Kyra", { isOwner: true }), actor(VALEROS, "Valeros", { isOwner: true })])],
    proposals: () => [],
    writeProposal: async () => undefined,
    clearProposal: async () => undefined,
    userOwnsActor: (userId, actorUuid) => userId === GM_USER || (userId === PLAYER_ONE && actorUuid === KYRA),
    autoAccept: () => false,
    readings: { actor: (uuid) => (uuid === KYRA ? reading(KYRA, "Kyra") : uuid === VALEROS ? reading(VALEROS, "Valeros") : null), item: () => null },
    checks,
    resources: { value: (_actor, resource) => (resource === "hero-points" ? heroPoints : 0), spend: async () => void (heroPoints -= 1) },
    executor,
    cards: { post: async (card) => void cards.push(structuredClone(card)) },
    activityLabel: (id) => id,
    calendarProposals: {
      read: (uuids) => uuids.filter((u) => flags.has(u)).map((u) => ({ actorUuid: u, raw: structuredClone(flags.get(u)), attestedUserId: PLAYER_ONE })),
      write: async (uuid, payload) => void flags.set(uuid, structuredClone(payload)),
      clear: async (uuid) => void flags.delete(uuid),
    },
  };
  const controller = new ActivityController(ports);
  return {
    controller,
    state: (): WorldState => loadState(structuredClone(stored)).state,
    plan: () => loadState(structuredClone(stored)).state.plans[PARTY_A]!,
    executed,
    cards,
    checks,
    flags,
    setNextCheck: (check: CheckResult) => (nextCheck = check),
    setTime: (t: number) => (time = t),
    setHeroPoints: (n: number) => (heroPoints = n),
    asPlayer: () => (user = { id: PLAYER_ONE, isGM: false, isActiveGM: false }),
    asGM: () => (user = { id: GM_USER, isGM: true, isActiveGM: true }),
  };
}

function rollReading(checkId: string, overrides: Partial<CheckMessageReading> = {}): CheckMessageReading {
  return {
    actorUuid: KYRA,
    authorMayRoll: true,
    authorName: "Sam",
    contextType: "skill-check",
    options: ["action:earn-income", requestOption(checkId)],
    domains: ["crafting", "skill-check"],
    dc: 18,
    total: 25,
    natural: 15,
    degree: 2,
    isCheckRoll: true,
    ...overrides,
  };
}

describe("automatic income and chat cards", () => {
  it("pays Earn Income as days are worked and posts what happened", async () => {
    const rig = makeRig();
    const gm = rig.controller;
    await gm.assign(PARTY_A, KYRA, "pf2e.earn-income", { assignmentId: null, revision: null }, { inputs: { taskLevel: 3 } });
    const id = Object.keys(rig.state().rosterStates[PARTY_A]!.assignments)[0]!;
    const preview = await gm.preview(PARTY_A, id, { method: "manual", statistic: "crafting", dc: 18, degree: 2, secret: false });
    await gm.apply(preview);
    expect(rig.cards.at(-1)).toMatchObject({ actorUuid: KYRA, activityId: "pf2e.earn-income" });

    await gm.grantDowntime(PARTY_A, [KYRA], 3);
    await gm.spendDowntime(PARTY_A, 3, false);
    const job = rig.state().rosterStates[PARTY_A]!.assignments[id]!.job as { accruedCopper: number; paidCopper: number; dailyCopper: number };
    expect(job.accruedCopper).toBe(3 * job.dailyCopper);
    expect(job.paidCopper).toBe(job.accruedCopper);
    expect(rig.executed.filter((s) => s.kind === "add-coins").map((s) => s.params.copper)).toEqual([job.accruedCopper]);
    expect(rig.cards.at(-1)!.lines[0]).toMatch(/^Earned .* added to the character's coins\.$/);
    expect(rig.cards.at(-1)!.lines.some((l) => l.startsWith("✓ Add"))).toBe(true);
  });

  it("puts a rolled check's total, DC and degree on the card, and nothing of the kind for an entered result", async () => {
    const rig = makeRig();
    const gm = rig.controller;
    await gm.assign(PARTY_A, KYRA, "pf2e.earn-income", { assignmentId: null, revision: null }, { inputs: { taskLevel: 3 } });
    const id = Object.keys(rig.state().rosterStates[PARTY_A]!.assignments)[0]!;
    const check = { statistic: "crafting", dc: 18, total: 9, natural: 4, degree: 1 as const, secret: false };
    await gm.apply(await gm.preview(PARTY_A, id, { method: "rolled", check, secret: false }));
    expect(rig.cards.at(-1)!.lines[0]).toBe("Check: 9 against DC 18, failure.");

    await gm.apply(await gm.preview(PARTY_A, id, { method: "manual", statistic: "crafting", dc: 18, degree: 2, secret: false }));
    expect(rig.cards.at(-1)!.lines[0]).not.toMatch(/^Check:/);
  });
});

describe("downtime calendar", () => {
  async function planned(rig: ReturnType<typeof makeRig>) {
    const gm = rig.controller;
    await gm.createPlan(PARTY_A, 3);
    const earn = (await gm.addPlanTask(PARTY_A, KYRA, "pf2e.earn-income", { inputs: { taskLevel: 3 }, targetUuids: [], days: [0, 1] }))!;
    await gm.addPlanTask(PARTY_A, KYRA, "pf2e.long-term-rest", { inputs: {}, targetUuids: [], days: [2] });
    await gm.beginPlanChecks(PARTY_A);
    return { earn, checkId: Object.keys(rig.plan().checks)[0]! };
  }

  it("gathers the checks, runs every day, applies the changes and posts each character's summary", async () => {
    const rig = makeRig();
    const gm = rig.controller;
    expect(gm.calendarActivities()).toContain("pf2e.earn-income");
    expect(gm.calendarActivities()).not.toContain("pf2e.create-forgery");
    const { checkId } = await planned(rig);
    expect(rig.state().rosterStates[PARTY_A]!.downtime[KYRA]).toEqual({ granted: 3, spent: 0 });
    await expect(gm.previewPlanRun(PARTY_A)).rejects.toMatchObject({ code: "checks-missing" });

    await gm.rollPlanCheck(PARTY_A, checkId, "Earn Income");
    expect(rig.checks.roll).toHaveBeenCalledWith(expect.objectContaining({ actorUuid: KYRA, statistic: "crafting", secret: false, rollOptions: ["action:earn-income", requestOption(checkId)] }));
    const preview = await gm.previewPlanRun(PARTY_A);
    await gm.applyPlanRun(preview, { advanceClock: false });

    expect(rig.executed.map((s) => s.kind)).toEqual(["add-coins", "set-actor-hp"]);
    expect(rig.plan().status).toBe("done");
    expect(rig.state().rosterStates[PARTY_A]!.downtime[KYRA]).toEqual({ granted: 3, spent: 3 });
    const card = rig.cards.find((c) => c.actorUuid === KYRA && c.activityId === null)!;
    expect(card.lines.join(" ")).toMatch(/2 days worked: .* earned, added to the character's coins\./);
    expect(rig.cards.find((c) => c.actorUuid === VALEROS)!.lines).toEqual(["3 free days."]);
  });

  it("takes a player's roll from the check request, refuses a mismatched one, and a reroll only when paid for", async () => {
    const rig = makeRig();
    const gm = rig.controller;
    const { checkId } = await planned(rig);
    await expect(gm.notePlanRoll(rollReading(checkId, { domains: ["society"] }))).rejects.toMatchObject({ code: "roll-refused" });
    expect(await gm.notePlanRoll(rollReading(checkId, { degree: 1, total: 15 }))).toBe(true);
    expect(rig.plan().checks[checkId]!.result).toMatchObject({ degree: 1, rolledBy: "Sam", resources: { "hero-points": 1 } });
    // The same marker without a reroll is ignored.
    expect(await gm.notePlanRoll(rollReading(checkId, { degree: 3 }))).toBe(false);
    // A Hero Point reroll whose point was not spent is refused; once spent, it is taken.
    const reroll = rollReading(checkId, { degree: 2, options: ["action:earn-income", requestOption(checkId), "check:reroll", "check:reroll:hero-points"] });
    await expect(gm.notePlanRoll(reroll)).rejects.toMatchObject({ code: "roll-refused" });
    rig.setHeroPoints(0);
    expect(await gm.notePlanRoll(reroll)).toBe(true);
    expect(rig.plan().checks[checkId]!.result).toMatchObject({ degree: 2, reroll: "hero-points", rolledBy: "Sam" });
  });

  it("lets a player propose their own days, which the GM accepts", async () => {
    const rig = makeRig();
    await rig.controller.createPlan(PARTY_A, 2);
    rig.asPlayer();
    await rig.controller.proposePlan(PARTY_A, KYRA, ["n1", null], { n1: { activityId: "pf2e.earn-income", values: { taskLevel: "2" } } });
    await expect(rig.controller.proposePlan(PARTY_A, VALEROS, [null, null], {})).rejects.toMatchObject({ code: "not-permitted" });
    rig.asGM();
    expect(rig.controller.planProposals(PARTY_A)).toMatchObject([{ actorUuid: KYRA, ok: true }]);
    await rig.controller.acceptPlanProposal(PARTY_A, KYRA);
    const row = rig.plan().rows[KYRA]!;
    const [taskId] = Object.keys(row.tasks);
    expect(row.days).toEqual([taskId, null]);
    expect(row.tasks[taskId!]).toMatchObject({ activityId: "pf2e.earn-income", inputs: { taskLevel: 2 } });
    expect(rig.flags.size).toBe(0);
  });
});
