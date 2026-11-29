import { describe, expect, it } from "vitest";
import { DomainError, STEP_KINDS, type ActivityDefinition, type Assignment, type Degree } from "../../src/domain/types.ts";
import type { CraftJob } from "../../src/rules/craft.ts";
import { ADVERSE_SUBSIST_EFFECT_UUID, TREAT_DISEASE_EFFECT_UUID } from "../../src/rules/downtime-misc.ts";
import {
  craft,
  createForgery,
  DOWNTIME_PLANNERS,
  earnIncome,
  learnASpell,
  longTermRest,
  retraining,
  subsist,
  treatDisease,
} from "../../src/rules/downtime-planners.ts";
import type { EarnIncomeJob } from "../../src/rules/earn-income.ts";
import { DEGREE_LABELS, PlannerRegistry, type ActorReading, type CheckResult, type ItemReading, type PlanInput, type PlannedOutcome } from "../../src/rules/planners.ts";
import { KYRA, makeRegistry, VALEROS } from "../fixtures/helpers.ts";

/*
 * Unit tests for the downtime planners (PF2e Remaster). Pure functions with hand-built readings:
 * mock-level tests only, nothing here runs inside Foundry.
 */

const registry = makeRegistry("pf2e");
const CRAFT_ITEM = "Compendium.pf2e.equipment-srd.Item.CRAFTITEM0000001";

function def(id: string): ActivityDefinition {
  const definition = registry.get(id);
  if (!definition) throw new Error(`No pf2e definition for ${id}`);
  return definition;
}

function assignment(overrides: Partial<Assignment> = {}): Assignment {
  return {
    id: "ASSIGN0000000001",
    actorUuid: KYRA,
    activityId: "pf2e.earn-income",
    mode: "downtime",
    lane: "downtime",
    inputs: {},
    targetUuids: [],
    plannedStart: null,
    start: 1000,
    due: null,
    status: "active",
    revision: 1,
    originUserId: null,
    sourceRule: { publication: "Pathfinder Player Core", remaster: true, compendiumUuid: null },
    visibility: "public",
    operationId: null,
    note: "",
    createdWorldTime: 1000,
    updatedWorldTime: 1000,
    durationSeconds: null,
    remainingSeconds: null,
    suspendedBy: null,
    overrideReason: null,
    daysWorked: 0,
    job: {},
    outcome: null,
    ...overrides,
  };
}

function actor(overrides: Partial<ActorReading> = {}): ActorReading {
  return {
    uuid: KYRA,
    name: "Kyra",
    type: "character",
    level: 3,
    hp: { value: 10, max: 40, temp: 0 },
    dying: 0,
    wounded: 0,
    focus: null,
    skills: {},
    feats: [],
    items: [],
    conModifier: 2,
    traits: ["human", "humanoid"],
    ...overrides,
  };
}

function item(overrides: Partial<ItemReading> = {}): ItemReading {
  return {
    uuid: "Actor.KYRA000000000001.Item.TOOLKIT000000001",
    name: "Healer's Toolkit",
    slug: "healers-toolkit",
    type: "equipment",
    level: 0,
    rarity: "common",
    hp: null,
    hardness: 0,
    equipped: false,
    held: false,
    identified: true,
    ...overrides,
  };
}

/** The item to craft, with the extra fields the Craft planner reads from a compendium item. */
function craftTarget(overrides: Partial<ItemReading> & { priceCopper?: number; pricePer?: number; traits?: string[] } = {}): ItemReading {
  const value: ItemReading & { priceCopper?: number; pricePer?: number; traits?: string[] } = {
    ...item({ uuid: CRAFT_ITEM, name: "Lantern", slug: "lantern", level: 2, hp: { value: 5, max: 5, brokenThreshold: 2 } }),
    priceCopper: 1000,
    traits: [],
    ...overrides,
  };
  return value;
}

function check(statistic: string, degree: Degree | null): CheckResult {
  return { statistic, dc: 20, total: 20, natural: 10, degree, secret: false };
}

function input(activityId: string, overrides: Partial<PlanInput> = {}): PlanInput {
  return {
    definition: def(activityId),
    assignment: assignment({ activityId }),
    worldTime: 90_000,
    actor: actor(),
    targets: [],
    method: "rolled",
    degree: 2,
    check: null,
    secret: false,
    dice: {},
    ...overrides,
  };
}

function expectInvariants(plan: PlannedOutcome): void {
  const ids = new Set<string>();
  for (const step of plan.steps) {
    expect(STEP_KINDS).toContain(step.kind);
    expect(step.id).toMatch(/^[a-z0-9-]{1,40}$/);
    expect(ids.has(step.id)).toBe(false);
    ids.add(step.id);
    expect(JSON.parse(JSON.stringify(step.params))).toEqual(step.params);
  }
  if (plan.outcome.secret) {
    expect(plan.outcome.degree).toBeNull();
    for (const label of Object.values(DEGREE_LABELS)) expect(plan.outcome.summary).not.toContain(label);
  }
  if (plan.outcome.resolution === "no-check") expect(plan.outcome.degree).toBeNull();
  if (plan.job !== undefined) expect(JSON.parse(JSON.stringify(plan.job))).toEqual(plan.job);
  // Coins move by one step at most per plan.
  expect(plan.steps.filter((s) => s.kind === "add-coins" || s.kind === "remove-coins").length).toBeLessThanOrEqual(1);
}

