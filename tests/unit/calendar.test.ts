import { describe, expect, it } from "vitest";
import { STATE_SCHEMA_VERSION } from "../../src/constants.ts";
import { loadState } from "../../src/domain/migrations.ts";
import { parseCalendarProposal } from "../../src/domain/plan-proposals.ts";
import {
  addPlanChecks,
  addPlanTask,
  beginPlanChecks,
  cancelPlan,
  completePlanRun,
  createPlan,
  recordPlanCheck,
  removePlanTask,
  replacePlanRow,
  reopenPlan,
  setPlanDays,
  type DowntimePlan,
  type PlanCheckResult,
} from "../../src/domain/plans.ts";
import type { WorldState } from "../../src/domain/types.ts";
import { parseWorldState } from "../../src/domain/validation.ts";
import { DOWNTIME_PLANNERS } from "../../src/rules/downtime-planners.ts";
import { CALENDAR_BEHAVIORS, checksNeeded, firstDayNeedingCheck, runPlan, type RunnerInput } from "../../src/rules/plan-runner.ts";
import { PlannerRegistry, type ActorReading, type ItemReading } from "../../src/rules/planners.ts";
import { contextFactory, emptyState, KYRA, makeRegistry, PARTY_A, VALEROS } from "../fixtures/helpers.ts";

/*
 * The downtime calendar: its state operations, the checks it asks for and what running it does.
 * Mock-level: pure functions with hand-built actor and item readings, no Foundry.
 */

const registry = makeRegistry("pf2e");
const planners = new PlannerRegistry();
for (const planner of DOWNTIME_PLANNERS) planners.register(planner);
const ALLOWED = new Set(Object.keys(CALENDAR_BEHAVIORS));
const CRAFT_ITEM = "Compendium.pf2e.equipment-srd.Item.CRAFTITEM0000001";

function reading(uuid: string, overrides: Partial<ActorReading> = {}): ActorReading {
  return {
    uuid,
    name: uuid === KYRA ? "Kyra" : "Valeros",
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
    ...overrides,
  };
}

function craftItem(priceCopper = 1000): ItemReading & { priceCopper: number; traits: string[] } {
  return {
    uuid: CRAFT_ITEM,
    name: "Lantern",
    slug: "lantern",
    type: "equipment",
    level: 1,
    rarity: "common",
    hp: null,
    hardness: 0,
    equipped: false,
    held: false,
    identified: true,
    priceCopper,
    traits: [],
  };
}

function world() {
  const ctx = contextFactory({ worldTime: 5000 });
  let state: WorldState = emptyState();
  const run = <T extends { state: WorldState }>(op: (s: WorldState) => T): T => {
    const result = op(state);
    state = result.state;
    return result;
  };
  return { ctx, run, get: () => state, plan: () => state.plans[PARTY_A]! };
}

function rolled(degree: 0 | 1 | 2 | 3, resources: Record<string, number> = {}): PlanCheckResult {
  return { total: 20, natural: 10, degree, rolledBy: "Sam", method: "rolled", resources, reroll: null };
}

function runnerInput(plan: DowntimePlan, targets: RunnerInput["targets"] = {}): RunnerInput {
  return {
    plan,
    definitions: (id) => registry.get(id),
    planners,
    actors: { [KYRA]: reading(KYRA), [VALEROS]: reading(VALEROS) },
    targets,
    worldTime: 5000,
    label: (id) => id.split(".")[1]!,
  };
}

