import { describe, expect, it } from "vitest";
import {
  applyExtraDays,
  batchSize,
  cancelCraftJob,
  craftOutcome,
  craftPlan,
  craftRequirements,
  criticalFailureSteps,
  deliverySteps,
  failureSteps,
  markDelivered,
  markMaterialsPaid,
  markRemainderPaid,
  materialSteps,
  newCraftJob,
  payRemainderSteps,
  recordCraftCheck,
  type CraftJob,
  type CraftRequirementsInput,
} from "../../src/rules/craft.ts";

const ACTOR = "Actor.abcdefghijklmnop";
const ITEM = "Compendium.pf2e.equipment-srd.Item.abcdefghijklmnop";

const base: CraftRequirementsInput = {
  crafterLevel: 10,
  craftingRank: 2,
  itemLevel: 5,
  itemRarity: "common",
  isAlchemical: false,
  isMagical: false,
  hasAlchemicalCrafting: false,
  hasMagicalCrafting: false,
  hasFormula: false,
  accessApproved: false,
};

describe("craftRequirements", () => {
  it("accepts a common item at or below the crafter's level, with or without a formula", () => {
    expect(craftRequirements(base).ok).toBe(true);
    expect(craftRequirements({ ...base, itemLevel: 8 }).ok).toBe(true);
    expect(craftRequirements({ ...base, hasFormula: true }).ok).toBe(true);
  });

  it("refuses an item above the crafter's level", () => {
    const r = craftRequirements({ ...base, crafterLevel: 4, itemLevel: 5 });
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatch(/level 5/);
  });

  it("needs trained Crafting", () => {
    expect(craftRequirements({ ...base, craftingRank: 0 }).ok).toBe(false);
    expect(craftRequirements({ ...base, craftingRank: 1 }).ok).toBe(true);
  });

  it("needs master Crafting from item level 9", () => {
    expect(craftRequirements({ ...base, itemLevel: 8, craftingRank: 2 }).ok).toBe(true);
    expect(craftRequirements({ ...base, itemLevel: 9, craftingRank: 2 }).problems.join()).toMatch(/master/);
    expect(craftRequirements({ ...base, itemLevel: 9, craftingRank: 3 }).ok).toBe(true);
  });

  it("needs legendary Crafting from item level 17", () => {
    const high = { ...base, crafterLevel: 20 };
    expect(craftRequirements({ ...high, itemLevel: 16, craftingRank: 3 }).ok).toBe(true);
    expect(craftRequirements({ ...high, itemLevel: 17, craftingRank: 3 }).problems.join()).toMatch(/legendary/);
    expect(craftRequirements({ ...high, itemLevel: 17, craftingRank: 4 }).ok).toBe(true);
  });

  it("needs the crafting feats for alchemical and magic items", () => {
    expect(craftRequirements({ ...base, isAlchemical: true }).problems.join()).toMatch(/Alchemical Crafting/);
    expect(craftRequirements({ ...base, isAlchemical: true, hasAlchemicalCrafting: true }).ok).toBe(true);
    expect(craftRequirements({ ...base, isMagical: true }).problems.join()).toMatch(/Magical Crafting/);
    expect(craftRequirements({ ...base, isMagical: true, hasMagicalCrafting: true }).ok).toBe(true);
  });

  it("needs GM-approved access for uncommon, rare and unique items", () => {
    for (const itemRarity of ["uncommon", "rare", "unique"] as const) {
      expect(craftRequirements({ ...base, itemRarity }).ok).toBe(false);
      const approved = craftRequirements({ ...base, itemRarity, accessApproved: true });
      expect(approved.ok).toBe(true);
      expect(approved.gmDecisions.join()).toMatch(/access/);
    }
  });

  it("always leaves tools and workshop to the GM", () => {
    expect(craftRequirements(base).gmDecisions.join()).toMatch(/tools/);
  });

  it("rejects malformed input", () => {
    expect(() => craftRequirements({ ...base, itemLevel: -1 })).toThrow(RangeError);
    expect(() => craftRequirements({ ...base, crafterLevel: 1.5 })).toThrow(RangeError);
    expect(() => craftRequirements({ ...base, itemRarity: "epic" as never })).toThrow(RangeError);
  });
});