/* ---------------------------------------- Registration ---------------------------------------- */

describe("DOWNTIME_PLANNERS", () => {
  it("registers without conflicts and only for PF2e activities the registry defines", () => {
    const planners = new PlannerRegistry();
    for (const planner of DOWNTIME_PLANNERS) planners.register(planner);
    const ids = DOWNTIME_PLANNERS.flatMap((p) => p.activityIds);
    expect(ids.sort()).toEqual([
      "pf2e.craft",
      "pf2e.create-forgery",
      "pf2e.earn-income",
      "pf2e.learn-a-spell",
      "pf2e.long-term-rest",
      "pf2e.retraining",
      "pf2e.subsist",
      "pf2e.treat-disease",
    ]);
    for (const id of ids) expect(registry.has(id)).toBe(true);
    expect(planners.has("sf2e.earn-income")).toBe(false);
  });
});

/* ---------------------------------------- Earn Income ---------------------------------------- */

describe("Earn Income", () => {
  const worker = actor({ skills: { crafting: { rank: 2, label: "Crafting" } } });
  const earnInput = (overrides: Partial<PlanInput> & { taskLevel?: unknown; job?: Record<string, unknown> } = {}) => {
    const { taskLevel = 5, job = {}, ...rest } = overrides;
    return input("pf2e.earn-income", {
      assignment: assignment({ activityId: "pf2e.earn-income", inputs: { taskLevel }, job }),
      actor: worker,
      check: check("crafting", overrides.degree === undefined ? 2 : overrides.degree),
      ...rest,
    });
  };
  const job = (overrides: Partial<EarnIncomeJob> = {}): Record<string, unknown> => ({
    kind: "earn-income",
    taskLevel: 5,
    rank: 2,
    degree: 2,
    rowLevel: 5,
    dailyCopper: 100,
    accruedCopper: 0,
    paidCopper: 0,
    ended: false,
    table: "pf2e",
    retryAfter: 0,
    daysSinceCheck: 0,
    ...overrides,
  });

  it("parses a task level from 0 to 20", () => {
    expect(earnIncome.parseInputs!({ taskLevel: 5 }, { actor: null })).toEqual({ inputs: { taskLevel: 5, retryAfter: 0 }, targetUuids: [], durationSeconds: null, problems: [] });
    expect(earnIncome.parseInputs!({ taskLevel: "7" }, { actor: null }).inputs.taskLevel).toBe(7);
    expect(earnIncome.parseInputs!({ taskLevel: 0 }, { actor: null }).problems).toEqual([]);
    expect(earnIncome.parseInputs!({ taskLevel: 20 }, { actor: null }).problems).toEqual([]);
    for (const taskLevel of [21, -1, 2.5, "", "five", null]) {
      expect(earnIncome.parseInputs!({ taskLevel }, { actor: null }).problems).toHaveLength(1);
    }
  });

  it("suggests the task level's DC and the character's trained skills, public", () => {
    expect(earnIncome.suggest!(earnInput())).toEqual({ statistics: ["crafting"], dc: 20, dcNote: "Task level 5", secret: false, secretAllowed: false });
    // Crafting, Performance and Lores first, best rank first; untrained skills are not offered.
    const skilled = actor({ skills: { athletics: { rank: 3, label: "Athletics" }, "sailing-lore": { rank: 1, label: "Sailing Lore" }, stealth: { rank: 0, label: "Stealth" } } });
    expect(earnIncome.suggest!(earnInput({ actor: skilled })).statistics).toEqual(["sailing-lore", "athletics"]);
    expect(earnIncome.suggest!(earnInput({ taskLevel: 20 })).dc).toBe(40);
  });

  it.each([
    [3, "Critical success: 2 gp per day of work.", 200, 6],
    [2, "Success: 1 gp per day of work.", 100, 5],
    [1, "Failure: 2 sp per day of work.", 20, 5],
  ] as const)("starts a job at a fixed daily rate on degree %i", (degree, summary, dailyCopper, rowLevel) => {
    const plan = earnIncome.plan(earnInput({ degree }));
    expectInvariants(plan);
    expect(plan.outcome).toEqual({ resolution: "rolled", degree, secret: false, summary });
    expect(plan.steps).toEqual([]);
    expect(plan.keepOpen).toBe(true);
    expect(plan.job).toEqual(job({ degree, dailyCopper, rowLevel, statistic: "crafting" }));
  });

  it("ends the job at once on a critical failure, paying nothing", () => {
    const plan = earnIncome.plan(earnInput({ degree: 0 }));
    expectInvariants(plan);
    expect(plan.outcome.summary).toBe("Critical failure: no income; the job is lost.");
    expect(plan.keepOpen).toBe(false);
    expect(plan.steps).toEqual([]);
    expect(plan.job).toMatchObject({ dailyCopper: 0, ended: true });
  });

  it("reads the rank of the skill actually rolled", () => {
    const plan = earnIncome.plan(earnInput({ degree: 2, actor: actor({ skills: { crafting: { rank: 1, label: "Crafting" }, society: { rank: 4, label: "Society" } } }), check: check("society", 2) }));
    expect(plan.job).toMatchObject({ rank: 4, dailyCopper: 100 });
    expect(earnIncome.plan(earnInput({ degree: 2, taskLevel: 16, check: check("society", 2), actor: actor({ skills: { society: { rank: 4, label: "Society" } } }) })).job).toMatchObject({ dailyCopper: 4000 });
  });

  it("refuses an untrained skill and keeps the job open", () => {
    const plan = earnIncome.plan(earnInput({ check: check("athletics", 2) }));
    expect(plan.job).toBeUndefined();
    expect(plan.keepOpen).toBe(true);
    expect(plan.gmDecisions).toEqual(["Earn Income needs a skill the character is trained in."]);
    expect(earnIncome.plan(earnInput({ check: null })).job).toBeUndefined();
  });

  it("waits for a check when there is no degree", () => {
    const plan = earnIncome.plan(earnInput({ degree: null, method: "manual" }));
    expect(plan.job).toBeUndefined();
    expect(plan.keepOpen).toBe(true);
    expect(plan.gmDecisions).toHaveLength(1);
  });

  it("flags Experienced Professional on a failure without changing the rate", () => {
    const plan = earnIncome.plan(earnInput({ degree: 1, actor: actor({ skills: { crafting: { rank: 2, label: "Crafting" } }, feats: ["experienced-professional"] }) }));
    expect(plan.job).toMatchObject({ dailyCopper: 20 });
    // The rate's own notes: the employer may shorten the job, and Experienced Professional.
    expect(plan.gmDecisions).toHaveLength(2);
    expect(plan.gmDecisions.join(" ")).toMatch(/shortens the job/);
    expect(plan.gmDecisions.join(" ")).toMatch(/Experienced Professional/);
    expect(earnIncome.plan(earnInput({ degree: 2, actor: actor({ skills: { crafting: { rank: 2, label: "Crafting" } }, feats: ["experienced-professional"] }) })).gmDecisions).toEqual([]);
  });

  it("passes the rate's GM decisions on to the GM", () => {
    expect(earnIncome.plan(earnInput({ degree: 1 })).gmDecisions.join(" ")).toMatch(/shortens the job/);
    expect(earnIncome.plan(earnInput({ degree: 0 })).gmDecisions.join(" ")).toMatch(/reputation/);
  });

  it("refuses a secret check: the job's public rate would reveal the degree", () => {
    expect(() => earnIncome.plan(earnInput({ degree: 3, secret: true }))).toThrow(expect.objectContaining({ code: "secret-leak" }));
  });

  it("accrues days at the stored rate, without a new check", () => {
    const accrued = earnIncome.accrue!(assignment({ job: job({ accruedCopper: 50 }) }), 3);
    expect(accrued).toEqual(job({ accruedCopper: 350, daysSinceCheck: 3 }));
    expect(earnIncome.accrue!(assignment({ job: job({ ended: true }) }), 3)).toBeUndefined();
    expect(earnIncome.accrue!(assignment({ job: {} }), 3)).toBeUndefined();
  });

  it("offers a payout only while something is owed", () => {
    expect(earnIncome.actions!(earnInput({ job: job({ accruedCopper: 300, paidCopper: 100 }) }))).toEqual([{ id: "payout", labelKey: "PF2EAM.Action.payout", needsCheck: false }]);
    expect(earnIncome.actions!(earnInput({ job: job({ accruedCopper: 300, paidCopper: 300 }) }))).toEqual([]);
    expect(earnIncome.actions!(earnInput())).toEqual([]);
  });

  it("pays the unpaid balance once and records it", () => {
    const first = earnIncome.planAction!(earnInput({ job: job({ accruedCopper: 300, paidCopper: 100 }) }), "payout");
    expectInvariants(first);
    expect(first.steps).toEqual([
      {
        id: "earn-income-payout",
        kind: "add-coins",
        targetUuid: KYRA,
        label: "Add 2 gp of Earn Income pay to the character (Earn Income).",
        params: { copper: 200, reason: "earn-income" },
      },
    ]);
    expect(first.outcome.summary).toBe("Pay 2 gp of income earned so far.");
    expect(first.keepOpen).toBe(true);
    expect(first.job).toMatchObject({ accruedCopper: 300, paidCopper: 300 });
    // Paying again from the recorded job pays nothing.
    const second = earnIncome.planAction!(earnInput({ job: first.job! }), "payout");
    expect(second.steps).toEqual([]);
    expect(earnIncome.actions!(earnInput({ job: first.job! }))).toEqual([]);
  });

  it("does nothing for an unknown action or without a job", () => {
    expect(earnIncome.planAction!(earnInput({ job: job({ accruedCopper: 300 }) }), "deliver")).toMatchObject({ steps: [], keepOpen: true });
    expect(earnIncome.planAction!(earnInput(), "payout")).toMatchObject({ steps: [], keepOpen: true });
  });

  it("finishes a running job, paying only what is still owed", () => {
    const plan = earnIncome.plan(earnInput({ job: job({ accruedCopper: 500, paidCopper: 200 }), assignment: assignment({ activityId: "pf2e.earn-income", inputs: { taskLevel: 5 }, job: job({ accruedCopper: 500, paidCopper: 200 }), daysWorked: 5 }) }));
    expectInvariants(plan);
    expect(plan.outcome).toEqual({ resolution: "no-check", degree: null, secret: false, summary: "Job finished: 5 gp earned in total (5 days worked at 1 gp a day); 3 gp paid now." });
    expect(plan.gmDecisions).toEqual([]);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]).toMatchObject({ kind: "add-coins", params: { copper: 300 } });
    expect(plan.job).toMatchObject({ ended: true, paidCopper: 500 });
    expect(plan.keepOpen).toBe(false);
  });

  it("asks for a check only until the job has started", () => {
    expect(earnIncome.resolveNeedsCheck!(assignment({ activityId: "pf2e.earn-income", job: {} }))).toBe(true);
    expect(earnIncome.resolveNeedsCheck!(assignment({ activityId: "pf2e.earn-income", job: job() }))).toBe(false);
  });

  it("explains a finished job that earned nothing", () => {
    const plan = earnIncome.plan(earnInput({ job: job() }));
    expect(plan.outcome.summary).toBe("Job finished: 0 cp earned in total (0 days worked at 1 gp a day); nothing left to pay.");
    expect(plan.gmDecisions).toEqual(["No downtime days were worked on this job, so it earned nothing. Use Grant days and Work days before finishing it."]);
  });

  it("counts downtime days worked before the check at the new rate", () => {
    const plan = earnIncome.plan(earnInput({ degree: 3, assignment: assignment({ activityId: "pf2e.earn-income", inputs: { taskLevel: 5 }, job: {}, daysWorked: 4 }) }));
    const started = plan.job as unknown as EarnIncomeJob;
    expect(started.accruedCopper).toBe(started.dailyCopper * 4);
    expect(plan.outcome.summary).toContain("4 days already worked");
    // A critical failure loses the job: earlier days earn nothing.
    const lost = earnIncome.plan(earnInput({ degree: 0, assignment: assignment({ activityId: "pf2e.earn-income", inputs: { taskLevel: 5 }, job: {}, daysWorked: 4 }) }));
    expect((lost.job as unknown as EarnIncomeJob).accruedCopper).toBe(0);
  });

  it("finishes a fully paid job without paying again", () => {
    const plan = earnIncome.plan(earnInput({ job: job({ accruedCopper: 500, paidCopper: 500 }) }));
    expect(plan.steps).toEqual([]);
    expect(plan.job).toMatchObject({ ended: true, paidCopper: 500 });
  });
});

