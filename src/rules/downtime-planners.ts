import type { StepPlan } from "../domain/resolution.ts";
import { purse } from "../domain/money.ts";
import type { Degree } from "../domain/types.ts";
import { isPlainObject, isUuid } from "../domain/validation.ts";
import {
  applyExtraDays,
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
} from "./craft.ts";
import {
  createForgeryOutcome,
  CREATE_FORGERY_DEFAULT_DC,
  learnASpellOutcome,
  longTermRestHealing,
  retrainingChecklist,
  subsistOutcome,
  treatDiseaseOutcome,
  type RetrainingKind,
} from "./downtime-misc.ts";
import {
  accrueDays,
  canRetry,
  earnIncomeRate,
  endJob,
  isRetryInterval,
  markPaid,
  MAX_TASK_LEVEL,
  MIN_TASK_LEVEL,
  newJob,
  payoutSteps,
  retryJob,
  RETRY_INTERVALS,
  unpaidCopper,
  type EarnIncomeJob,
} from "./earn-income.ts";
import { DomainError } from "../domain/types.ts";
import { DEGREE_LABELS, type ActivityPlanner, type ItemReading, type ParsedInputs, type PlanInput, type PlannedOutcome } from "./planners.ts";
import { formatCopper, isRarity, isTrainedRank, learnASpellRow, levelBasedDC, type Rank } from "./tables.ts";

/**
 * Downtime rules for PF2e (Remaster), built on the pure calculators in earn-income.ts, craft.ts
 * and downtime-misc.ts (all sourced from the pf2e 8.7.2 compendium and source; see
 * docs/RULES-TRACEABILITY.md).
 *
 * The system's own Earn Income and Craft helpers are deliberately not used: Earn Income pays
 * nothing and shows the DC, and Craft charges half price and hands over the item at once, with no
 * days or remaining cost (audit). Using them as well would roll twice.
 */

function isEarnIncomeJob(job: unknown): job is EarnIncomeJob {
  return isPlainObject(job) && job.kind === "earn-income";
}

function isCraftJob(job: unknown): job is CraftJob {
  return isPlainObject(job) && job.kind === "craft";
}

function base(input: PlanInput, summary: string, steps: StepPlan[], extra: Partial<PlannedOutcome> = {}): PlannedOutcome {
  return {
    outcome: {
      resolution: input.method,
      degree: input.secret || input.method === "no-check" ? null : input.degree,
      secret: input.secret,
      summary: input.secret ? "Resolved by the GM." : summary,
    },
    steps,
    cooldowns: [],
    warnings: [],
    gmDecisions: [],
    keepOpen: false,
    ...extra,
  };
}

function intIn(raw: unknown, min: number, max: number, fallback: number): number {
  const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback;
}

/* ---------------------------------------- Earn Income ---------------------------------------- */

/**
 * Earn Income for one system, with that system's own Income Earned table: coins in PF2e, credits
 * in SF2e. Experienced Professional is a PF2e feat the module knows; SF2e's feats were not audited,
 * so in SF2e it is never looked for.
 */
