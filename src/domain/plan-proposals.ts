import type { DowntimePlan } from "./plans.ts";
import { isId, isJsonValue, isPlainObject, isWorldTime } from "./validation.ts";

/**
 * A player's proposed days for their own character on the party's downtime calendar.
 *
 * Written by the player onto an actor they own (the server enforces ownership, as for activity
 * proposals: see adapters/authority.ts). Everything in it is untrusted: the GM's client parses it
 * strictly here and validates each new task's inputs with the activity's own rules on acceptance.
 * Which character it is for is the actor it sits on, never a value inside it.
 */

export const CALENDAR_PROPOSAL_SCHEMA = 1;

export interface CalendarProposal {
  schema: number;
  id: string;
  /** The calendar the player planned against. A proposal for an older calendar is refused. */
  planId: string;
  /** One entry per day: an existing task's ID, a key of `tasks`, or null for a free day. */
  days: (string | null)[];
  /** New tasks, keyed `n1`, `n2`...: an activity and the raw values of its form. */
  tasks: Record<string, { activityId: string; values: Record<string, unknown> }>;
  createdWorldTime: number;
}

export type CalendarProposalParse = { ok: true; proposal: CalendarProposal; problem?: undefined } | { ok: false; problem: string; proposal?: undefined };

const KEYS: ReadonlySet<string> = new Set(["schema", "id", "planId", "days", "tasks", "createdWorldTime"]);
const TASK_KEY = /^n([1-9]|1[0-9]|20)$/;

/** Strict: unknown keys, stale calendars, unknown activities and malformed values are refused. */
export function parseCalendarProposal(raw: unknown, plan: DowntimePlan, allowed: ReadonlySet<string>): CalendarProposalParse {
  if (!isPlainObject(raw)) return { ok: false, problem: "malformed" };
  if (Object.keys(raw).some((k) => !KEYS.has(k))) return { ok: false, problem: "malformed" };
  if (raw.schema !== CALENDAR_PROPOSAL_SCHEMA) return { ok: false, problem: "schema" };
  if (!isId(raw.id) || !isId(raw.planId) || !isWorldTime(raw.createdWorldTime)) return { ok: false, problem: "malformed" };
  if (raw.planId !== plan.id) return { ok: false, problem: "stale" };
  if (plan.status !== "planning") return { ok: false, problem: "closed" };
  if (!isPlainObject(raw.tasks) || !isJsonValue(raw.tasks)) return { ok: false, problem: "malformed" };
  const tasks: CalendarProposal["tasks"] = {};
  for (const [key, value] of Object.entries(raw.tasks)) {
    if (!TASK_KEY.test(key) || !isPlainObject(value) || typeof value.activityId !== "string" || !isPlainObject(value.values)) return { ok: false, problem: "malformed" };
    if (!allowed.has(value.activityId)) return { ok: false, problem: "activity" };
    const values: Record<string, unknown> = {};
    for (const [field, v] of Object.entries(value.values)) {
      if (!/^[a-zA-Z]{1,30}$/.test(field)) return { ok: false, problem: "malformed" };
      if (!(typeof v === "string" ? v.length <= 300 : typeof v === "number" ? Number.isFinite(v) : typeof v === "boolean")) return { ok: false, problem: "malformed" };
      values[field] = v;
    }
    tasks[key] = { activityId: value.activityId, values };
  }
  if (!Array.isArray(raw.days) || raw.days.length !== plan.days) return { ok: false, problem: "stale" };
  const days: (string | null)[] = [];
  for (const day of raw.days) {
    if (day === null) days.push(null);
    else if (typeof day === "string" && (Object.hasOwn(tasks, day) || (isId(day) && day.length <= 16))) days.push(day);
    else return { ok: false, problem: "malformed" };
  }
  return { ok: true, proposal: { schema: CALENDAR_PROPOSAL_SCHEMA, id: raw.id, planId: raw.planId, days, tasks, createdWorldTime: raw.createdWorldTime } };
}