/* ---------------------------------------- Craft ---------------------------------------- */

describe("Craft", () => {
  const crafter = (rank: number, overrides: Partial<ActorReading> = {}) => actor({ skills: rank > 0 ? { crafting: { rank, label: "Crafting" } } : {}, ...overrides });
  const craftInput = (overrides: Partial<PlanInput> & { inputs?: Record<string, unknown>; job?: Record<string, unknown>; daysWorked?: number } = {}) => {
    const { inputs = { quantity: 2, hasFormula: false, accessApproved: false }, job = {}, daysWorked = 0, ...rest } = overrides;
    return input("pf2e.craft", {
      assignment: assignment({ activityId: "pf2e.craft", targetUuids: [CRAFT_ITEM], inputs, job, daysWorked }),
      actor: crafter(1),
      targets: [craftTarget()],
      ...rest,
    });
  };
  const started = (): Record<string, unknown> => craft.planAction!(craftInput(), "start").job!;
  const checkedJob = (degree: Degree = 2): Record<string, unknown> => craft.planAction!(craftInput({ job: started(), degree }), "check").job!;

  it("parses the item, also from an @UUID link, and the quantity", () => {
    expect(craft.parseInputs!({ item: `@UUID[${CRAFT_ITEM}]{Lantern}`, quantity: "3", hasFormula: true }, { actor: null })).toEqual({
      inputs: { quantity: 3, hasFormula: true, accessApproved: false },
      targetUuids: [CRAFT_ITEM],
      durationSeconds: null,
      problems: [],
    });
    expect(craft.parseInputs!({ item: CRAFT_ITEM, quantity: 1 }, { actor: null }).problems).toEqual([]);
    expect(craft.parseInputs!({ item: "", quantity: 1 }, { actor: null }).problems).toHaveLength(1);
    expect(craft.parseInputs!({ item: CRAFT_ITEM, quantity: 0 }, { actor: null }).problems).toEqual(["Quantity must be a whole number from 1 to 999."]);
    expect(craft.parseInputs!({ item: CRAFT_ITEM, quantity: 1000 }, { actor: null }).problems).toHaveLength(1);
  });

  it("checks the requirements it can see", () => {
    const ok = craft.eligibility!(craftInput());
    expect(ok.problems).toEqual([]);
    expect(ok.gmDecisions).toHaveLength(1);
    expect(craft.eligibility!(craftInput({ targets: [craftTarget({ level: 5 })] })).problems).toEqual(["The item is level 5, higher than the crafter's level 3."]);
    expect(craft.eligibility!(craftInput({ actor: crafter(0) })).problems).toEqual(["The crafter must be trained in Crafting."]);
    expect(craft.eligibility!(craftInput({ targets: [craftTarget({ traits: ["magical"] })] })).problems).toEqual(["Magic items need the Magical Crafting feat."]);
    expect(craft.eligibility!(craftInput({ actor: crafter(1, { feats: ["magical-crafting"] }), targets: [craftTarget({ traits: ["magical"] })] })).problems).toEqual([]);
    expect(craft.eligibility!(craftInput({ targets: [craftTarget({ traits: ["alchemical"] })] })).problems).toEqual(["Alchemical items need the Alchemical Crafting feat."]);
  });

  it("needs the GM's access for uncommon items", () => {
    expect(craft.eligibility!(craftInput({ targets: [craftTarget({ rarity: "uncommon" })] })).problems).toHaveLength(1);
    const granted = craft.eligibility!(craftInput({ targets: [craftTarget({ rarity: "uncommon" })], inputs: { quantity: 1, accessApproved: true } }));
    expect(granted.problems).toEqual([]);
    expect(granted.gmDecisions).toHaveLength(2);
  });

  it("reports an unreadable item", () => {
    expect(craft.eligibility!(craftInput({ targets: [null] })).problems).toEqual(["The item to craft could not be read."]);
    expect(craft.eligibility!(craftInput({ targets: [actor()] })).problems).toEqual(["The item to craft could not be read."]);
  });

  it("suggests the item's level-based DC with rarity", () => {
    expect(craft.suggest!(craftInput())).toMatchObject({ statistics: ["crafting"], dc: 16, secret: false });
    expect(craft.suggest!(craftInput({ targets: [craftTarget({ level: 4, rarity: "rare" })] })).dc).toBe(24);
    expect(craft.suggest!(craftInput({ targets: [null] })).dc).toBeNull();
  });

  it("starts by charging at least half the Price in materials, once", () => {
    const plan = craft.planAction!(craftInput(), "start");
    expectInvariants(plan);
    expect(plan.steps).toEqual([
      { id: "craft-materials", kind: "remove-coins", targetUuid: KYRA, label: "Remove 10 gp from the crafter for raw materials.", params: { copper: 1000, reason: "craft-materials" } },
    ]);
    expect(plan.outcome.summary).toBe("Started: 10 gp of materials, 2 days of setup.");
    expect(plan.keepOpen).toBe(true);
    expect(plan.job).toMatchObject({ kind: "craft", stage: "setup", itemUuid: CRAFT_ITEM, quantity: 2, totalPriceCopper: 2000, materialsCopper: 1000, materialsPaidCopper: 1000, remainingCopper: 1000, setupDays: 2 });
    const again = craft.planAction!(craftInput({ job: plan.job! }), "start");
    expect(again.steps).toEqual([]);
    expect(again.outcome.summary).toBe("Already started.");
  });

  it("needs only 1 day of setup with the formula, and rounds odd materials up", () => {
    const plan = craft.planAction!(craftInput({ inputs: { quantity: 1, hasFormula: true }, targets: [craftTarget({ priceCopper: 15 })] }), "start");
    expect(plan.outcome.summary).toBe("Started: 8 cp of materials, 1 day of setup.");
    expect(plan.job).toMatchObject({ setupDays: 1, materialsCopper: 8, totalPriceCopper: 15 });
  });

  it("refuses to start without a readable Price", () => {
    const plan = craft.planAction!(craftInput({ targets: [craftTarget({ priceCopper: undefined })] }), "start");
    expect(plan.steps).toEqual([]);
    expect(plan.job).toBeUndefined();
    expect(plan.gmDecisions).toHaveLength(1);
  });

  it("offers each stage's action only when it is due", () => {
    expect(craft.actions!(craftInput())).toEqual([{ id: "start", labelKey: "PF2EAM.Action.craftStart", needsCheck: false }]);
    expect(craft.actions!(craftInput({ job: started(), daysWorked: 1 }))).toEqual([]);
    expect(craft.actions!(craftInput({ job: started(), daysWorked: 2 }))).toEqual([{ id: "check", labelKey: "PF2EAM.Action.craftCheck", needsCheck: true }]);
    expect(craft.actions!(craftInput({ job: { ...started(), materialsPaidCopper: 0 }, daysWorked: 2 }))).toEqual([]);
    expect(craft.actions!(craftInput({ job: checkedJob() }))).toEqual([{ id: "pay-remainder", labelKey: "PF2EAM.Action.craftPay", needsCheck: false }]);
    expect(craft.actions!(craftInput({ job: checkedJob(1) }))).toEqual([]);
  });

  it("records a successful check and the daily reduction for extra days", () => {
    const plan = craft.planAction!(craftInput({ job: started(), degree: 2 }), "check");
    expectInvariants(plan);
    expect(plan.steps).toEqual([]);
    expect(plan.keepOpen).toBe(true);
    expect(plan.outcome.summary).toBe("Success: 10 gp still to cover, reduced by 5 sp per extra day.");
    expect(plan.job).toMatchObject({ stage: "checked", degree: 2, dailyReductionCopper: 50, remainingCopper: 1000 });
  });

  it("reads one row higher on a critical success", () => {
    expect(craft.planAction!(craftInput({ job: started(), degree: 3 }), "check").job).toMatchObject({ degree: 3, dailyReductionCopper: 70 });
  });

  it("ends the project on a failure, with the materials salvaged by hand", () => {
    const plan = craft.planAction!(craftInput({ job: started(), degree: 1 }), "check");
    expectInvariants(plan);
    expect(plan.keepOpen).toBe(false);
    expect(plan.steps).toEqual([expect.objectContaining({ id: "craft-salvage", kind: "manual", params: { salvageCopper: 1000, lostCopper: 0 } })]);
    expect(plan.job).toMatchObject({ stage: "failed", degree: 1 });
  });

  it("ruins 10% of the materials on a critical failure, without removing coins", () => {
    const plan = craft.planAction!(craftInput({ job: started(), degree: 0 }), "check");
    expectInvariants(plan);
    expect(plan.keepOpen).toBe(false);
    expect(plan.steps).toEqual([expect.objectContaining({ id: "craft-salvage", kind: "manual", params: { salvageCopper: 900, lostCopper: 100 } })]);
    expect(plan.steps.some((s) => s.kind === "remove-coins")).toBe(false);
  });

  it("needs a trained crafter and a degree for the check", () => {
    for (const overrides of [{ actor: crafter(0) }, { degree: null }]) {
      const plan = craft.planAction!(craftInput({ job: started(), ...overrides }), "check");
      expect(plan.job).toBeUndefined();
      expect(plan.keepOpen).toBe(true);
      expect(plan.gmDecisions).toHaveLength(1);
    }
  });

  it("asks for the project to be started before any other step", () => {
    for (const action of ["check", "pay-remainder", "deliver"]) {
      expect(craft.planAction!(craftInput(), action)).toMatchObject({ steps: [], keepOpen: true, outcome: { summary: "Start the project first." } });
    }
  });

  it("lowers the remaining cost with extra days after a success, never re-rolling", () => {
    const working = craft.accrue!(assignment({ job: checkedJob() }), 4);
    expect(working).toMatchObject({ stage: "working", remainingCopper: 800, extraDaysWorked: 4, degree: 2 });
    const done = craft.accrue!(assignment({ job: checkedJob() }), 30);
    expect(done).toMatchObject({ stage: "ready-to-deliver", remainingCopper: 0, extraDaysWorked: 20 });
  });

  it("does not accrue extra days before the check or after a failure", () => {
    expect(craft.accrue!(assignment({ job: started() }), 3)).toBeUndefined();
    expect(craft.accrue!(assignment({ job: checkedJob(1) }), 3)).toBeUndefined();
    expect(craft.accrue!(assignment({ job: {} }), 3)).toBeUndefined();
  });

  it("pays the remaining cost and hands over the item in the same change, payment first", () => {
    const paid = craft.planAction!(craftInput({ job: checkedJob(), worldTime: 123_456 }), "pay-remainder");
    expectInvariants(paid);
    expect(paid.steps).toEqual([
      { id: "craft-remainder", kind: "remove-coins", targetUuid: KYRA, label: "Remove 10 gp from the crafter to finish the item now.", params: { copper: 1000, reason: "craft-remainder" } },
      { id: "craft-deliver", kind: "create-item", targetUuid: KYRA, label: "Give the crafter the finished item (quantity 2).", params: { itemUuid: CRAFT_ITEM, quantity: 2, crafted: true } },
    ]);
    expect(paid.keepOpen).toBe(false);
    expect(paid.job).toMatchObject({ stage: "delivered", remainderPaidCopper: 1000, deliveredAt: 123_456 });
    expect(craft.actions!(craftInput({ job: paid.job! }))).toEqual([]);
  });

  it("hands over the item at once when the check leaves nothing to pay", () => {
    const base = started() as { materialsCopper: number };
    const cheap = { ...base, totalPriceCopper: base.materialsCopper, remainingCopper: 0 };
    const checked = craft.planAction!(craftInput({ job: cheap, degree: 2, worldTime: 50 }), "check");
    expect(checked.steps.map((s) => s.kind)).toEqual(["create-item"]);
    expect(checked.keepOpen).toBe(false);
    expect(checked.job).toMatchObject({ stage: "delivered", deliveredAt: 50 });
  });

  it("settles extra days that cover the cost by handing over the item", () => {
    const done = craft.accrue!(assignment({ job: checkedJob() }), 30)!;
    const settled = craft.settle!(craftInput({ job: done, worldTime: 77 }));
    expect(settled).toMatchObject({ closes: true, job: { stage: "delivered", deliveredAt: 77 } });
    expect(settled!.steps.map((s) => s.kind)).toEqual(["create-item"]);
    expect(craft.settle!(craftInput({ job: checkedJob() }))).toBeNull();
  });

  it("refuses (throws) rather than delivering twice or paying out of stage", () => {
    const delivered = craft.planAction!(craftInput({ job: checkedJob() }), "pay-remainder").job!;
    expect(() => craft.planAction!(craftInput({ job: delivered }), "deliver")).toThrow(DomainError);
    expect(() => craft.planAction!(craftInput({ job: started() }), "pay-remainder")).toThrow(DomainError);
    expect(() => craft.planAction!(craftInput({ job: checkedJob() }), "check")).toThrow(DomainError);
  });

  it("is worked through its steps, not a single resolution", () => {
    const plan = craft.plan(craftInput());
    expect(plan).toMatchObject({ steps: [], keepOpen: true });
    expect(plan.gmDecisions).toHaveLength(1);
  });

  it("never stores the DC in the public job", () => {
    const job = checkedJob() as unknown as CraftJob & { dc?: unknown };
    expect(job.dc).toBeUndefined();
  });
});

