import type { StepPlan } from "../domain/resolution.ts";
import type { Degree } from "../domain/types.ts";
import { DomainError } from "../domain/types.ts";
import { isDegree, isUuid } from "../domain/validation.ts";
import { assertCopper, formatCopper, incomeFor, isRarity, isTrainedRank, levelBasedDC, MAX_INCOME_ROW, type Rank, type Rarity, type TrainedRank } from "./tables.ts";

/**
 * Craft, as written in Player Core (Remaster): `packs/pf2e/actions/skill/craft.json`, document
 * `rmwa3OyhTZ2i2AHl`, checked at tag pf2e-8.7.2. Book page numbers were not confirmed.
 *
 * Lifecycle: requirements → materials paid → setup days → one check → extra days of work or paying
 * the rest → delivery. The check is made once; extra days never re-roll. Every coin and item
 * change is a separate step for the GM to approve, and each is offered only while it is still
 * owed, so materials are never charged twice and the item is never delivered twice.
 *
 * The system's Craft chat card gives the item for half price at once and does not track remaining
 * cost or days worked, so it is not reused.
 */

export interface CraftRequirementsInput {
  crafterLevel: number;
  craftingRank: Rank;
  /** An item with no listed level is level 0. */
  itemLevel: number;
  itemRarity: Rarity;
  isAlchemical: boolean;
  isMagical: boolean;
  hasAlchemicalCrafting: boolean;
  hasMagicalCrafting: boolean;
  /** Informational only: a formula shortens setup, it is not required. */
  hasFormula: boolean;
  /** True when the GM has granted access to an uncommon, rare or unique item. */
  accessApproved: boolean;
}

export interface CraftRequirements {
  ok: boolean;
  problems: string[];
  gmDecisions: string[];
}

function assertLevel(value: unknown, what: string, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new RangeError(`${what} must be a whole number from 0${max === Number.MAX_SAFE_INTEGER ? "" : ` to ${max}`}.`);
  }
  return value;
}

function assertRank(value: unknown): Rank {
  if (value === 0 || isTrainedRank(value)) return value;
  throw new RangeError("Proficiency rank must be 0 (untrained) to 4 (legendary).");
}

function assertCraftRank(value: unknown): TrainedRank {
  if (!isTrainedRank(value)) throw new RangeError("Crafting needs a trained, expert, master or legendary rank.");
  return value;
}

/**
 * Checks the Craft requirements a module can see.
 *
 * - The item's level must be the crafter's level or lower.
 * - Crafting must be trained; level 9+ items need master and level 17+ need legendary.
 * - Alchemical items need Alchemical Crafting; magic items need Magical Crafting.
 * - Uncommon, rare and unique items need access, which only the GM can grant.
 *
 * A formula is NOT a requirement: in the Remaster, crafting without one only lengthens setup from
 * 1 day to 2. Tools, a workshop and item-specific prerequisites cannot be seen from data, so they
 * are always left to the GM.
 */
export function craftRequirements(input: CraftRequirementsInput): CraftRequirements {
  const crafterLevel = assertLevel(input.crafterLevel, "Crafter level");
  const itemLevel = assertLevel(input.itemLevel, "Item level");
  const rank = assertRank(input.craftingRank);
  if (!isRarity(input.itemRarity)) throw new RangeError(`Unknown rarity: ${String(input.itemRarity)}.`);

  const problems: string[] = [];
  const gmDecisions: string[] = [];
  if (itemLevel > crafterLevel) problems.push(`The item is level ${itemLevel}, higher than the crafter's level ${crafterLevel}.`);
  if (rank < 1) problems.push("The crafter must be trained in Crafting.");
  else if (itemLevel >= 17 && rank < 4) problems.push("Items of level 17 or higher need legendary Crafting.");
  else if (itemLevel >= 9 && rank < 3) problems.push("Items of level 9 or higher need master Crafting.");
  if (input.isAlchemical && !input.hasAlchemicalCrafting) problems.push("Alchemical items need the Alchemical Crafting feat.");
  if (input.isMagical && !input.hasMagicalCrafting) problems.push("Magic items need the Magical Crafting feat.");
  if (input.itemRarity !== "common") {
    if (input.accessApproved) gmDecisions.push(`The GM granted access to this ${input.itemRarity} item. Confirm the source of that access.`);
    else problems.push(`The item is ${input.itemRarity}. The GM must grant access before it can be crafted.`);
  }
  gmDecisions.push("Confirm the crafter has suitable tools, a workshop if needed, and any item-specific prerequisites.");
  return { ok: problems.length === 0, problems, gmDecisions };
}

