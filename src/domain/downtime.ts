import { LIMITS } from "../constants.ts";
import { appendHistory } from "./ledger.ts";
import { begin, currentAssignment, finish, rosterStateFor, touch, unchanged, type OperationResult } from "./operations.ts";
import type { Assignment, DowntimeBudget, OperationContext, WorldState } from "./types.ts";
import { DomainError } from "./types.ts";
import { isCount, isJsonValue, isPlainObject, isUuid } from "./validation.ts";

/**
 * Downtime days. Each actor has their own budget: granting seven days to four characters gives
 * each of them seven days, not twenty-eight between them. Granting and spending days never moves
 * the world clock; advancing the clock is a separate, explicit operation.
 */

export function assertDays(days: unknown): number {
  if (!isCount(days) || days <= 0 || days > LIMITS.maxDowntimeDays) {
    throw new DomainError("invalid-days", "Use a positive whole number of days, at most 365.");
  }
  return days;
}

export function budgetOf(state: WorldState, rosterKey: string, actorUuid: string): DowntimeBudget {
  return state.rosterStates[rosterKey]?.downtime[actorUuid] ?? { granted: 0, spent: 0 };
}

export function remainingDays(state: WorldState, rosterKey: string, actorUuid: string): number {
  const budget = budgetOf(state, rosterKey, actorUuid);
  return budget.granted - budget.spent;
}

export interface GrantCommand {
  rosterKey: string;
  /** Actors to grant to; must all be roster members as read by the GM's client. */
  actorUuids: readonly string[];
  memberUuids: readonly string[];
  days: number;
  note?: string;
}

/** Gives each listed actor `days` more downtime days. */
export function grantDowntime(state: WorldState, command: GrantCommand, ctx: OperationContext): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const days = assertDays(command.days);
  if (command.actorUuids.length === 0) throw new DomainError("no-actors", "Choose at least one character.");
  const roster = rosterStateFor(draft, command.rosterKey);
  for (const actorUuid of new Set(command.actorUuids)) {
    if (!isUuid(actorUuid) || !command.memberUuids.includes(actorUuid)) throw new DomainError("not-a-member", "That actor is not a member of this roster.");
    const budget = (roster.downtime[actorUuid] ??= { granted: 0, spent: 0 });
    budget.granted += days;
    appendHistory(draft, ctx, ctx.newId(), "downtime-granted", {
      rosterKey: command.rosterKey,
      actorUuid,
      reasonCode: String(days),
      note: command.note ?? "",
    });
  }
  roster.revision += 1;
  return finish(draft);
}

export interface WorkedDays {
  rosterKey: string;
  assignmentId: string;
  actorUuid: string;
  activityId: string;
  /** Days spent in this operation. */
  days: number;
  /** Total days worked on the assignment, including these. */
  totalDays: number;
}

export interface SpendCommand {
  rosterKey: string;
  /** Spend at most this many days per actor. */
  days: number;
  /** Limit to these actors; all members with a downtime activity when omitted. */
  actorUuids?: readonly string[];
  /** Pure: the activity rules' new job data after the days are worked, in the same state write. */
  accrue?: (assignment: Assignment, days: number) => Record<string, unknown> | undefined;
}

/**
 * Spends up to `days` of each actor's remaining budget on their current downtime activity.
 * Actors without one, or without days left, spend nothing. Never overbooks or goes negative.
 * Returns what was worked, so the activity's rules can account for it.
 */
export function spendDowntime(state: WorldState, command: SpendCommand, ctx: OperationContext): OperationResult & { worked: WorkedDays[] } {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return { ...unchanged(state), worked: [] };
  const days = assertDays(command.days);
  const roster = rosterStateFor(draft, command.rosterKey);
  const filter = command.actorUuids ? new Set(command.actorUuids) : null;
  const worked: WorkedDays[] = [];
  for (const [actorUuid, budget] of Object.entries(roster.downtime)) {
    if (filter && !filter.has(actorUuid)) continue;
    const assignment = currentAssignment(draft, command.rosterKey, actorUuid, "downtime");
    if (!assignment || assignment.status !== "active") continue;
    const spend = Math.min(days, budget.granted - budget.spent);
    if (spend <= 0) continue;
    budget.spent += spend;
    const job = command.accrue?.(assignment, spend);
    if (job !== undefined) {
      if (!isPlainObject(job) || !isJsonValue(job)) throw new DomainError("invalid-inputs", "Job data must be plain data.");
      assignment.job = structuredClone(job);
    }
    assignment.daysWorked += spend;
    touch(assignment, roster, ctx);
    worked.push({ rosterKey: command.rosterKey, assignmentId: assignment.id, actorUuid, activityId: assignment.activityId, days: spend, totalDays: assignment.daysWorked });
    appendHistory(draft, ctx, ctx.newId(), "downtime-spent", {
      rosterKey: command.rosterKey,
      actorUuid,
      activityId: assignment.activityId,
      assignmentId: assignment.id,
      reasonCode: String(spend),
    });
  }
  if (worked.length === 0) return { ...unchanged(state), worked };
  // Record the operation itself so a replay is recognised.
  appendHistory(draft, ctx, ctx.operationId, "downtime-spent", { rosterKey: command.rosterKey, reasonCode: String(days), note: "batch" });
  return { ...finish(draft), worked };
}