export function earnIncomePlanner(system: "pf2e" | "sf2e"): ActivityPlanner {
  return {
  activityIds: [`${system}.earn-income`],
  fields: [
    { name: "taskLevel", kind: "number", labelKey: "PF2EAM.Field.taskLevel", min: MIN_TASK_LEVEL, max: MAX_TASK_LEVEL, default: 1 },
    {
      name: "retryAfter",
      kind: "select",
      labelKey: "PF2EAM.Field.retryAfter",
      default: "0",
      options: RETRY_INTERVALS.map((days) => ({ value: String(days), labelKey: `PF2EAM.Field.retryAfter-${days}` })),
    },
  ],
  parseInputs(raw): ParsedInputs {
    const taskLevel = intIn(raw.taskLevel, MIN_TASK_LEVEL, MAX_TASK_LEVEL, -1);
    const retry = intIn(raw.retryAfter, 0, 30, 0);
    return {
      inputs: { taskLevel, retryAfter: isRetryInterval(retry) ? retry : 0 },
      targetUuids: [],
      durationSeconds: null,
      problems: taskLevel < 0 ? [`The task level must be a whole number from ${MIN_TASK_LEVEL} to ${MAX_TASK_LEVEL}. The GM chooses it; it is not the character's level.`] : [],
    };
  },
  suggest({ assignment, actor }) {
    const taskLevel = intIn(assignment.inputs.taskLevel, MIN_TASK_LEVEL, MAX_TASK_LEVEL, 0);
    // Crafting, Performance or a Lore the character is trained in; the GM approves which applies.
    const trained = Object.entries(actor?.skills ?? {})
      .filter(([, skill]) => skill.rank >= 1)
      .sort(([a, x], [b, y]) => y.rank - x.rank || a.localeCompare(b))
      .map(([slug]) => slug);
    const preferred = trained.filter((slug) => slug === "crafting" || slug === "performance" || slug.endsWith("-lore"));
    return { statistics: [...preferred, ...trained.filter((s) => !preferred.includes(s))], dc: levelBasedDC(taskLevel), dcNote: `Task level ${taskLevel}`, secret: false, secretAllowed: false };
  },
  actions({ assignment }) {
    const job = assignment.job;
    if (!isEarnIncomeJob(job)) return [];
    const actions = [];
    if (unpaidCopper(job) > 0) actions.push({ id: "payout", labelKey: "PF2EAM.Action.payout", needsCheck: false });
    if (canRetry(job)) actions.push({ id: "retry", labelKey: "PF2EAM.Action.retryIncome", needsCheck: true });
    return actions;
  },
  accrue(assignment, days) {
    const job = assignment.job;
    return isEarnIncomeJob(job) && !job.ended ? (accrueDays(job, days) as unknown as Record<string, unknown>) : undefined;
  },
  // Once the job's check is made, Resolve only finishes the job: no second check is asked for.
  resolveNeedsCheck: (assignment) => !isEarnIncomeJob(assignment.job),
  // Income goes onto the sheet as soon as it is earned.
  settle({ assignment }) {
    const job = assignment.job;
    if (!isEarnIncomeJob(job)) return null;
    const { steps, amountCopper } = payoutSteps(job, assignment.actorUuid, "Earn Income");
    if (amountCopper === 0) return null;
    return {
      steps,
      job: markPaid(job, amountCopper) as unknown as Record<string, unknown>,
      summary: `Earned ${formatCopper(amountCopper)} (${assignment.daysWorked} day${assignment.daysWorked === 1 ? "" : "s"} worked at ${formatCopper(job.dailyCopper)} a day), added to the character's ${purse()}.`,
      closes: false,
    };
  },
  planAction(input, actionId) {
    const job = input.assignment.job;
    if (actionId === "retry" && isEarnIncomeJob(job)) {
      // Average progress: the failed check is tried again; the new rate counts from now on.
      if (input.secret) throw new DomainError("secret-leak", "An Earn Income job's rate shows its result to players, so its check cannot be secret.");
      const rank = input.actor?.skills[input.check?.statistic ?? ""]?.rank ?? 0;
      if (input.degree === null || !isTrainedRank(rank)) return base(input, "No result.", [], { keepOpen: true, gmDecisions: ["Roll the check again with a skill the character is trained in."] });
      // Pay what the old rate earned before the new rate starts.
      const { steps, amountCopper } = payoutSteps(job, input.assignment.actorUuid, "Earn Income");
      const retried = retryJob(markPaid(job, amountCopper), { degree: input.degree, rank });
      const summary =
        input.degree === 0
          ? "Tried again: critical failure, no more income; the job is lost."
          : `Tried again: ${DEGREE_LABELS[input.degree]}, ${formatCopper(retried.dailyCopper)} per day of work from now on.`;
      return base(input, summary, steps, { keepOpen: input.degree !== 0, job: retried as unknown as Record<string, unknown> });
    }
    if (actionId !== "payout" || !isEarnIncomeJob(job)) return base(input, "Nothing to do.", [], { keepOpen: true });
    const { steps, amountCopper } = payoutSteps(job, input.assignment.actorUuid, "Earn Income");
    return base(input, `Pay ${formatCopper(amountCopper)} of income earned so far.`, steps, { keepOpen: true, job: markPaid(job, amountCopper) as unknown as Record<string, unknown> });
  },
  plan(input) {
    const existing = input.assignment.job;
    if (isEarnIncomeJob(existing)) {
      // Resolving an Earn Income assignment that already has its job ends the job and pays what is
      // owed. The job's one check was made when it started; nothing is rolled again.
      const ended = endJob(existing);
      const { steps, amountCopper } = payoutSteps(ended, input.assignment.actorUuid, "Earn Income");
      const days = input.assignment.daysWorked;
      const earned = `${formatCopper(ended.accruedCopper)} earned in total (${days} day${days === 1 ? "" : "s"} worked at ${formatCopper(ended.dailyCopper)} a day)`;
      const paid = amountCopper > 0 ? `${formatCopper(amountCopper)} paid now` : "nothing left to pay";
      return {
        outcome: { resolution: "no-check", degree: null, secret: false, summary: `Job finished: ${earned}; ${paid}.` },
        steps,
        cooldowns: [],
        warnings: [],
        gmDecisions:
          ended.accruedCopper === 0
            ? [ended.degree === 0 ? "The job was lost on a critical failure, so it earned nothing." : "No downtime days were worked on this job, so it earned nothing. Use Grant days and Work days before finishing it."]
            : [],
        keepOpen: false,
        job: markPaid(ended, amountCopper) as unknown as Record<string, unknown>,
      };
    }
    const statistic = input.check?.statistic ?? "";
    const rank = input.actor?.skills[statistic]?.rank ?? 0;
    const taskLevel = intIn(input.assignment.inputs.taskLevel, MIN_TASK_LEVEL, MAX_TASK_LEVEL, 0);
    if (input.degree === null) return base(input, "No result.", [], { keepOpen: true, gmDecisions: ["Roll or enter the job's check first."] });
    // The job's rate is public world data and reveals the degree, so the check cannot be secret.
    if (input.secret) throw new DomainError("secret-leak", "An Earn Income job's rate shows its result to players, so its check cannot be secret.");
    if (!isTrainedRank(rank)) {
      return base(input, "Not trained in that skill.", [], { keepOpen: true, gmDecisions: ["Earn Income needs a skill the character is trained in."] });
    }
    const retryAfter = isRetryInterval(input.assignment.inputs.retryAfter) ? input.assignment.inputs.retryAfter : 0;
    const jobInput = {
      taskLevel,
      rank,
      degree: input.degree,
      hasExperiencedProfessional: system === "pf2e" && (input.actor?.feats.includes("experienced-professional") ?? false),
      table: system,
      retryAfter,
    };
    // Downtime days already worked on this assignment before its check count at the new rate.
    const priorDays = input.assignment.daysWorked;
    const fresh = { ...newJob(jobInput), ...(statistic ? { statistic } : {}) };
    const job = priorDays > 0 && !fresh.ended ? accrueDays(fresh, priorDays) : fresh;
    const rateNotes = [
      ...earnIncomeRate(jobInput).gmDecisions,
      ...(input.degree === 1 && retryAfter > 0 ? [`Average progress: the check can be tried again after ${retryAfter} more days of work.`] : []),
    ];
    const sofar = priorDays > 0 && !job.ended ? ` ${priorDays} day${priorDays === 1 ? "" : "s"} already worked: ${formatCopper(job.accruedCopper)} earned, added to the character's ${purse()}.` : "";
    const summary =
      input.degree === 0 ? "Critical failure: no income; the job is lost." : `${DEGREE_LABELS[input.degree]}: ${formatCopper(job.dailyCopper)} per day of work.${sofar}`;
    // Days already worked are paid at once.
    const { steps, amountCopper } = payoutSteps(job, input.assignment.actorUuid, "Earn Income");
    return base(input, summary, steps, {
      keepOpen: input.degree !== 0,
      job: markPaid(job, amountCopper) as unknown as Record<string, unknown>,
      gmDecisions: rateNotes,
    });
  },
  };
}