describe("batchSize", () => {
  it("follows max(price per, consumable ? 4 : 1)", () => {
    expect(batchSize({ pricePer: 1, isConsumable: false, isAmmunition: false })).toEqual({ size: 1, gmDecision: null });
    const consumable = batchSize({ pricePer: 1, isConsumable: true, isAmmunition: false });
    expect(consumable.size).toBe(4);
    expect(consumable.gmDecision).toMatch(/batch/);
    expect(batchSize({ pricePer: 10, isConsumable: true, isAmmunition: true })).toEqual({ size: 10, gmDecision: null });
  });

  it("flags ammunition without the consumable trait instead of batching it", () => {
    const r = batchSize({ pricePer: 1, isConsumable: false, isAmmunition: true });
    expect(r.size).toBe(1);
    expect(r.gmDecision).toMatch(/ammunition/);
  });

  it("refuses a price per below 1", () => {
    expect(() => batchSize({ pricePer: 0, isConsumable: false, isAmmunition: false })).toThrow(RangeError);
  });
});

describe("craftPlan", () => {
  it("takes 2 days of setup without a formula and 1 with one", () => {
    const input = { unitPriceCopper: 1000, quantity: 1, itemLevel: 3, itemRarity: "common" as const };
    expect(craftPlan({ ...input, hasFormula: false })).toEqual({ totalPriceCopper: 1000, materialsCopper: 500, setupDays: 2, dc: 18 });
    expect(craftPlan({ ...input, hasFormula: true }).setupDays).toBe(1);
  });

  it("rounds materials up so they are never under half", () => {
    const plan = craftPlan({ unitPriceCopper: 7, quantity: 3, itemLevel: 0, itemRarity: "common", hasFormula: true });
    expect(plan.totalPriceCopper).toBe(21);
    expect(plan.materialsCopper).toBe(11);
    expect(plan.materialsCopper * 2).toBeGreaterThanOrEqual(plan.totalPriceCopper);
  });

  it("uses the rarity-adjusted DC", () => {
    expect(craftPlan({ unitPriceCopper: 100, quantity: 1, itemLevel: 9, itemRarity: "rare", hasFormula: true }).dc).toBe(31);
  });

  it("divides by price per and refuses splitting a copper piece", () => {
    expect(craftPlan({ unitPriceCopper: 10, quantity: 20, pricePer: 10, itemLevel: 0, itemRarity: "common", hasFormula: true }).totalPriceCopper).toBe(20);
    expect(() => craftPlan({ unitPriceCopper: 10, quantity: 3, pricePer: 20, itemLevel: 0, itemRarity: "common", hasFormula: true })).toThrow(RangeError);
  });

  it("rejects malformed input", () => {
    expect(() => craftPlan({ unitPriceCopper: 1.5, quantity: 1, itemLevel: 0, itemRarity: "common", hasFormula: true })).toThrow(RangeError);
    expect(() => craftPlan({ unitPriceCopper: 10, quantity: 0, itemLevel: 0, itemRarity: "common", hasFormula: true })).toThrow(RangeError);
    expect(() => craftPlan({ unitPriceCopper: 10, quantity: 1, itemLevel: 26, itemRarity: "common", hasFormula: true })).toThrow(RangeError);
  });
});

