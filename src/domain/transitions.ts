import type { AssignmentStatus } from "./types.ts";
import { DomainError } from "./types.ts";

/**
 * Allowed status transitions.
 *
 * proposed → scheduled → active → due → resolving → resolved / needs-adjudication / failed-partial,
 * with pause and cancel where legal. Terminal states have no exits.
 *
 * `active → resolved` exists for track-only assignments, which have no timer and no check:
 * the GM simply marks them finished.
 */
const TRANSITIONS: Readonly<Record<AssignmentStatus, readonly AssignmentStatus[]>> = {
  proposed: ["scheduled", "active", "cancelled"],
  scheduled: ["active", "paused", "cancelled"],
  active: ["paused", "due", "resolving", "resolved", "cancelled"],
  paused: ["active", "cancelled"],
  due: ["resolving", "needs-adjudication", "cancelled"],
  resolving: ["resolved", "needs-adjudication", "failed-partial"],
  "needs-adjudication": ["resolved", "cancelled"],
  "failed-partial": ["resolving", "needs-adjudication", "resolved"],
  resolved: [],
  cancelled: [],
};

const TERMINAL: ReadonlySet<AssignmentStatus> = new Set(["resolved", "cancelled"]);

/** Statuses in which an assignment still occupies the actor. */
const OCCUPYING: ReadonlySet<AssignmentStatus> = new Set([
  "scheduled",
  "active",
  "paused",
  "due",
  "resolving",
  "needs-adjudication",
  "failed-partial",
]);

export function canTransition(from: AssignmentStatus, to: AssignmentStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: AssignmentStatus, to: AssignmentStatus): void {
  if (!canTransition(from, to)) {
    throw new DomainError("invalid-transition", `Cannot change status from "${from}" to "${to}".`);
  }
}

export function isTerminal(status: AssignmentStatus): boolean {
  return TERMINAL.has(status);
}

export function isOccupying(status: AssignmentStatus): boolean {
  return OCCUPYING.has(status);
}

export function allowedTransitions(from: AssignmentStatus): readonly AssignmentStatus[] {
  return TRANSITIONS[from];
}