/** PF2e's Earn Income (coins). */
export const earnIncome: ActivityPlanner = earnIncomePlanner("pf2e");

/** SF2e's Earn Income (credits, Starfinder Player Core pg. 186). */
export const sf2eEarnIncome: ActivityPlanner = earnIncomePlanner("sf2e");

/* ---------------------------------------- Craft ---------------------------------------- */

interface CraftItemReading extends ItemReading {
  priceCopper?: number;
  pricePer?: number;
  traits?: string[];
}

function craftItem(input: { targets: (unknown | null)[] }): CraftItemReading | null {
  const item = input.targets[0] as CraftItemReading | null | undefined;
  return item && "hardness" in item ? item : null;
}

export const craft: ActivityPlanner = {
  activityIds: ["pf2e.craft"],
  fields: [
    { name: "item", kind: "uuid", labelKey: "PF2EAM.Field.craftItem", required: true },
    { name: "quantity", kind: "number", labelKey: "PF2EAM.Field.quantity", min: 1, max: 999, default: 1 },
    { name: "hasFormula", kind: "checkbox", labelKey: "PF2EAM.Field.hasFormula", default: false },
    { name: "accessApproved", kind: "checkbox", labelKey: "PF2EAM.Field.accessApproved", default: false },
  ],
  parseInputs(raw): ParsedInputs {
    const item = typeof raw.item === "string" ? raw.item.trim().replace(/^@UUID\[(.+)\](\{.*\})?$/, "$1") : "";
    const quantity = intIn(raw.quantity, 1, 999, 0);
    const problems: string[] = [];
    if (!isUuid(item)) problems.push("Enter the UUID of the item to craft (drag it from a compendium or the items directory).");
    if (quantity < 1) problems.push("Quantity must be a whole number from 1 to 999.");
    return { inputs: { quantity, hasFormula: raw.hasFormula === true, accessApproved: raw.accessApproved === true }, targetUuids: isUuid(item) ? [item] : [], durationSeconds: null, problems };
  },
  eligibility({ actor, targets, assignment }) {
    const item = craftItem({ targets });
    if (!item) return { problems: assignment.targetUuids.length ? ["The item to craft could not be read."] : [], warnings: [], gmDecisions: [] };
    const traits = item.traits ?? [];
    const requirements = craftRequirements({
      crafterLevel: actor?.level ?? 0,
      craftingRank: (actor?.skills.crafting?.rank ?? 0) as Rank,
      itemLevel: item.level,
      itemRarity: isRarity(item.rarity) ? item.rarity : "common",
      isAlchemical: traits.includes("alchemical"),
      isMagical: traits.includes("magical"),
      hasAlchemicalCrafting: actor?.feats.includes("alchemical-crafting") ?? false,
      hasMagicalCrafting: actor?.feats.includes("magical-crafting") ?? false,
      hasFormula: assignment.inputs.hasFormula === true,
      accessApproved: assignment.inputs.accessApproved === true,
    });
    return { problems: requirements.problems, warnings: [], gmDecisions: requirements.gmDecisions };
  },
  suggest({ targets }) {
    const item = craftItem({ targets });
    const dc = item ? levelBasedDC(Math.max(-1, Math.min(25, item.level)), isRarity(item.rarity) ? item.rarity : "common") : null;
    return { statistics: ["crafting"], dc, dcNote: item ? `Item level ${item.level}, ${item.rarity}` : "Set by the GM", secret: false };
  },
  actions({ assignment }) {
    const job = assignment.job;
    if (!isCraftJob(job)) return [{ id: "start", labelKey: "PF2EAM.Action.craftStart", needsCheck: false }];
    const actions = [];
    if (job.stage === "setup" && job.materialsPaidCopper >= job.materialsCopper && assignment.daysWorked >= job.setupDays) {
      actions.push({ id: "check", labelKey: "PF2EAM.Action.craftCheck", needsCheck: true });
    }
    if ((job.stage === "checked" || job.stage === "working") && job.remainingCopper > 0) actions.push({ id: "pay-remainder", labelKey: "PF2EAM.Action.craftPay", needsCheck: false });
    if (job.stage === "ready-to-deliver" && job.deliveredAt === null) actions.push({ id: "deliver", labelKey: "PF2EAM.Action.craftDeliver", needsCheck: false });
    return actions;
  },
  accrue(assignment, days) {
    const job = assignment.job;
    if (!isCraftJob(job) || !(job.stage === "checked" || job.stage === "working") || job.degree === null || job.degree < 2) return undefined;
    return applyExtraDays(job, days) as unknown as Record<string, unknown>;
  },
  // Extra days that bring the cost to nothing finish the item: it goes into the inventory at once.
  settle({ assignment, worldTime }) {
    const job = assignment.job;
    if (!isCraftJob(job) || job.stage !== "ready-to-deliver" || job.deliveredAt !== null) return null;
    return {
      steps: deliverySteps(job, assignment.actorUuid),
      job: markDelivered(job, worldTime) as unknown as Record<string, unknown>,
      summary: "The item is finished and added to the crafter's inventory.",
      closes: true,
    };
  },
  planAction(input, actionId) {
    const actorUuid = input.assignment.actorUuid;
    const job = input.assignment.job;
    if (actionId === "start") {
      if (isCraftJob(job)) return base(input, "Already started.", [], { keepOpen: true });
      const item = craftItem(input);
      const itemUuid = input.assignment.targetUuids[0];
      if (!item || !itemUuid || item.priceCopper === undefined) {
        return base(input, "The item could not be read.", [], { keepOpen: true, gmDecisions: ["The item's Price could not be read; craft it by hand."] });
      }
      const quantity = intIn(input.assignment.inputs.quantity, 1, 999, 1);
      const plan = craftPlan({
        unitPriceCopper: item.priceCopper,
        quantity,
        pricePer: item.pricePer ?? 1,
        itemLevel: item.level,
        itemRarity: isRarity(item.rarity) ? item.rarity : "common",
        hasFormula: input.assignment.inputs.hasFormula === true,
      });
      const started = newCraftJob({ itemUuid, quantity, plan });
      const steps = materialSteps(started, actorUuid);
      return base(input, `Started: ${formatCopper(plan.materialsCopper)} of materials, ${plan.setupDays} day${plan.setupDays === 1 ? "" : "s"} of setup.`, steps, {
        keepOpen: true,
        job: markMaterialsPaid(started, plan.materialsCopper) as unknown as Record<string, unknown>,
      });
    }
    if (!isCraftJob(job)) return base(input, "Start the project first.", [], { keepOpen: true });
    if (actionId === "check") {
      const rank = input.actor?.skills.crafting?.rank ?? 0;
      if (input.degree === null || !isTrainedRank(rank)) return base(input, "No result.", [], { keepOpen: true, gmDecisions: ["Craft needs a check by a character trained in Crafting."] });
      const checked = recordCraftCheck(job, { degree: input.degree, crafterLevel: Math.max(0, Math.min(20, input.actor?.level ?? 0)), craftingRank: rank });
      if (input.degree <= 1) {
        const steps = input.degree === 0 ? criticalFailureSteps(checked, actorUuid) : failureSteps(checked, actorUuid);
        return base(input, input.degree === 0 ? "Critical failure: some materials are ruined." : "Failure: the materials can be salvaged.", steps, { keepOpen: false, job: checked as unknown as Record<string, unknown> });
      }
      if (checked.stage === "ready-to-deliver") {
        // Nothing left to pay: the item is finished and handed over now.
        return base(input, `${DEGREE_LABELS[input.degree]}: the item is finished and added to the crafter's inventory.`, deliverySteps(checked, actorUuid), {
          keepOpen: false,
          job: markDelivered(checked, input.worldTime) as unknown as Record<string, unknown>,
        });
      }
      return base(input, `${DEGREE_LABELS[input.degree]}: ${formatCopper(checked.remainingCopper)} still to cover, reduced by ${formatCopper(checked.dailyReductionCopper)} per extra day.`, [], {
        keepOpen: true,
        job: checked as unknown as Record<string, unknown>,
      });
    }
    if (actionId === "pay-remainder") {
      // Paying the rest finishes the item; it is handed over in the same change, after the payment.
      const paid = markRemainderPaid(job, job.remainingCopper);
      const steps = [...payRemainderSteps(job, actorUuid), ...deliverySteps(paid, actorUuid)];
      return base(input, `Paid the remaining ${formatCopper(job.remainingCopper)}; the item is finished and added to the crafter's inventory.`, steps, {
        keepOpen: false,
        job: markDelivered(paid, input.worldTime) as unknown as Record<string, unknown>,
      });
    }
    if (actionId === "deliver") {
      const steps = deliverySteps(job, actorUuid);
      return base(input, "The item is finished.", steps, { keepOpen: false, job: markDelivered(job, input.worldTime) as unknown as Record<string, unknown> });
    }
    return base(input, "Nothing to do.", [], { keepOpen: true });
  },
  plan(input) {
    return base(input, "Use the project's own steps to work on it.", [], { keepOpen: true, gmDecisions: ["Craft is worked through its steps: start, setup days, the check, extra days or paying, delivery."] });
  },
};