export interface BatchSizeInput {
  /** The item's `system.price.per`: how many items its Price buys. At least 1. */
  pricePer: number;
  /** True when the item has the consumable trait. */
  isConsumable: boolean;
  isAmmunition: boolean;
}

/**
 * How many items one Craft activity makes.
 *
 * Follows the system code, `CraftingFormula.batchSize = max(price.per, consumable ? 4 : 1)`
 * (`src/module/actor/character/crafting/crafting.ts`, lines 60-61, pf2e-8.7.2), where "consumable"
 * means the consumable trait. The Remaster book source for the batch of 4 was NOT confirmed by
 * the audit (it is not in the Craft action's text), so a GM decision is returned whenever the
 * batch rule is what made the batch bigger. Ammunition without the consumable trait is not
 * batched by the system; that is flagged for the GM too, never changed.
 */
export function batchSize(input: BatchSizeInput): { size: number; gmDecision: string | null } {
  if (!Number.isSafeInteger(input.pricePer) || input.pricePer < 1) throw new RangeError("Price per must be a whole number of at least 1.");
  const size = Math.max(input.pricePer, input.isConsumable ? 4 : 1);
  if (size > input.pricePer) {
    return { size, gmDecision: `Consumables are crafted in batches of up to ${size}. Confirm this batch size; its book source was not verified.` };
  }
  if (input.isAmmunition && !input.isConsumable) {
    return { size, gmDecision: "This ammunition lacks the consumable trait, so no batch was applied. Decide whether it is crafted in a batch." };
  }
  return { size, gmDecision: null };
}

export interface CraftPlanInput {
  /** The item's listed Price, in copper (its `price.value`). */
  unitPriceCopper: number;
  /** Number of items to make. */
  quantity: number;
  itemLevel: number;
  itemRarity: Rarity;
  hasFormula: boolean;
  /** How many items the listed Price buys (`price.per`). Defaults to 1. */
  pricePer?: number;
}

export interface CraftPlan {
  totalPriceCopper: number;
  /** Raw materials to supply at the start: at least half the total Price. */
  materialsCopper: number;
  setupDays: 1 | 2;
  /** Level-based DC for the item's level and rarity. The GM may adjust it for circumstances. */
  dc: number;
}

/**
 * Cost, setup time and DC for a Craft project.
 *
 * Rounding: RAW asks for materials worth "at least half" the Price. Half of an odd number of copper
 * is rounded UP, so the materials are never under half. (The system rounds down, through
 * `Coins.scale(0.5)`.) The total must be a whole number of copper; a quantity that would split a
 * copper piece throws instead of being rounded.
 */
export function craftPlan(input: CraftPlanInput): CraftPlan {
  assertCopper(input.unitPriceCopper, "The item's Price");
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 1) throw new RangeError("Quantity must be a whole number of at least 1.");
  const per = input.pricePer ?? 1;
  if (!Number.isSafeInteger(per) || per < 1) throw new RangeError("Price per must be a whole number of at least 1.");
  const itemLevel = assertLevel(input.itemLevel, "Item level");
  const gross = input.unitPriceCopper * input.quantity;
  if (!Number.isSafeInteger(gross) || gross % per !== 0) {
    throw new RangeError("That quantity does not come to a whole number of copper pieces. Choose a quantity that matches the item's Price.");
  }
  const totalPriceCopper = gross / per;
  return {
    totalPriceCopper,
    materialsCopper: Math.ceil(totalPriceCopper / 2),
    setupDays: input.hasFormula ? 1 : 2,
    dc: levelBasedDC(itemLevel, input.itemRarity),
  };
}

export interface CraftOutcomeInput {
  degree: Degree;
  /** The crafter's own level, which picks the income row (not the item's level). */
  crafterLevel: number;
  craftingRank: TrainedRank;
  totalPriceCopper: number;
  /** Materials supplied at the start. */
  materialsCopper: number;
}

