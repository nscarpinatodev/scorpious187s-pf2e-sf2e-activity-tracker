import type { StepPlan } from "../domain/resolution.ts";
import type { Degree } from "../domain/types.ts";
import { DomainError } from "../domain/types.ts";
import { isDegree, isUuid } from "../domain/validation.ts";
import { assertCopper, formatCopper, incomeFor, isTrainedRank, MAX_INCOME_ROW, type IncomeTable, type TrainedRank } from "./tables.ts";

/**
 * Earn Income (Player Core, Remaster; `packs/pf2e/actions/skill/earn-income.json`, document
 * `QyzlsLrqM0EEwd7j`, checked at tag pf2e-8.7.2).
 *
 * RAW: the GM picks a task level and secretly sets the DC; the character makes one check after the
 * first day of work, and every later day of the same job pays the same amount without a new roll.
 * So the rate is computed once, stored on the job, and days are accrued against it.
 *
 * Accrual and payment are kept apart on purpose: accruing days only grows a number in the job,
 * and coins are added by a single step for the unpaid balance. A balance that was paid is never
 * offered again, so paying cannot happen twice.
 *
 * The system's Earn Income dialog rolls the check but never pays coins, and its handling of
 * Experienced Professional is broader than RAW. Neither is reused here.
 *
 * SF2e (Starfinder Player Core pg. 186, `sf2e.actions` `QyzlsLrqM0EEwd7j`) has the same rule with its
 * own Income Earned table in credits (`SF2E_INCOME_BY_TASK_LEVEL`); a job records which table it
 * was worked out with.
 *
 * Average progress (GM Core "Average Progress", PF2e GM Core and Starfinder GM Core pg. 47): for a
 * long stretch of downtime the character works at one task level, and if the check fails they may
 * try again after a week (or a month, for downtime of years). A job started with `retryAfter` keeps
 * count of the days since its check and offers that retry once enough days have passed; it never
 * offers one after a success (a success is not rerolled for a critical success).
 */

/** Lowest and highest task level the book's table (and the system's level picker) offers. */
export const MIN_TASK_LEVEL = 0;
export const MAX_TASK_LEVEL = 20;

export interface EarnIncomeInput {
  taskLevel: number;
  rank: TrainedRank;
  degree: Degree;
  /**
   * True when the character has Experienced Professional. It never changes the result here: the
   * doubling depends on facts only the GM can confirm, so it becomes a GM decision.
   */
  hasExperiencedProfessional?: boolean;
  /** The system whose Income Earned table applies. Defaults to PF2e's. */
  table?: IncomeTable;
  /** Average progress: days after a failed check before it may be tried again (7 or 30); 0 for none. */
  retryAfter?: number;
}

export interface EarnIncomeRate {
  degree: Degree;
  /** Income table row the rate was read from. */
  rowLevel: number;
  dailyCopper: number;
  /** Reserved for inputs the tables cannot answer. Valid input never sets it today. */
  unsupported?: string;
  gmDecisions: string[];
}

function assertTaskLevel(taskLevel: unknown): number {
  if (typeof taskLevel !== "number" || !Number.isInteger(taskLevel) || taskLevel < MIN_TASK_LEVEL || taskLevel > MAX_TASK_LEVEL) {
    throw new RangeError(`Earn Income task levels run from ${MIN_TASK_LEVEL} to ${MAX_TASK_LEVEL}; got ${String(taskLevel)}.`);
  }
  return taskLevel;
}

function assertEarnRank(rank: unknown): TrainedRank {
  if (rank === 0) throw new RangeError("An untrained character cannot Earn Income with that skill.");
  if (!isTrainedRank(rank)) throw new RangeError("Proficiency rank must be 1 (trained) to 4 (legendary).");
  return rank;
}

function assertDegree(degree: unknown): Degree {
  if (!isDegree(degree)) throw new RangeError("Degree of success must be 0, 1, 2 or 3.");
  return degree;
}

/**
 * Daily income for one Earn Income check.
 *
 * - Critical success: the next row up (task level + 1), at the character's rank. Task level 20
 *   reads row 21, the book's "20 (critical success)" row.
 * - Success: the task level's row, at the character's rank.
 * - Failure: the task level's failure value. The GM will likely cut the job short.
 * - Critical failure: nothing. The character is fired and cannot continue this job.
 */
export function earnIncomeRate(input: EarnIncomeInput): EarnIncomeRate {
  const taskLevel = assertTaskLevel(input.taskLevel);
  const rank = assertEarnRank(input.rank);
  const degree = assertDegree(input.degree);
  const gmDecisions: string[] = [];
  let rowLevel = taskLevel;
  let dailyCopper: number;

  if (degree === 3) {
    rowLevel = Math.min(taskLevel + 1, MAX_INCOME_ROW);
    dailyCopper = incomeFor(rowLevel, rank, "success", input.table);
  } else if (degree === 2) {
    dailyCopper = incomeFor(rowLevel, rank, "success", input.table);
  } else if (degree === 1) {
    dailyCopper = incomeFor(rowLevel, rank, "failure", input.table);
    gmDecisions.push("The check failed. Decide whether the employer shortens the job.");
  } else {
    dailyCopper = 0;
    gmDecisions.push(
      "Critical failure: the character earns nothing, is fired at once and cannot continue this job. Decide whether their reputation suffers.",
    );
  }

  if (input.hasExperiencedProfessional === true) {
    if (degree === 1) {
      gmDecisions.push(
        "Experienced Professional was not applied. Double this failure income only if the check used a Lore skill at expert rank or better and was not a critical failure turned into a failure.",
      );
    } else if (degree === 0) {
      gmDecisions.push(
        "Experienced Professional: if the check used a Lore skill, a critical failure becomes a failure. Confirm whether the roll should have been adjusted; the failure income would not be doubled.",
      );
    }
  }

  return { degree, rowLevel, dailyCopper, gmDecisions };
}