/* ---------------------------------------- Smaller downtime activities ---------------------------------------- */

function degreeOf(input: PlanInput): Degree | null {
  return input.degree;
}

export const subsist: ActivityPlanner = {
  activityIds: ["pf2e.subsist"],
  suggest: () => ({ statistics: ["survival", "society"], dc: null, dcNote: "Set by the GM from the location", secret: false }),
  plan(input) {
    const degree = degreeOf(input);
    if (degree === null) return base(input, "Decided by the GM.", []);
    const result = subsistOutcome(degree, input.assignment.actorUuid);
    return base(input, result.summary, result.steps, { gmDecisions: result.gmDecisions });
  },
};

export const treatDisease: ActivityPlanner = {
  activityIds: ["pf2e.treat-disease"],
  fields: [{ name: "patient", kind: "member", labelKey: "PF2EAM.Field.patient", required: true }],
  parseInputs(raw): ParsedInputs {
    return { inputs: {}, targetUuids: isUuid(raw.patient) ? [raw.patient] : [], durationSeconds: null, problems: isUuid(raw.patient) ? [] : ["Choose a patient."] };
  },
  eligibility({ actor }) {
    const problems: string[] = [];
    if ((actor?.skills.medicine?.rank ?? 0) < 1) problems.push("The healer must be trained in Medicine.");
    if (!actor?.items.some((i) => (i.slug === "healers-toolkit" || i.slug === "healers-toolkit-expanded") && (i.equipped || i.held))) {
      problems.push("The healer must wear or hold a healer's toolkit.");
    }
    return { problems, warnings: [], gmDecisions: [] };
  },
  suggest: () => ({ statistics: ["medicine"], dc: null, dcNote: "The disease's DC", secret: false }),
  plan(input) {
    const degree = degreeOf(input);
    const patient = input.assignment.targetUuids[0];
    if (degree === null || !patient) return base(input, "Decided by the GM.", []);
    const result = treatDiseaseOutcome(degree, patient);
    return base(input, result.summary, result.steps, { gmDecisions: result.gmDecisions });
  },
};