/* ---------------------------------------- Smaller activities ---------------------------------------- */

describe("Subsist", () => {
  it("suggests Survival or Society with a GM-set DC", () => {
    expect(subsist.suggest!(input("pf2e.subsist"))).toMatchObject({ statistics: ["survival", "society"], dc: null, secret: false });
  });

  it("applies the adverse effect only on a critical failure, after GM confirmation", () => {
    const plan = subsist.plan(input("pf2e.subsist", { degree: 0 }));
    expectInvariants(plan);
    expect(plan.steps).toEqual([expect.objectContaining({ kind: "apply-effect", targetUuid: KYRA, params: { effectUuid: ADVERSE_SUBSIST_EFFECT_UUID, requiresConfirmation: true } })]);
    for (const degree of [1, 2, 3] as const) expect(subsist.plan(input("pf2e.subsist", { degree })).steps).toEqual([]);
  });

  it("leaves fatigue on a failure to the GM", () => {
    expect(subsist.plan(input("pf2e.subsist", { degree: 1 })).gmDecisions[0]).toMatch(/fatigued/);
  });

  it("changes nothing without a degree", () => {
    expect(subsist.plan(input("pf2e.subsist", { degree: null, method: "manual" }))).toMatchObject({ steps: [], outcome: { summary: "Decided by the GM." } });
  });
});