/** A persisted Earn Income job. JSON values only, so it can live in an assignment's job data. */
export interface EarnIncomeJob {
  kind: "earn-income";
  taskLevel: number;
  rank: TrainedRank;
  degree: Degree;
  rowLevel: number;
  dailyCopper: number;
  /** Income earned over all days worked so far. */
  accruedCopper: number;
  /** Income already added to the character. Never more than `accruedCopper`. */
  paidCopper: number;
  /** True once the job is over; a critical failure ends it at once. */
  ended: boolean;
  /** The income table the rate came from. Missing on jobs started before 0.3.0: PF2e's. */
  table?: IncomeTable;
  /** Average progress: days after a failure before the check may be tried again; 0 or missing for none. */
  retryAfter?: number;
  /** Days worked since the job's last check. */
  daysSinceCheck?: number;
  /** The skill the job's check used, for the sound of the work. */
  statistic?: string;
}

/** Retry intervals the module offers for average progress: a week, or a month for downtime of years. */
export const RETRY_INTERVALS = [0, 7, 30] as const;

export function isRetryInterval(value: unknown): value is (typeof RETRY_INTERVALS)[number] {
  return value === 0 || value === 7 || value === 30;
}

/** Starts a job from its single check. A critical failure starts the job already ended. */
export function newJob(input: EarnIncomeInput): EarnIncomeJob {
  const rate = earnIncomeRate(input);
  return {
    kind: "earn-income",
    taskLevel: input.taskLevel,
    rank: input.rank,
    degree: rate.degree,
    rowLevel: rate.rowLevel,
    dailyCopper: rate.dailyCopper,
    accruedCopper: 0,
    paidCopper: 0,
    ended: rate.degree === 0,
    table: input.table ?? "pf2e",
    retryAfter: isRetryInterval(input.retryAfter) ? input.retryAfter : 0,
    daysSinceCheck: 0,
  };
}

/** True when an average-progress job's failed check may be tried again now. */
export function canRetry(job: EarnIncomeJob): boolean {
  const after = job.retryAfter ?? 0;
  return !job.ended && job.degree === 1 && after > 0 && (job.daysSinceCheck ?? 0) >= after;
}

/**
 * Tries a failed average-progress job's check again. The new result sets the rate from now on;
 * income already earned stays earned and owed. A critical failure ends the job. Refused when no
 * retry is due.
 */
export function retryJob(job: EarnIncomeJob, input: { degree: Degree; rank: TrainedRank }): EarnIncomeJob {
  if (!canRetry(job)) throw new DomainError("not-due", "This job's check cannot be tried again yet.");
  const rate = earnIncomeRate({ taskLevel: job.taskLevel, rank: input.rank, degree: input.degree, table: job.table ?? "pf2e" });
  return { ...job, rank: input.rank, degree: rate.degree, rowLevel: rate.rowLevel, dailyCopper: rate.dailyCopper, ended: rate.degree === 0, daysSinceCheck: 0 };
}

/**
 * Adds `days` days of income at the job's stored rate. No new check is made. An ended job earns
 * nothing more, and the job is returned unchanged (as a copy).
 */
export function accrueDays(job: EarnIncomeJob, days: number): EarnIncomeJob {
  if (!Number.isSafeInteger(days) || days <= 0) throw new RangeError("Days worked must be a positive whole number.");
  if (job.ended) return { ...job };
  const accruedCopper = job.accruedCopper + job.dailyCopper * days;
  return { ...job, accruedCopper: assertCopper(accruedCopper, "Accrued income"), daysSinceCheck: (job.daysSinceCheck ?? 0) + days };
}

/** Ends the job. Accrued income stays owed until it is paid. */
export function endJob(job: EarnIncomeJob): EarnIncomeJob {
  return { ...job, ended: true };
}

/** Income accrued but not yet paid. */
export function unpaidCopper(job: EarnIncomeJob): number {
  return Math.max(0, job.accruedCopper - job.paidCopper);
}

/**
 * The one step that pays the unpaid balance: an "add-coins" step for exactly `accrued - paid`.
 * Returns no steps when nothing is owed. Once the step is done, record it with `markPaid` so the
 * same balance is not offered again.
 */
export function payoutSteps(job: EarnIncomeJob, actorUuid: string, operationLabel: string): { steps: StepPlan[]; amountCopper: number } {
  if (!isUuid(actorUuid)) throw new DomainError("invalid-target", "The character to pay is malformed.");
  const amountCopper = unpaidCopper(job);
  if (amountCopper === 0) return { steps: [], amountCopper: 0 };
  const context = operationLabel.trim() ? ` (${operationLabel.trim()})` : "";
  return {
    amountCopper,
    steps: [
      {
        id: "earn-income-payout",
        kind: "add-coins",
        targetUuid: actorUuid,
        label: `Add ${formatCopper(amountCopper)} of Earn Income pay to the character${context}.`,
        params: { copper: amountCopper, reason: "earn-income" },
      },
    ],
  };
}

/** Records that `amountCopper` was paid. Refuses to pay more than is owed. */
export function markPaid(job: EarnIncomeJob, amountCopper: number): EarnIncomeJob {
  assertCopper(amountCopper, "The amount paid");
  if (amountCopper === 0) return { ...job };
  if (amountCopper > unpaidCopper(job)) throw new DomainError("overpayment", "That is more than the job still owes.");
  return { ...job, paidCopper: job.paidCopper + amountCopper };
}