export const createForgery: ActivityPlanner = {
  activityIds: ["pf2e.create-forgery"],
  suggest: () => ({ statistics: ["society"], dc: CREATE_FORGERY_DEFAULT_DC, dcNote: "DC 20; the GM may lower it by up to 4 when no specific handwriting is needed", secret: true }),
  plan(input) {
    const degree = degreeOf(input);
    const result = degree === null ? null : createForgeryOutcome(degree);
    // Always secret: the forger does not know how good the forgery is.
    return {
      outcome: { resolution: input.method, degree: null, secret: true, summary: "The forgery is finished." },
      steps: [],
      cooldowns: [],
      warnings: [],
      gmDecisions: result?.gmDecisions ?? [],
      keepOpen: false,
      secretNote: result?.gmSummary ?? "Decided by the GM.",
    };
  },
};

export const learnASpell: ActivityPlanner = {
  activityIds: ["pf2e.learn-a-spell"],
  fields: [
    {
      name: "spellRank",
      kind: "select",
      labelKey: "PF2EAM.Field.spellRank",
      default: "1",
      options: Array.from({ length: 10 }, (_, i) => ({ value: String(i + 1), labelKey: `PF2EAM.Field.spellRank-${i + 1}` })),
    },
  ],
  parseInputs(raw): ParsedInputs {
    const spellRank = intIn(raw.spellRank, 1, 10, 1);
    // 1 hour per spell rank (cantrips count as rank 1 for time and cost).
    return { inputs: { spellRank }, targetUuids: [], durationSeconds: spellRank * 3600, problems: [] };
  },
  suggest({ assignment }) {
    const row = learnASpellRow(intIn(assignment.inputs.spellRank, 1, 10, 1));
    return { statistics: ["arcana", "religion", "occultism", "nature"], dc: row.dc, dcNote: "Spell rank table; higher for uncommon or rare spells", secret: false };
  },
  plan(input) {
    const degree = degreeOf(input);
    if (degree === null) return base(input, "Decided by the GM.", []);
    const result = learnASpellOutcome({ degree, spellRank: intIn(input.assignment.inputs.spellRank, 1, 10, 1), actorUuid: input.assignment.actorUuid });
    return base(input, result.summary, result.steps, { gmDecisions: result.gmDecisions });
  },
};

