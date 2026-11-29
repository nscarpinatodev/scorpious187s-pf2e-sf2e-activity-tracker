import { appendHistory } from "./ledger.ts";
import { formatMoney } from "./money.ts";
import { begin, finish, unchanged, type OperationResult } from "./operations.ts";
import { validateSteps } from "./resolution.ts";
import { DomainError, type OperationContext, type WorldState } from "./types.ts";
import { isUuid } from "./validation.ts";

/**
 * A character's life between adventures: their standard of living (what each downtime day costs)
 * and how far they are towards their next downtime event. Public world state, keyed by actor UUID.
 *
 * Both are counted when downtime days pass (Work days, or running a downtime calendar), in the same
 * world-state write that opens the operation charging the cost, so a charge is made exactly once.
 */

export const STANDARDS = ["subsistence", "comfortable", "fine", "extravagant"] as const;
export type Standard = (typeof STANDARDS)[number];

export function isStandard(value: unknown): value is Standard {
  return typeof value === "string" && (STANDARDS as readonly string[]).includes(value);
}

export interface LivingRecord {
  /** Null when the GM does not track this character's cost of living. */
  standard: Standard | null;
  /** Sevenths of the currency's smallest unit owed and not yet charged (0..6). */
  carry: number;
  /** Downtime days since this character's last downtime event. */
  eventDays: number;
}

export function emptyLiving(): LivingRecord {
  return { standard: null, carry: 0, eventDays: 0 };
}

/** Sets (or clears, with null) a character's standard of living. Any carried part-day is dropped. */
export function setStandard(state: WorldState, command: { actorUuid: string; standard: Standard | null }, ctx: OperationContext): OperationResult {
  if (!isUuid(command.actorUuid)) throw new DomainError("invalid-target", "The character is malformed.");
  if (command.standard !== null && !isStandard(command.standard)) throw new DomainError("invalid-standard", "Unknown standard of living.");
  const current = state.living[command.actorUuid] ?? emptyLiving();
  if (current.standard === command.standard) return unchanged(state);
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  draft.living[command.actorUuid] = { ...current, standard: command.standard, carry: 0 };
  appendHistory(draft, ctx, ctx.operationId, "living-set", { actorUuid: command.actorUuid, reasonCode: command.standard ?? "none" });
  return finish(draft);
}

export interface DaysLived {
  actorUuid: string;
  /** Downtime days that passed for the character. */
  days: number;
  /** Of those, days that cost nothing (spent on Subsist). */
  freeDays: number;
}

export interface LivingCharge {
  actorUuid: string;
  standard: Standard;
  days: number;
  copper: number;
  operationId: string;
}

export interface EventsDue {
  actorUuid: string;
  /** How many events are due: one for every `every` downtime days. */
  count: number;
}

/**
 * Counts downtime days that passed: charges each tracked character's cost of living (an operation
 * with one "remove-coins" step) and works out the downtime events that are due. `weekly(standard)` is
 * the system's weekly cost; `unit` is the currency's smallest unit; `chargeDays` is the rules'
 * charging function (rules/cost-of-living.ts). `eventsEvery` is days per event, 0 for none.
 */
export function recordDaysLived(
  state: WorldState,
  command: {
    rosterKey: string;
    lived: readonly DaysLived[];
    weekly: (standard: Standard) => number;
    unit: number;
    chargeDays: (weekly: number, days: number, carry: number, unit: number) => { charge: number; carry: number };
    eventsEvery: number;
    label: string;
  },
  ctx: OperationContext,
): OperationResult & { charges: LivingCharge[]; events: EventsDue[] } {
  const lived = command.lived.filter((l) => isUuid(l.actorUuid) && Number.isSafeInteger(l.days) && l.days > 0);
  const every = Number.isSafeInteger(command.eventsEvery) && command.eventsEvery > 0 ? command.eventsEvery : 0;
  if (lived.length === 0 || (every === 0 && lived.every((l) => !state.living[l.actorUuid]?.standard))) return { ...unchanged(state), charges: [], events: [] };
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return { ...unchanged(state), charges: [], events: [] };
  const charges: LivingCharge[] = [];
  const events: EventsDue[] = [];
  for (const entry of lived) {
    const record = { ...(draft.living[entry.actorUuid] ?? emptyLiving()) };
    if (record.standard) {
      const paidDays = Math.max(0, entry.days - Math.max(0, Math.min(entry.days, entry.freeDays)));
      const { charge, carry } = command.chargeDays(command.weekly(record.standard), paidDays, record.carry, command.unit);
      record.carry = carry;
      if (charge > 0) {
        const operationId = ctx.newId();
        draft.operations[operationId] = {
          id: operationId,
          kind: "cost-of-living",
          rosterKey: command.rosterKey,
          assignmentId: null,
          status: "applying",
          summary: `Cost of living (${command.label})`,
          steps: validateSteps([
            {
              id: "living",
              kind: "remove-coins",
              targetUuid: entry.actorUuid,
              label: `Remove ${formatMoney(charge)} for ${paidDays} day${paidDays === 1 ? "" : "s"} of living (${record.standard}).`,
              params: { copper: charge, reason: "cost-of-living" },
            },
          ]),
          closesAssignment: false,
          userId: ctx.userId,
          createdWorldTime: ctx.worldTime,
          updatedWorldTime: ctx.worldTime,
        };
        charges.push({ actorUuid: entry.actorUuid, standard: record.standard, days: paidDays, copper: charge, operationId });
      }
    }
    if (every > 0) {
      const total = record.eventDays + entry.days;
      const count = Math.floor(total / every);
      record.eventDays = total % every;
      if (count > 0) events.push({ actorUuid: entry.actorUuid, count });
    }
    // Only characters with something to remember get a record.
    const before = draft.living[entry.actorUuid];
    if (before || record.standard !== null || record.eventDays > 0) draft.living[entry.actorUuid] = record;
  }
  const note = [
    ...charges.map((c) => `${formatMoney(c.copper)} living`),
    ...events.map((e) => `${e.count} event${e.count === 1 ? "" : "s"}`),
  ].join(", ");
  appendHistory(draft, ctx, ctx.operationId, "living-charged", { rosterKey: command.rosterKey, note: note || "days lived" });
  return { ...finish(draft), charges, events };
}