describe("calendar state", () => {
  it("grants the calendar's days to every member in the same step", () => {
    const w = world();
    w.run((s) => createPlan(s, { rosterKey: PARTY_A, memberUuids: [KYRA, VALEROS], days: 7 }, w.ctx.next()));
    expect(w.plan()).toMatchObject({ days: 7, status: "planning" });
    expect(w.plan().rows[KYRA]!.days).toEqual([null, null, null, null, null, null, null]);
    expect(w.get().rosterStates[PARTY_A]!.downtime[KYRA]).toEqual({ granted: 7, spent: 0 });
    expect(() => parseWorldState(JSON.parse(JSON.stringify(w.get())), STATE_SCHEMA_VERSION)).not.toThrow();
    // Only one open calendar per party.
    expect(() => createPlan(w.get(), { rosterKey: PARTY_A, memberUuids: [KYRA], days: 3 }, w.ctx.next())).toThrow(/Finish or cancel/);
  });

  it("upgrades a schema 4 world: a finished calendar ran all its days, an open one none", () => {
    const w = world();
    w.run((s) => createPlan(s, { rosterKey: PARTY_A, memberUuids: [KYRA], days: 5 }, w.ctx.next()));
    const raw = JSON.parse(JSON.stringify(w.get())) as { schemaVersion: number; plans: Record<string, Record<string, unknown>> };
    raw.schemaVersion = 4;
    delete raw.plans[PARTY_A]!.ranDays;
    const open = loadState(structuredClone(raw));
    expect(open).toMatchObject({ status: "migrated", writable: true });
    expect(open.state.plans[PARTY_A]).toMatchObject({ status: "planning", ranDays: 0 });
    raw.plans[PARTY_A]!.status = "done";
    expect(loadState(raw).state.plans[PARTY_A]).toMatchObject({ status: "done", ranDays: 5 });
  });

  it("adds tasks, fills days (one or all) and frees them again", () => {
    const w = world();
    w.run((s) => createPlan(s, { rosterKey: PARTY_A, memberUuids: [KYRA], days: 4 }, w.ctx.next()));
    const { taskId: earn } = w.run((s) => addPlanTask(s, { rosterKey: PARTY_A, actorUuid: KYRA, activityId: "pf2e.earn-income", inputs: { taskLevel: 2 }, targetUuids: [], days: [0, 1], allowed: ALLOWED }, w.ctx.next()));
    const { taskId: rest } = w.run((s) => addPlanTask(s, { rosterKey: PARTY_A, actorUuid: KYRA, activityId: "pf2e.long-term-rest", inputs: {}, targetUuids: [], allowed: ALLOWED }, w.ctx.next()));
    w.run((s) => setPlanDays(s, { rosterKey: PARTY_A, actorUuid: KYRA, days: [2, 3], taskId: rest }, w.ctx.next()));
    expect(w.plan().rows[KYRA]!.days).toEqual([earn, earn, rest, rest]);
    w.run((s) => setPlanDays(s, { rosterKey: PARTY_A, actorUuid: KYRA, days: [0, 1, 2, 3], taskId: rest }, w.ctx.next()));
    expect(w.plan().rows[KYRA]!.days).toEqual([rest, rest, rest, rest]);
    w.run((s) => removePlanTask(s, { rosterKey: PARTY_A, actorUuid: KYRA, taskId: rest! }, w.ctx.next()));
    expect(w.plan().rows[KYRA]!.days).toEqual([null, null, null, null]);
  });

  it("refuses activities the calendar cannot run, days off the calendar and changes after planning", () => {
    const w = world();
    w.run((s) => createPlan(s, { rosterKey: PARTY_A, memberUuids: [KYRA], days: 2 }, w.ctx.next()));
    expect(() => addPlanTask(w.get(), { rosterKey: PARTY_A, actorUuid: KYRA, activityId: "pf2e.create-forgery", inputs: {}, targetUuids: [], allowed: ALLOWED }, w.ctx.next())).toThrow(/cannot be planned/);
    expect(() => setPlanDays(w.get(), { rosterKey: PARTY_A, actorUuid: KYRA, days: [5], taskId: null }, w.ctx.next())).toThrow(/not on this calendar/);
    w.run((s) => beginPlanChecks(s, { rosterKey: PARTY_A, checks: [] }, w.ctx.next()));
    expect(() => setPlanDays(w.get(), { rosterKey: PARTY_A, actorUuid: KYRA, days: [0], taskId: null }, w.ctx.next())).toThrow(/being planned/);
    w.run((s) => reopenPlan(s, { rosterKey: PARTY_A }, w.ctx.next()));
    expect(w.plan().status).toBe("planning");
  });

  it("takes a check's first result, and a second one only as a single reroll", () => {
    const w = world();
    w.run((s) => createPlan(s, { rosterKey: PARTY_A, memberUuids: [KYRA], days: 1 }, w.ctx.next()));
    const { taskId } = w.run((s) => addPlanTask(s, { rosterKey: PARTY_A, actorUuid: KYRA, activityId: "pf2e.earn-income", inputs: { taskLevel: 1 }, targetUuids: [], days: [0], allowed: ALLOWED }, w.ctx.next()));
    w.run((s) => beginPlanChecks(s, { rosterKey: PARTY_A, checks: [{ actorUuid: KYRA, taskId: taskId!, day: null, statistic: "crafting", dc: 15 }] }, w.ctx.next()));
    const id = Object.keys(w.plan().checks)[0]!;
    expect(id).toMatch(/^[a-z0-9]{16}$/);
    w.run((s) => recordPlanCheck(s, { rosterKey: PARTY_A, checkId: id, result: rolled(1, { "hero-points": 1 }) }, w.ctx.next()));
    // A second roll that is not a reroll changes nothing.
    w.run((s) => recordPlanCheck(s, { rosterKey: PARTY_A, checkId: id, result: rolled(3) }, w.ctx.next()));
    expect(w.plan().checks[id]!.result!.degree).toBe(1);
    w.run((s) => recordPlanCheck(s, { rosterKey: PARTY_A, checkId: id, result: { ...rolled(2), reroll: "hero-points" }, reroll: true }, w.ctx.next()));
    expect(w.plan().checks[id]!.result).toMatchObject({ degree: 2, reroll: "hero-points", resources: { "hero-points": 1 } });
    expect(() => recordPlanCheck(w.get(), { rosterKey: PARTY_A, checkId: id, result: { ...rolled(3), reroll: "plain" }, reroll: true }, w.ctx.next())).toThrow(/already rerolled/);
  });

  it("cancelling takes back the days it granted", () => {
    const w = world();
    w.run((s) => createPlan(s, { rosterKey: PARTY_A, memberUuids: [KYRA], days: 5 }, w.ctx.next()));
    w.run((s) => cancelPlan(s, { rosterKey: PARTY_A }, w.ctx.next()));
    expect(w.get().rosterStates[PARTY_A]!.downtime[KYRA]).toEqual({ granted: 0, spent: 0 });
    expect(w.plan().status).toBe("done");
  });

  it("upgrades schema 2 state with no calendars", () => {
    const v2 = { ...JSON.parse(JSON.stringify(emptyState())), schemaVersion: 2 } as Record<string, unknown>;
    delete v2.plans;
    const loaded = loadState(v2);
    expect(loaded).toMatchObject({ status: "migrated", writable: true });
    expect(loaded.state.plans).toEqual({});
  });
});