export const longTermRest: ActivityPlanner = {
  activityIds: ["pf2e.long-term-rest"],
  plan(input) {
    const actor = input.actor;
    if (!actor?.hp || actor.conModifier === null) return base(input, "Rested.", [], { gmDecisions: ["Hit Points could not be read; apply the rest by hand."] });
    const amount = longTermRestHealing({ conModifier: actor.conModifier, level: actor.level });
    return base(input, `Rested: up to ${amount} Hit Points.`, [{ id: "rest", kind: "set-actor-hp", targetUuid: actor.uuid, label: `Restore ${amount} Hit Points`, params: { amount } }], {
      gmDecisions: ["Long-Term Rest restores Hit Points only. Other daily preparations use the system's own Rest for the Night."],
    });
  },
};

const RETRAINING_KINDS: RetrainingKind[] = ["feat", "skill-increase", "initial-skill", "class-feature"];

export const retraining: ActivityPlanner = {
  activityIds: ["pf2e.retraining"],
  fields: [
    { name: "kind", kind: "select", labelKey: "PF2EAM.Field.retrainKind", default: "feat", options: RETRAINING_KINDS.map((value) => ({ value, labelKey: `PF2EAM.Field.retrain-${value}` })) },
  ],
  parseInputs(raw): ParsedInputs {
    const kind = RETRAINING_KINDS.includes(raw.kind as RetrainingKind) ? (raw.kind as RetrainingKind) : "feat";
    return { inputs: { kind }, targetUuids: [], durationSeconds: null, problems: [] };
  },
  plan(input) {
    const kind = RETRAINING_KINDS.includes(input.assignment.inputs.kind as RetrainingKind) ? (input.assignment.inputs.kind as RetrainingKind) : "feat";
    const result = retrainingChecklist(kind, input.assignment.actorUuid);
    const days = result.days === null ? "a time the GM sets" : `${result.days} days`;
    return base(input, `Retraining finished (${days}).`, result.steps, { gmDecisions: result.gmDecisions });
  },
};

export const DOWNTIME_PLANNERS: readonly ActivityPlanner[] = [earnIncome, craft, subsist, treatDisease, createForgery, learnASpell, longTermRest, retraining];

/** SF2e's assisted activities (builtin.ts ASSISTED_SF2E). */
export const SF2E_PLANNERS: readonly ActivityPlanner[] = [sf2eEarnIncome];