describe("craftOutcome", () => {
  const money = { totalPriceCopper: 10000, materialsCopper: 5000 };

  it("reduces by the crafter's level row on a success", () => {
    expect(craftOutcome({ degree: 2, crafterLevel: 5, craftingRank: 2, ...money })).toEqual({
      degree: 2,
      rowLevel: 5,
      dailyReductionCopper: 100,
      remainingCopper: 5000,
      daysToNoCost: 50,
    });
  });

  it("reads one row higher on a critical success, capped at 21", () => {
    expect(craftOutcome({ degree: 3, crafterLevel: 5, craftingRank: 2, ...money })).toMatchObject({ rowLevel: 6, dailyReductionCopper: 200, daysToNoCost: 25 });
    expect(craftOutcome({ degree: 3, crafterLevel: 20, craftingRank: 4, ...money })).toMatchObject({ rowLevel: 21, dailyReductionCopper: 30000, daysToNoCost: 1 });
  });

  it("rounds days to no cost up", () => {
    expect(craftOutcome({ degree: 2, crafterLevel: 1, craftingRank: 1, totalPriceCopper: 90, materialsCopper: 45 })).toMatchObject({
      dailyReductionCopper: 20,
      remainingCopper: 45,
      daysToNoCost: 3,
    });
  });

  it("salvages everything on a failure", () => {
    expect(craftOutcome({ degree: 1, crafterLevel: 5, craftingRank: 2, ...money })).toEqual({ degree: 1, salvageCopper: 5000, lostCopper: 0 });
  });

  it("loses 10% rounded up on a critical failure", () => {
    expect(craftOutcome({ degree: 0, crafterLevel: 5, craftingRank: 2, ...money })).toEqual({ degree: 0, lostCopper: 500, salvageCopper: 4500 });
    expect(craftOutcome({ degree: 0, crafterLevel: 5, craftingRank: 2, totalPriceCopper: 41, materialsCopper: 21 })).toEqual({
      degree: 0,
      lostCopper: 3,
      salvageCopper: 18,
    });
  });

  it("rejects bad levels, ranks and materials", () => {
    expect(() => craftOutcome({ degree: 2, crafterLevel: 21, craftingRank: 2, ...money })).toThrow(RangeError);
    expect(() => craftOutcome({ degree: 2, crafterLevel: 5, craftingRank: 0 as never, ...money })).toThrow(RangeError);
    expect(() => craftOutcome({ degree: 2, crafterLevel: 5, craftingRank: 2, totalPriceCopper: 100, materialsCopper: 49 })).toThrow(RangeError);
    expect(() => craftOutcome({ degree: 2, crafterLevel: 5, craftingRank: 2, totalPriceCopper: 100, materialsCopper: 101 })).toThrow(RangeError);
  });
});

function startedJob(): CraftJob {
  const plan = craftPlan({ unitPriceCopper: 1000, quantity: 1, itemLevel: 3, itemRarity: "common", hasFormula: false });
  return newCraftJob({ itemUuid: ITEM, quantity: 1, plan });
}

function paidJob(): CraftJob {
  const job = startedJob();
  const [step] = materialSteps(job, ACTOR);
  return markMaterialsPaid(job, step!.params.copper as number);
}

