import { LIMITS } from "../constants.ts";
import { appendHistory } from "./ledger.ts";
import { begin, finish, suspendTravel, touch, unchanged, type OperationResult } from "./operations.ts";
import type { Assignment, OperationContext, WorldState } from "./types.ts";
import { DomainError } from "./types.ts";
import { isCount } from "./validation.ts";

/**
 * World-clock handling. Pure: the adapter reads `game.time.worldTime` and passes it in.
 *
 * Rules:
 *  - Time only ever marks work as started or due. It never resolves anything, rolls anything or
 *    applies anything: an elapsed timer is not a success.
 *  - Every clock change is handled the same way whoever made it (this module, the system's
 *    world clock, another module, a macro).
 *  - Moving the clock backwards is recorded and warned about, never undone automatically.
 */

export interface ClockEvent {
  kind: "starts" | "due";
  at: number;
  rosterKey: string;
  assignmentId: string;
  actorUuid: string;
  activityId: string;
}

/** What advancing the clock by `seconds` from `now` would start and make due, in order. */
export function previewAdvance(state: WorldState, now: number, seconds: number): ClockEvent[] {
  const until = now + seconds;
  const events: ClockEvent[] = [];
  for (const [rosterKey, roster] of Object.entries(state.rosterStates)) {
    for (const a of Object.values(roster.assignments)) {
      const base = { rosterKey, assignmentId: a.id, actorUuid: a.actorUuid, activityId: a.activityId };
      if (a.status === "scheduled" && a.plannedStart !== null && a.plannedStart <= until) {
        events.push({ ...base, kind: "starts", at: Math.max(a.plannedStart, now) });
        if (a.durationSeconds !== null && a.plannedStart + a.durationSeconds <= until) {
          events.push({ ...base, kind: "due", at: a.plannedStart + a.durationSeconds });
        }
      } else if (a.status === "active" && a.due !== null && a.due <= until) {
        events.push({ ...base, kind: "due", at: Math.max(a.due, now) });
      }
    }
  }
  return events.sort((x, y) => x.at - y.at || (x.kind === y.kind ? 0 : x.kind === "starts" ? -1 : 1) || x.assignmentId.localeCompare(y.assignmentId));
}

/** The earliest world time after `now` at which something starts or becomes due, or null. */
export function nextClockEvent(state: WorldState, now: number): number | null {
  let next: number | null = null;
  for (const roster of Object.values(state.rosterStates)) {
    for (const a of Object.values(roster.assignments)) {
      const at = a.status === "scheduled" ? a.plannedStart : a.status === "active" ? a.due : null;
      if (at !== null && at > now && (next === null || at < next)) next = at;
    }
  }
  return next;
}

export function assertAdvance(seconds: unknown): number {
  if (!isCount(seconds) || seconds <= 0 || seconds > LIMITS.maxAdvanceSeconds) {
    throw new DomainError("invalid-advance", "Advance the clock by a positive whole number of seconds, at most one year.");
  }
  return seconds;
}

function startScheduled(draft: WorldState, rosterKey: string, a: Assignment, ctx: OperationContext): void {
  const roster = draft.rosterStates[rosterKey]!;
  a.status = "active";
  // Work starts at its planned time, not when the clock happened to be looked at.
  a.start = a.plannedStart;
  a.due = a.plannedStart !== null && a.durationSeconds !== null ? a.plannedStart + a.durationSeconds : null;
  touch(a, roster, ctx);
  appendHistory(draft, ctx, ctx.newId(), "became-active", {
    rosterKey,
    actorUuid: a.actorUuid,
    activityId: a.activityId,
    assignmentId: a.id,
    fromStatus: "scheduled",
    toStatus: "active",
  });
  if (a.lane === "task") suspendTravel(draft, roster, a.actorUuid, a.id, ctx);
}

function markDue(draft: WorldState, rosterKey: string, a: Assignment, ctx: OperationContext): void {
  const roster = draft.rosterStates[rosterKey]!;
  a.status = "due";
  touch(a, roster, ctx);
  appendHistory(draft, ctx, ctx.newId(), "became-due", {
    rosterKey,
    actorUuid: a.actorUuid,
    activityId: a.activityId,
    assignmentId: a.id,
    fromStatus: "active",
    toStatus: "due",
  });
}

/**
 * Brings state in line with the world clock (`ctx.worldTime`). Run by the single active GM after
 * any clock change. Idempotent: running it twice at the same time changes nothing the second time.
 */
export function syncClock(state: WorldState, ctx: OperationContext): OperationResult & { rewoundBy: number } {
  const now = ctx.worldTime;
  const last = state.lastWorldTime;
  if (last === now) return { ...unchanged(state), rewoundBy: 0 };
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return { ...unchanged(state), rewoundBy: 0 };

  // Writes only when something changes. lastWorldTime is therefore the clock at the last write;
  // every event recorded happened at or before it, so a rewind to or past it loses nothing.
  let changed = false;
  let rewoundBy = 0;
  if (last !== null && now < last) {
    changed = true;
    rewoundBy = last - now;
    appendHistory(draft, ctx, ctx.operationId, "clock-rewound", { reasonCode: "rewind", note: String(rewoundBy) });
  } else {
    // Process events one at a time in time order, so a queued task can start and become due within
    // one jump. Every pass moves one assignment forward (scheduled → active → due), so this ends.
    type Candidate = { at: number; rosterKey: string; a: Assignment; kind: "starts" | "due" };
    for (;;) {
      let first = null as Candidate | null;
      for (const [rosterKey, roster] of Object.entries(draft.rosterStates)) {
        for (const a of Object.values(roster.assignments)) {
          let candidate = null as Candidate | null;
          if (a.status === "scheduled" && a.plannedStart !== null && a.plannedStart <= now) candidate = { at: a.plannedStart, rosterKey, a, kind: "starts" };
          else if (a.status === "active" && a.due !== null && a.due <= now) candidate = { at: a.due, rosterKey, a, kind: "due" };
          if (candidate && (!first || candidate.at < first.at || (candidate.at === first.at && candidate.a.id < first.a.id))) first = candidate;
        }
      }
      if (!first) break;
      changed = true;
      if (first.kind === "starts") startScheduled(draft, first.rosterKey, first.a, ctx);
      else markDue(draft, first.rosterKey, first.a, ctx);
    }
  }
  // Expired cooldowns are no longer needed.
  for (const [key, cooldown] of Object.entries(draft.cooldowns)) {
    if (cooldown.expires <= now) {
      delete draft.cooldowns[key];
      changed = true;
    }
  }
  if (!changed) return { ...unchanged(state), rewoundBy: 0 };
  draft.lastWorldTime = now;
  return { ...finish(draft), rewoundBy };
}