export type CraftOutcome =
  | {
      degree: 2 | 3;
      rowLevel: number;
      dailyReductionCopper: number;
      remainingCopper: number;
      /** Extra days of work until nothing remains to pay. */
      daysToNoCost: number;
    }
  | { degree: 1; salvageCopper: number; lostCopper: 0 }
  | { degree: 0; salvageCopper: number; lostCopper: number };

/**
 * Result of the Craft check.
 *
 * - Success: each extra day reduces the remaining cost by the income-table value for the crafter's
 *   level at their Crafting rank (success column). Critical success reads one row higher, capped
 *   at row 21.
 * - Failure: nothing is made; all materials can be salvaged.
 * - Critical failure: 10% of the materials are ruined, the rest salvaged. Rounding: the loss is
 *   rounded UP to whole copper (the system rounds down, through `Coins.scale(0.1)`), so the
 *   crafter never loses less than 10%.
 */
export function craftOutcome(input: CraftOutcomeInput): CraftOutcome {
  if (!isDegree(input.degree)) throw new RangeError("Degree of success must be 0, 1, 2 or 3.");
  const crafterLevel = assertLevel(input.crafterLevel, "Crafter level", 20);
  const rank = assertCraftRank(input.craftingRank);
  const total = assertCopper(input.totalPriceCopper, "The total Price");
  const materials = assertCopper(input.materialsCopper, "The materials");
  if (materials > total) throw new RangeError("Materials cannot be worth more than the item's Price.");
  if (materials < Math.ceil(total / 2)) throw new RangeError("Materials must be worth at least half the item's Price.");

  if (input.degree === 0) {
    const lostCopper = Math.ceil(materials / 10);
    return { degree: 0, lostCopper, salvageCopper: materials - lostCopper };
  }
  if (input.degree === 1) return { degree: 1, salvageCopper: materials, lostCopper: 0 };
  const rowLevel = input.degree === 3 ? Math.min(crafterLevel + 1, MAX_INCOME_ROW) : crafterLevel;
  const dailyReductionCopper = incomeFor(rowLevel, rank, "success");
  const remainingCopper = total - materials;
  return {
    degree: input.degree,
    rowLevel,
    dailyReductionCopper,
    remainingCopper,
    daysToNoCost: Math.ceil(remainingCopper / dailyReductionCopper),
  };
}

export const CRAFT_STAGES = ["setup", "checked", "working", "ready-to-deliver", "delivered", "failed", "cancelled"] as const;
export type CraftStage = (typeof CRAFT_STAGES)[number];

/**
 * A persisted Craft project. JSON values only. The DC is deliberately not stored: job data is
 * public, and the GM may have adjusted the DC.
 */
export interface CraftJob {
  kind: "craft";
  stage: CraftStage;
  itemUuid: string;
  quantity: number;
  totalPriceCopper: number;
  /** Materials the project needs at the start. */
  materialsCopper: number;
  /** Materials actually paid for so far. */
  materialsPaidCopper: number;
  setupDays: 1 | 2;
  degree: Degree | null;
  dailyReductionCopper: number;
  /** Cost still to cover, by extra days or by paying. */
  remainingCopper: number;
  /** Set once the remaining cost was paid in full. */
  remainderPaidCopper: number;
  extraDaysWorked: number;
  /** Materials ruined on a critical failure. */
  lostCopper: number;
  /** Materials the crafter can salvage after a failure or critical failure. */
  salvageCopper: number;
  /** World time the item was delivered, or null. Guards against delivering twice. */
  deliveredAt: number | null;
}

/** Starts a project from its plan, in the setup stage with nothing paid. */
export function newCraftJob(input: { itemUuid: string; quantity: number; plan: CraftPlan }): CraftJob {
  if (!isUuid(input.itemUuid)) throw new DomainError("invalid-item", "The item to craft is malformed.");
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 1) throw new RangeError("Quantity must be a whole number of at least 1.");
  const total = assertCopper(input.plan.totalPriceCopper, "The total Price");
  const materials = assertCopper(input.plan.materialsCopper, "The materials");
  return {
    kind: "craft",
    stage: "setup",
    itemUuid: input.itemUuid,
    quantity: input.quantity,
    totalPriceCopper: total,
    materialsCopper: materials,
    materialsPaidCopper: 0,
    setupDays: input.plan.setupDays,
    degree: null,
    dailyReductionCopper: 0,
    remainingCopper: total - materials,
    remainderPaidCopper: 0,
    extraDaysWorked: 0,
    lostCopper: 0,
    salvageCopper: 0,
    deliveredAt: null,
  };
}