describe("Treat Disease", () => {
  const toolkit = item({ held: true });
  const healer = (rank: number, items = [toolkit]) => actor({ skills: { medicine: { rank, label: "Medicine" } }, items });
  const diseaseInput = (overrides: Partial<PlanInput> = {}) =>
    input("pf2e.treat-disease", { assignment: assignment({ activityId: "pf2e.treat-disease", targetUuids: [VALEROS] }), actor: healer(1), ...overrides });

  it("parses the patient", () => {
    expect(treatDisease.parseInputs!({ patient: VALEROS }, { actor: null })).toMatchObject({ targetUuids: [VALEROS], problems: [] });
    expect(treatDisease.parseInputs!({}, { actor: null })).toMatchObject({ targetUuids: [], problems: ["Choose a patient."] });
  });

  it("needs trained Medicine and a healer's toolkit worn or held", () => {
    expect(treatDisease.eligibility!(diseaseInput()).problems).toEqual([]);
    expect(treatDisease.eligibility!(diseaseInput({ actor: healer(0) })).problems).toEqual(["The healer must be trained in Medicine."]);
    expect(treatDisease.eligibility!(diseaseInput({ actor: healer(1, [item()]) })).problems).toEqual(["The healer must wear or hold a healer's toolkit."]);
    expect(treatDisease.eligibility!(diseaseInput({ actor: healer(1, [item({ slug: "healers-toolkit-expanded", equipped: true })]) })).problems).toEqual([]);
  });

  it.each([
    [3, 4],
    [2, 2],
    [0, -2],
  ] as const)("applies the Treat Disease effect on degree %i (modifier %i), after GM confirmation", (degree, modifier) => {
    const plan = treatDisease.plan(diseaseInput({ degree }));
    expectInvariants(plan);
    expect(plan.steps).toEqual([expect.objectContaining({ kind: "apply-effect", targetUuid: VALEROS, params: { effectUuid: TREAT_DISEASE_EFFECT_UUID, modifier, requiresConfirmation: true } })]);
  });

  it("changes nothing on a failure, without a degree or without a patient", () => {
    expect(treatDisease.plan(diseaseInput({ degree: 1 })).steps).toEqual([]);
    expect(treatDisease.plan(diseaseInput({ degree: null })).steps).toEqual([]);
    expect(treatDisease.plan(diseaseInput({ assignment: assignment({ activityId: "pf2e.treat-disease" }) })).steps).toEqual([]);
  });
});