describe("Craft job lifecycle", () => {
  it("charges materials once, at the start", () => {
    const job = startedJob();
    expect(job.stage).toBe("setup");
    const steps = materialSteps(job, ACTOR);
    expect(steps).toEqual([
      expect.objectContaining({ kind: "remove-coins", targetUuid: ACTOR, params: { copper: 500, reason: "craft-materials" } }),
    ]);
    const paid = markMaterialsPaid(job, 500);
    expect(materialSteps(paid, ACTOR)).toEqual([]);
    expect(() => markMaterialsPaid(paid, 1)).toThrow();
    expect(JSON.parse(JSON.stringify(paid))).toEqual(paid);
  });

  it("will not record the check before materials are paid", () => {
    expect(() => recordCraftCheck(startedJob(), { degree: 2, crafterLevel: 3, craftingRank: 1 })).toThrow();
  });

  it("reduces remaining cost by extra days, floor 0, counting only days needed", () => {
    let job = recordCraftCheck(paidJob(), { degree: 2, crafterLevel: 3, craftingRank: 1 });
    expect(job).toMatchObject({ stage: "checked", degree: 2, dailyReductionCopper: 50, remainingCopper: 500 });
    job = applyExtraDays(job, 4);
    expect(job).toMatchObject({ stage: "working", remainingCopper: 300, extraDaysWorked: 4 });
    job = applyExtraDays(job, 30);
    expect(job).toMatchObject({ stage: "ready-to-deliver", remainingCopper: 0, extraDaysWorked: 10 });
    expect(() => applyExtraDays(job, 1)).toThrow();
  });

  it("never reduces after a failure", () => {
    const failed = recordCraftCheck(paidJob(), { degree: 1, crafterLevel: 3, craftingRank: 1 });
    expect(failed).toMatchObject({ stage: "failed", salvageCopper: 500, lostCopper: 0 });
    expect(() => applyExtraDays(failed, 3)).toThrow(/successful/);
    expect(failed.remainingCopper).toBe(500);
    expect(payRemainderSteps(failed, ACTOR)).toEqual([]);
    expect(deliverySteps(failed, ACTOR)).toEqual([]);
  });

  it("offers paying the remainder, then delivers exactly once", () => {
    let job = applyExtraDays(recordCraftCheck(paidJob(), { degree: 2, crafterLevel: 3, craftingRank: 1 }), 2);
    expect(deliverySteps(job, ACTOR)).toEqual([]);
    const pay = payRemainderSteps(job, ACTOR);
    expect(pay).toEqual([expect.objectContaining({ kind: "remove-coins", params: { copper: 400, reason: "craft-remainder" } })]);
    expect(() => markRemainderPaid(job, 399)).toThrow();
    job = markRemainderPaid(job, 400);
    expect(payRemainderSteps(job, ACTOR)).toEqual([]);
    const deliver = deliverySteps(job, ACTOR);
    expect(deliver).toEqual([expect.objectContaining({ kind: "create-item", targetUuid: ACTOR, params: { itemUuid: ITEM, quantity: 1, crafted: true } })]);
    job = markDelivered(job, 86400);
    expect(job).toMatchObject({ stage: "delivered", deliveredAt: 86400 });
    expect(deliverySteps(job, ACTOR)).toEqual([]);
    expect(() => markDelivered(job, 90000)).toThrow();
    expect(() => cancelCraftJob(job)).toThrow();
  });

  it("delivers at once when materials covered the whole price", () => {
    const plan = { totalPriceCopper: 100, materialsCopper: 100, setupDays: 1 as const, dc: 14 };
    let job = newCraftJob({ itemUuid: ITEM, quantity: 4, plan });
    job = markMaterialsPaid(job, 100);
    job = recordCraftCheck(job, { degree: 3, crafterLevel: 1, craftingRank: 1 });
    expect(job.stage).toBe("ready-to-deliver");
    expect(deliverySteps(job, ACTOR)[0]!.params).toEqual({ itemUuid: ITEM, quantity: 4, crafted: true });
  });

  it("models salvage as a manual GM step, never a refund", () => {
    const failed = recordCraftCheck(paidJob(), { degree: 1, crafterLevel: 3, craftingRank: 1 });
    expect(failureSteps(failed, ACTOR)).toEqual([expect.objectContaining({ kind: "manual", params: { salvageCopper: 500, lostCopper: 0 } })]);
    expect(criticalFailureSteps(failed, ACTOR)).toEqual([]);

    const crit = recordCraftCheck(paidJob(), { degree: 0, crafterLevel: 3, craftingRank: 1 });
    expect(crit).toMatchObject({ stage: "failed", lostCopper: 50, salvageCopper: 450 });
    const steps = criticalFailureSteps(crit, ACTOR);
    expect(steps).toEqual([expect.objectContaining({ kind: "manual", params: { salvageCopper: 450, lostCopper: 50 } })]);
    expect(steps.some((s) => s.kind === "remove-coins" || s.kind === "add-coins")).toBe(false);
    expect(failureSteps(crit, ACTOR)).toEqual([]);
  });

  it("never mutates the job it is given", () => {
    const job = Object.freeze(recordCraftCheck(paidJob(), { degree: 2, crafterLevel: 3, craftingRank: 1 }));
    applyExtraDays(job, 2);
    expect(job.remainingCopper).toBe(500);
    expect(cancelCraftJob(job).stage).toBe("cancelled");
    expect(job.stage).toBe("checked");
  });
});