function assertActor(actorUuid: string): void {
  if (!isUuid(actorUuid)) throw new DomainError("invalid-target", "The crafter is malformed.");
}

function materialsOwed(job: CraftJob): number {
  return Math.max(0, job.materialsCopper - job.materialsPaidCopper);
}

/** The one step that pays for the materials at the start, while any are still owed. */
export function materialSteps(job: CraftJob, actorUuid: string): StepPlan[] {
  assertActor(actorUuid);
  const owed = materialsOwed(job);
  if (job.stage !== "setup" || owed === 0) return [];
  return [
    {
      id: "craft-materials",
      kind: "remove-coins",
      targetUuid: actorUuid,
      label: `Remove ${formatCopper(owed)} from the crafter for raw materials.`,
      params: { copper: owed, reason: "craft-materials" },
    },
  ];
}

/** Records a materials payment. Refuses to take more than is owed. */
export function markMaterialsPaid(job: CraftJob, amountCopper: number): CraftJob {
  assertCopper(amountCopper, "The amount paid");
  if (job.stage !== "setup") throw new DomainError("invalid-stage", "Materials are paid during setup.");
  if (amountCopper > materialsOwed(job)) throw new DomainError("overpayment", "That is more than the materials cost.");
  return { ...job, materialsPaidCopper: job.materialsPaidCopper + amountCopper };
}

/**
 * Records the single Craft check. The materials must already be paid. A success moves to
 * "checked" (or straight to "ready-to-deliver" when nothing remains); a failure ends the project.
 */
export function recordCraftCheck(job: CraftJob, check: { degree: Degree; crafterLevel: number; craftingRank: TrainedRank }): CraftJob {
  if (job.stage !== "setup") throw new DomainError("invalid-stage", "This project's check was already recorded.");
  if (materialsOwed(job) > 0) throw new DomainError("materials-unpaid", "Pay for the materials before the check.");
  const outcome = craftOutcome({ ...check, totalPriceCopper: job.totalPriceCopper, materialsCopper: job.materialsPaidCopper });
  if (outcome.degree === 0 || outcome.degree === 1) {
    return { ...job, stage: "failed", degree: outcome.degree, lostCopper: outcome.lostCopper, salvageCopper: outcome.salvageCopper };
  }
  return {
    ...job,
    stage: outcome.remainingCopper === 0 ? "ready-to-deliver" : "checked",
    degree: outcome.degree,
    dailyReductionCopper: outcome.dailyReductionCopper,
    remainingCopper: outcome.remainingCopper,
  };
}

/**
 * Applies extra days of work after a successful check: each day lowers the remaining cost by the
 * stored daily reduction, never below 0. The check is not repeated. Only the days actually needed
 * are counted in `extraDaysWorked`, so a caller can spend just those days from the budget.
 * Throws for a project that did not succeed or is no longer being worked on.
 */
export function applyExtraDays(job: CraftJob, days: number): CraftJob {
  if (!Number.isSafeInteger(days) || days <= 0) throw new RangeError("Days worked must be a positive whole number.");
  if (job.degree === null || job.degree < 2) throw new DomainError("craft-not-successful", "Extra days only help after a successful Craft check.");
  if (job.stage !== "checked" && job.stage !== "working") throw new DomainError("invalid-stage", "This project is not being worked on.");
  if (job.dailyReductionCopper <= 0) throw new DomainError("invalid-job", "This project has no daily reduction.");
  const needed = Math.ceil(job.remainingCopper / job.dailyReductionCopper);
  const used = Math.min(days, needed);
  const remainingCopper = Math.max(0, job.remainingCopper - job.dailyReductionCopper * used);
  return {
    ...job,
    remainingCopper,
    extraDaysWorked: job.extraDaysWorked + used,
    stage: remainingCopper === 0 ? "ready-to-deliver" : "working",
  };
}