describe("Create Forgery", () => {
  it("suggests a secret Society check at DC 20", () => {
    expect(createForgery.suggest!(input("pf2e.create-forgery"))).toMatchObject({ statistics: ["society"], dc: 20, secret: true });
  });

  it.each([0, 1, 2, 3] as const)("is always secret: degree %i stays in the GM-only note", (degree) => {
    const plan = createForgery.plan(input("pf2e.create-forgery", { degree, secret: false }));
    expectInvariants(plan);
    expect(plan.outcome).toEqual({ resolution: "rolled", degree: null, secret: true, summary: "The forgery is finished." });
    expect(plan.steps).toEqual([]);
    expect(plan.secretNote).toMatch(degree >= 2 ? /^Success/ : /^Failure/);
    expect(plan.gmDecisions).toHaveLength(2);
    expect(plan.job).toBeUndefined();
  });

  it("gives the GM nothing to apply without a degree", () => {
    const plan = createForgery.plan(input("pf2e.create-forgery", { degree: null, method: "manual" }));
    expect(plan.secretNote).toBe("Decided by the GM.");
    expect(plan.outcome.degree).toBeNull();
  });
});

describe("Learn a Spell", () => {
  it("takes 1 hour per spell rank", () => {
    expect(learnASpell.parseInputs!({ spellRank: "3" }, { actor: null })).toEqual({ inputs: { spellRank: 3 }, targetUuids: [], durationSeconds: 10_800, problems: [] });
    expect(learnASpell.parseInputs!({ spellRank: 10 }, { actor: null }).durationSeconds).toBe(36_000);
    expect(learnASpell.parseInputs!({ spellRank: 11 }, { actor: null })).toMatchObject({ inputs: { spellRank: 1 }, durationSeconds: 3600 });
    expect(learnASpell.parseInputs!({}, { actor: null }).durationSeconds).toBe(3600);
  });

  it("offers spell ranks 1 to 10", () => {
    const field = learnASpell.fields![0]!;
    expect(field.kind === "select" ? field.options.map((o) => o.value) : []).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
  });

  it("suggests the table DC for the rank", () => {
    const at = (spellRank: unknown) => learnASpell.suggest!(input("pf2e.learn-a-spell", { assignment: assignment({ activityId: "pf2e.learn-a-spell", inputs: { spellRank } }) })).dc;
    expect(at(1)).toBe(15);
    expect(at(4)).toBe(23);
    expect(at(10)).toBe(41);
  });

  const learn = (degree: Degree | null) =>
    learnASpell.plan(input("pf2e.learn-a-spell", { degree, assignment: assignment({ activityId: "pf2e.learn-a-spell", inputs: { spellRank: 3 } }) }));

  it("charges the full price and adds the spell by hand on a success", () => {
    const plan = learn(2);
    expectInvariants(plan);
    expect(plan.steps.map((s) => [s.kind, s.params.copper])).toEqual([
      ["remove-coins", 1600],
      ["manual", undefined],
    ]);
  });

  it("charges half on a critical success", () => {
    const plan = learn(3);
    expect(plan.steps.map((s) => [s.kind, s.params.copper])).toEqual([
      ["remove-coins", 800],
      ["manual", undefined],
    ]);
  });

  it("charges nothing on a failure and half on a critical failure, and learns nothing", () => {
    expect(learn(1).steps).toEqual([]);
    expect(learn(1).gmDecisions).toHaveLength(1);
    expect(learn(0).steps.map((s) => [s.kind, s.params.copper])).toEqual([["remove-coins", 800]]);
  });

  it("changes nothing without a degree", () => {
    expect(learn(null).steps).toEqual([]);
  });
});