describe("running a calendar", () => {
  /** Kyra: Earn Income days 1–2, Long-Term Rest days 3–4, Craft days 5–7 (the player's example). */
  function weekOfDowntime() {
    const w = world();
    w.run((s) => createPlan(s, { rosterKey: PARTY_A, memberUuids: [KYRA, VALEROS], days: 7 }, w.ctx.next()));
    const add = (activityId: string, inputs: Record<string, unknown>, targetUuids: string[], days: number[]) =>
      w.run((s) => addPlanTask(s, { rosterKey: PARTY_A, actorUuid: KYRA, activityId, inputs, targetUuids, days, allowed: ALLOWED }, w.ctx.next())).taskId!;
    const earn = add("pf2e.earn-income", { taskLevel: 3 }, [], [0, 1]);
    const rest = add("pf2e.long-term-rest", {}, [], [2, 3]);
    const make = add("pf2e.craft", { quantity: 1, hasFormula: true, accessApproved: false }, [CRAFT_ITEM], [4, 5, 6]);
    const targets = { [`${KYRA}|${make}`]: [craftItem()] };
    return { w, earn, rest, make, targets };
  }

  it("asks for one Earn Income check and the Craft check, and none for resting", () => {
    const { w, earn, make, targets } = weekOfDowntime();
    const checks = checksNeeded(runnerInput(w.plan(), targets));
    expect(checks).toEqual([
      { actorUuid: KYRA, taskId: earn, day: null, statistic: "crafting", dc: 18, neededOn: 0 },
      // The Craft check comes on the day its setup ends (day 5; one setup day with the formula).
      { actorUuid: KYRA, taskId: make, day: null, statistic: "crafting", dc: 15, neededOn: 4 },
    ]);
  });

  it("pays income, rests and crafts in order, and carries an unfinished item to the next calendar", () => {
    const { w, earn, rest, make, targets } = weekOfDowntime();
    const specs = checksNeeded(runnerInput(w.plan(), targets));
    w.run((s) => beginPlanChecks(s, { rosterKey: PARTY_A, checks: specs }, w.ctx.next()));
    for (const check of Object.values(w.plan().checks)) w.run((s) => recordPlanCheck(s, { rosterKey: PARTY_A, checkId: check.id, result: rolled(2) }, w.ctx.next()));

    const { actors } = runPlan(runnerInput(w.plan(), targets));
    const kyra = actors.find((a) => a.actorUuid === KYRA)!;
    // One group of changes per task, so one task waiting for the GM does not hold back another.
    expect(kyra.groups!.map((g) => [g.taskId, g.steps.map((s) => s.kind)])).toEqual([
      [earn, ["add-coins"]],
      [rest, ["set-actor-hp", "set-actor-hp"]],
      [make, ["remove-coins"]],
    ]);
    expect(kyra.steps.every((s) => /^[a-z0-9-]{1,40}$/.test(s.id))).toBe(true);
    expect(new Set(kyra.steps.map((s) => s.id)).size).toBe(kyra.steps.length);
    // Two days of Earn Income at task level 3 (success, expert): paid once, at the end.
    const payout = kyra.steps.find((s) => s.kind === "add-coins")!;
    expect(payout.params.copper).toBe(2 * (kyra.tasks[earn]!.job as { dailyCopper: number }).dailyCopper);
    expect(kyra.tasks[earn]).toMatchObject({ daysWorked: 2, finished: true });
    // Craft: 1 setup day with the formula, check (success), 2 extra days; not finished yet.
    expect(kyra.tasks[make]).toMatchObject({ daysWorked: 3, finished: false, job: { stage: "working", extraDaysWorked: 2 } });
    expect(kyra.lines.join(" ")).toContain("continues on the next calendar");
    // Valeros planned nothing: seven free days.
    expect(actors.find((a) => a.actorUuid === VALEROS)!.lines).toEqual(["7 free days."]);

    const { operationIds } = w.run((s) => completePlanRun(s, { rosterKey: PARTY_A, planId: w.plan().id, actors }, w.ctx.next()));
    expect(operationIds[KYRA]).toHaveLength(3);
    expect(operationIds[VALEROS]).toEqual([]);
    expect(w.plan().status).toBe("done");
    expect(w.get().rosterStates[PARTY_A]!.downtime[KYRA]).toEqual({ granted: 7, spent: 7 });
    expect(() => parseWorldState(JSON.parse(JSON.stringify(w.get())), STATE_SCHEMA_VERSION)).not.toThrow();

    // The next calendar starts with the unfinished Craft project; finishing it hands the item over.
    w.run((s) => createPlan(s, { rosterKey: PARTY_A, memberUuids: [KYRA, VALEROS], days: 30 }, w.ctx.next()));
    expect(Object.keys(w.plan().rows[KYRA]!.tasks)).toEqual([make]);
    w.run((s) => setPlanDays(s, { rosterKey: PARTY_A, actorUuid: KYRA, days: Array.from({ length: 30 }, (_, i) => i), taskId: make }, w.ctx.next()));
    expect(checksNeeded(runnerInput(w.plan(), targets))).toEqual([]);
    w.run((s) => beginPlanChecks(s, { rosterKey: PARTY_A, checks: [] }, w.ctx.next()));
    const next = runPlan(runnerInput(w.plan(), targets)).actors.find((a) => a.actorUuid === KYRA)!;
    expect(next.steps.map((s) => s.kind)).toEqual(["create-item"]);
    expect(next.tasks[make]).toMatchObject({ finished: true, job: { stage: "delivered" } });
  });

  it("runs in parts when checks are made as their days come", () => {
    const { w, earn, rest, make, targets } = weekOfDowntime();
    // Only the check the first day needs.
    const first = checksNeeded(runnerInput(w.plan(), targets), 0).filter((n) => n.neededOn === 0);
    w.run((s) => beginPlanChecks(s, { rosterKey: PARTY_A, checks: first }, w.ctx.next()));
    expect(Object.values(w.plan().checks).map((c) => c.taskId)).toEqual([earn]);
    expect(Object.values(w.plan().checks)[0]).not.toHaveProperty("neededOn");
    for (const check of Object.values(w.plan().checks)) w.run((s) => recordPlanCheck(s, { rosterKey: PARTY_A, checkId: check.id, result: rolled(2) }, w.ctx.next()));

    // Days 1–4 need nothing more; day 5 needs the Craft check.
    const stop = firstDayNeedingCheck(checksNeeded(runnerInput(w.plan(), targets), 0), Object.values(w.plan().checks));
    expect(stop).toBe(4);
    const part1 = runPlan(runnerInput(w.plan(), targets), { fromDay: 0, toDay: 4 }).actors;
    const kyra1 = part1.find((a) => a.actorUuid === KYRA)!;
    expect(kyra1).toMatchObject({ days: 4 });
    expect(kyra1.tasks[earn]).toMatchObject({ daysWorked: 2, finished: true });
    expect(kyra1.tasks[rest]).toMatchObject({ daysWorked: 2, finished: true });
    // Craft has no days in this part, so it is untouched.
    expect(kyra1.tasks[make]).toBeUndefined();
    expect(part1.find((a) => a.actorUuid === VALEROS)!.lines).toEqual(["Days 1–4: 4 free days."]);
    w.run((s) => completePlanRun(s, { rosterKey: PARTY_A, planId: w.plan().id, actors: part1, fromDay: 0, toDay: 4 }, w.ctx.next()));
    expect(w.plan()).toMatchObject({ status: "checks", ranDays: 4 });
    expect(w.get().rosterStates[PARTY_A]!.downtime[KYRA]).toEqual({ granted: 7, spent: 4 });
    expect(() => parseWorldState(JSON.parse(JSON.stringify(w.get())), STATE_SCHEMA_VERSION)).not.toThrow();
    // Once days have run, the plan cannot go back to planning, and a part cannot run twice.
    expect(() => reopenPlan(w.get(), { rosterKey: PARTY_A }, w.ctx.next())).toThrow(/already run/);
    expect(() => completePlanRun(w.get(), { rosterKey: PARTY_A, planId: w.plan().id, actors: part1, fromDay: 0, toDay: 4 }, w.ctx.next())).toThrow();

    // Day 5's check is added, rolled, and the rest runs.
    const due = checksNeeded(runnerInput(w.plan(), targets), 4);
    expect(due.map((n) => [n.taskId, n.neededOn])).toEqual([[make, 4]]);
    w.run((s) => addPlanChecks(s, { rosterKey: PARTY_A, checks: due }, w.ctx.next()));
    // Adding the same check again changes nothing.
    expect(addPlanChecks(w.get(), { rosterKey: PARTY_A, checks: due }, w.ctx.next()).changed).toBe(false);
    const craftCheck = Object.values(w.plan().checks).find((c) => c.taskId === make)!;
    w.run((s) => recordPlanCheck(s, { rosterKey: PARTY_A, checkId: craftCheck.id, result: rolled(2) }, w.ctx.next()));
    expect(firstDayNeedingCheck(checksNeeded(runnerInput(w.plan(), targets), 4), Object.values(w.plan().checks))).toBeNull();
    const part2 = runPlan(runnerInput(w.plan(), targets), { fromDay: 4 }).actors;
    const kyra2 = part2.find((a) => a.actorUuid === KYRA)!;
    expect(kyra2.tasks[make]).toMatchObject({ daysWorked: 3, job: { stage: "working" } });
    expect(kyra2.lines.join(" ")).toContain("continues on the next calendar");
    w.run((s) => completePlanRun(s, { rosterKey: PARTY_A, planId: w.plan().id, actors: part2, fromDay: 4, toDay: 7 }, w.ctx.next()));
    expect(w.plan()).toMatchObject({ status: "done", ranDays: 7 });
    expect(w.get().rosterStates[PARTY_A]!.downtime[KYRA]).toEqual({ granted: 7, spent: 7 });
    // Results from both parts are kept.
    expect(w.plan().results[KYRA]!.length).toBe(kyra1.lines.length + kyra2.lines.length);
  });

  it("pays Earn Income for each part and ends the job only after its last day", () => {
    const w = world();
    w.run((s) => createPlan(s, { rosterKey: PARTY_A, memberUuids: [KYRA, VALEROS], days: 4 }, w.ctx.next()));
    const earn = w.run((s) => addPlanTask(s, { rosterKey: PARTY_A, actorUuid: KYRA, activityId: "pf2e.earn-income", inputs: { taskLevel: 1 }, targetUuids: [], days: [0, 1, 2, 3], allowed: ALLOWED }, w.ctx.next())).taskId!;
    w.run((s) => addPlanTask(s, { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.subsist", inputs: {}, targetUuids: [], days: [2], allowed: ALLOWED }, w.ctx.next()));
    const needs = checksNeeded(runnerInput(w.plan()), 0);
    w.run((s) => beginPlanChecks(s, { rosterKey: PARTY_A, checks: needs.filter((n) => n.neededOn === 0) }, w.ctx.next()));
    for (const check of Object.values(w.plan().checks)) w.run((s) => recordPlanCheck(s, { rosterKey: PARTY_A, checkId: check.id, result: rolled(2) }, w.ctx.next()));
    expect(firstDayNeedingCheck(checksNeeded(runnerInput(w.plan()), 0), Object.values(w.plan().checks))).toBe(2);
    const part1 = runPlan(runnerInput(w.plan()), { fromDay: 0, toDay: 2 }).actors.find((a) => a.actorUuid === KYRA)!;
    const daily = (part1.tasks[earn]!.job as { dailyCopper: number }).dailyCopper;
    expect(part1.steps.find((s) => s.kind === "add-coins")!.params.copper).toBe(2 * daily);
    expect(part1.tasks[earn]).toMatchObject({ daysWorked: 2, finished: false });
    expect(part1.lines.join(" ")).not.toContain("continues");
  });

  it("runs a check every day for Subsist, and a critical failure at Earn Income earns nothing", () => {
    const w = world();
    w.run((s) => createPlan(s, { rosterKey: PARTY_A, memberUuids: [KYRA], days: 3 }, w.ctx.next()));
    const subsist = w.run((s) => addPlanTask(s, { rosterKey: PARTY_A, actorUuid: KYRA, activityId: "pf2e.subsist", inputs: {}, targetUuids: [], days: [0, 1], allowed: ALLOWED }, w.ctx.next())).taskId!;
    const earn = w.run((s) => addPlanTask(s, { rosterKey: PARTY_A, actorUuid: KYRA, activityId: "pf2e.earn-income", inputs: { taskLevel: 1 }, targetUuids: [], days: [2], allowed: ALLOWED }, w.ctx.next())).taskId!;
    const specs = checksNeeded(runnerInput(w.plan()));
    expect(specs.map((c) => [c.taskId, c.day])).toEqual([
      [subsist, 0],
      [subsist, 1],
      [earn, null],
    ]);
    w.run((s) => beginPlanChecks(s, { rosterKey: PARTY_A, checks: specs.map((c) => ({ ...c, dc: 15 })) }, w.ctx.next()));
    const ids = Object.values(w.plan().checks);
    w.run((s) => recordPlanCheck(s, { rosterKey: PARTY_A, checkId: ids[0]!.id, result: rolled(2) }, w.ctx.next()));
    w.run((s) => recordPlanCheck(s, { rosterKey: PARTY_A, checkId: ids[1]!.id, result: rolled(0) }, w.ctx.next()));
    w.run((s) => recordPlanCheck(s, { rosterKey: PARTY_A, checkId: ids[2]!.id, result: rolled(0) }, w.ctx.next()));
    const kyra = runPlan(runnerInput(w.plan())).actors[0]!;
    expect(kyra.steps.filter((s) => s.kind === "add-coins")).toEqual([]);
    expect(kyra.tasks[earn]).toMatchObject({ finished: true });
    expect(kyra.lines.find((l) => l.startsWith("subsist"))).toMatch(/Day 1: Success.*Day 2: Critical failure/);
  });

  it("refuses to record a run before every check has a result", () => {
    const w = world();
    w.run((s) => createPlan(s, { rosterKey: PARTY_A, memberUuids: [KYRA], days: 1 }, w.ctx.next()));
    const taskId = w.run((s) => addPlanTask(s, { rosterKey: PARTY_A, actorUuid: KYRA, activityId: "pf2e.earn-income", inputs: { taskLevel: 1 }, targetUuids: [], days: [0], allowed: ALLOWED }, w.ctx.next())).taskId!;
    w.run((s) => beginPlanChecks(s, { rosterKey: PARTY_A, checks: [{ actorUuid: KYRA, taskId, day: null, statistic: "crafting", dc: 15 }] }, w.ctx.next()));
    expect(() => completePlanRun(w.get(), { rosterKey: PARTY_A, planId: w.plan().id, actors: [] }, w.ctx.next())).toThrow(/no result/);
  });
});

describe("player calendar proposals", () => {
  function planned() {
    const w = world();
    w.run((s) => createPlan(s, { rosterKey: PARTY_A, memberUuids: [KYRA], days: 3 }, w.ctx.next()));
    return w;
  }
  const valid = (plan: DowntimePlan) => ({
    schema: 1,
    id: "PROPOSAL00000001",
    planId: plan.id,
    days: ["n1", "n1", null],
    tasks: { n1: { activityId: "pf2e.earn-income", values: { taskLevel: "2" } } },
    createdWorldTime: 5000,
  });

  it("parses a proposal strictly", () => {
    const w = planned();
    expect(parseCalendarProposal(valid(w.plan()), w.plan(), ALLOWED)).toMatchObject({ ok: true });
    expect(parseCalendarProposal({ ...valid(w.plan()), actorUuid: VALEROS }, w.plan(), ALLOWED)).toEqual({ ok: false, problem: "malformed" });
    expect(parseCalendarProposal({ ...valid(w.plan()), planId: "OLDPLAN000000001" }, w.plan(), ALLOWED)).toEqual({ ok: false, problem: "stale" });
    expect(parseCalendarProposal({ ...valid(w.plan()), days: ["n1"] }, w.plan(), ALLOWED)).toEqual({ ok: false, problem: "stale" });
    expect(parseCalendarProposal({ ...valid(w.plan()), tasks: { n1: { activityId: "pf2e.create-forgery", values: {} } } }, w.plan(), ALLOWED)).toEqual({ ok: false, problem: "activity" });
    expect(parseCalendarProposal({ ...valid(w.plan()), tasks: { n1: { activityId: "pf2e.earn-income", values: { taskLevel: { nested: 1 } } } } }, w.plan(), ALLOWED)).toEqual({ ok: false, problem: "malformed" });
  });

  it("replaces the character's planned days with the accepted proposal", () => {
    const w = planned();
    w.run((s) =>
      replacePlanRow(
        s,
        { rosterKey: PARTY_A, actorUuid: KYRA, newTasks: { n1: { activityId: "pf2e.earn-income", inputs: { taskLevel: 2 }, targetUuids: [], overrideReason: null } }, days: ["n1", "n1", null], allowed: ALLOWED, originUserId: "PLAYER0000000001" },
        w.ctx.next(),
      ),
    );
    const row = w.plan().rows[KYRA]!;
    const [id] = Object.keys(row.tasks);
    expect(row.days).toEqual([id, id, null]);
    expect(w.get().history.at(-1)).toMatchObject({ kind: "proposal-accepted", originUserId: "PLAYER0000000001", reasonCode: "calendar" });
  });
});