/** The one step that pays the whole remaining cost, so the item can be finished now. */
export function payRemainderSteps(job: CraftJob, actorUuid: string): StepPlan[] {
  assertActor(actorUuid);
  if (job.stage !== "checked" && job.stage !== "working") return [];
  if (job.remainingCopper === 0 || job.remainderPaidCopper > 0) return [];
  return [
    {
      id: "craft-remainder",
      kind: "remove-coins",
      targetUuid: actorUuid,
      label: `Remove ${formatCopper(job.remainingCopper)} from the crafter to finish the item now.`,
      params: { copper: job.remainingCopper, reason: "craft-remainder" },
    },
  ];
}

/** Records that the remaining cost was paid in full. Partial payment is not modelled. */
export function markRemainderPaid(job: CraftJob, amountCopper: number): CraftJob {
  assertCopper(amountCopper, "The amount paid");
  if (job.stage !== "checked" && job.stage !== "working") throw new DomainError("invalid-stage", "Nothing remains to pay on this project.");
  if (amountCopper !== job.remainingCopper || job.remainingCopper === 0) {
    throw new DomainError("wrong-amount", "Pay exactly the remaining cost.");
  }
  return { ...job, remainderPaidCopper: amountCopper, stage: "ready-to-deliver" };
}

function deliverable(job: CraftJob): boolean {
  return (
    job.stage === "ready-to-deliver" &&
    job.deliveredAt === null &&
    job.degree !== null &&
    job.degree >= 2 &&
    (job.remainingCopper === 0 || job.remainderPaidCopper >= job.remainingCopper)
  );
}

/**
 * The one step that gives the crafter the item. Offered only when nothing remains to pay and the
 * item was not delivered yet.
 */
export function deliverySteps(job: CraftJob, actorUuid: string): StepPlan[] {
  assertActor(actorUuid);
  if (!deliverable(job)) return [];
  return [
    {
      id: "craft-deliver",
      kind: "create-item",
      targetUuid: actorUuid,
      label: `Give the crafter the finished item (quantity ${job.quantity}).`,
      params: { itemUuid: job.itemUuid, quantity: job.quantity, crafted: true },
    },
  ];
}

/** Records delivery. Throws if the item is not deliverable, including when it was already delivered. */
export function markDelivered(job: CraftJob, worldTime: number): CraftJob {
  if (!Number.isSafeInteger(worldTime)) throw new RangeError("World time must be a whole number of seconds.");
  if (!deliverable(job)) throw new DomainError("not-deliverable", "This item cannot be delivered now.");
  return { ...job, stage: "delivered", deliveredAt: worldTime };
}

/**
 * After a failed check: nothing is made and every material can be salvaged. RAW says the crafter
 * salvages the materials, not coins, so this is a manual step for the GM (the materials can be
 * reused in a new attempt, which starts over). No coins are refunded automatically.
 */
export function failureSteps(job: CraftJob, actorUuid: string): StepPlan[] {
  assertActor(actorUuid);
  if (job.stage !== "failed" || job.degree !== 1) return [];
  return [
    {
      id: "craft-salvage",
      kind: "manual",
      targetUuid: actorUuid,
      label: `The item was not made. Decide how the crafter keeps the ${formatCopper(job.salvageCopper)} of salvaged materials.`,
      params: { salvageCopper: job.salvageCopper, lostCopper: 0 },
    },
  ];
}

/**
 * After a critical failure: 10% of the materials are ruined and the rest salvaged. The loss is of
 * materials already paid for, so no coins are removed; the salvage is a manual GM step, as on a
 * failure.
 */
export function criticalFailureSteps(job: CraftJob, actorUuid: string): StepPlan[] {
  assertActor(actorUuid);
  if (job.stage !== "failed" || job.degree !== 0) return [];
  return [
    {
      id: "craft-salvage",
      kind: "manual",
      targetUuid: actorUuid,
      label: `The item was not made and ${formatCopper(job.lostCopper)} of materials were ruined. Decide how the crafter keeps the ${formatCopper(job.salvageCopper)} salvaged.`,
      params: { salvageCopper: job.salvageCopper, lostCopper: job.lostCopper },
    },
  ];
}

/**
 * Cancels a project that was not delivered. Nothing is refunded: what happens to materials already
 * bought is the GM's call.
 */
export function cancelCraftJob(job: CraftJob): CraftJob {
  if (job.stage === "delivered") throw new DomainError("invalid-stage", "A delivered project cannot be cancelled.");
  return { ...job, stage: "cancelled" };
}