describe("Long-Term Rest", () => {
  it("restores twice the level times the Constitution modifier (at least 1)", () => {
    const plan = longTermRest.plan(input("pf2e.long-term-rest", { method: "no-check", degree: null, actor: actor({ level: 5, conModifier: 2 }) }));
    expectInvariants(plan);
    expect(plan.steps).toEqual([{ id: "rest", kind: "set-actor-hp", targetUuid: KYRA, label: "Restore 20 Hit Points", params: { amount: 20 } }]);
    expect(plan.outcome).toMatchObject({ degree: null, summary: "Rested: up to 20 Hit Points." });
    expect(longTermRest.plan(input("pf2e.long-term-rest", { method: "no-check", degree: null, actor: actor({ level: 4, conModifier: -1 }) })).steps[0]!.params.amount).toBe(8);
  });

  it("leaves the rest to the GM when Hit Points or Constitution cannot be read", () => {
    for (const reading of [actor({ hp: null }), actor({ conModifier: null }), null]) {
      const plan = longTermRest.plan(input("pf2e.long-term-rest", { method: "no-check", degree: null, actor: reading }));
      expect(plan.steps).toEqual([]);
      expect(plan.gmDecisions).toHaveLength(1);
    }
  });
});

describe("Retraining", () => {
  it("parses the kind of retraining, defaulting to a feat", () => {
    expect(retraining.parseInputs!({ kind: "skill-increase" }, { actor: null }).inputs.kind).toBe("skill-increase");
    expect(retraining.parseInputs!({ kind: "ancestry" }, { actor: null }).inputs.kind).toBe("feat");
  });

  it("takes a week for a feat, as a manual checklist", () => {
    const plan = retraining.plan(input("pf2e.retraining", { method: "no-check", degree: null, assignment: assignment({ activityId: "pf2e.retraining", inputs: { kind: "feat" } }) }));
    expectInvariants(plan);
    expect(plan.outcome.summary).toBe("Retraining finished (7 days).");
    expect(plan.steps).toHaveLength(4);
    expect(plan.steps.every((s) => s.kind === "manual" && s.targetUuid === KYRA)).toBe(true);
  });

  it("leaves the time for a class feature to the GM", () => {
    const plan = retraining.plan(input("pf2e.retraining", { method: "no-check", degree: null, assignment: assignment({ activityId: "pf2e.retraining", inputs: { kind: "class-feature" } }) }));
    expect(plan.outcome.summary).toBe("Retraining finished (a time the GM sets).");
    expect(plan.gmDecisions).toHaveLength(2);
  });
});
