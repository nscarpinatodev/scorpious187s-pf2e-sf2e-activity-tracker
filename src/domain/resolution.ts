import { appendHistory } from "./ledger.ts";
import { applyProjectChanges, type ProjectCosts, type ProjectWork } from "./project-state.ts";
import { begin, finish, resumeTravelIfFree, touch, unchanged, type OperationResult } from "./operations.ts";
import { canTransition } from "./transitions.ts";
import type { Assignment, Degree, Operation, OperationContext, OperationStep, ResolutionVariant, StepKind, StepStatus, WorldState } from "./types.ts";
import { DomainError, STEP_KINDS } from "./types.ts";
import { isDegree, isJsonValue, isPlainObject, isUuid, sanitizeNote } from "./validation.ts";

/**
 * Resolving activities and applying their results.
 *
 * A resolution records how an activity turned out and, when there are document changes to make,
 * opens an Operation: a durable list of steps written BEFORE the first change is made. The
 * adapter then performs the steps one at a time and reports each result back here, so the ledger
 * always says which changes happened. An interrupted operation is reconciled by a GM, step by step;
 * nothing is ever retried without a GM asking for it.
 */

export interface StepPlan {
  id: string;
  kind: StepKind;
  targetUuid: string | null;
  label: string;
  params: Record<string, unknown>;
}

export interface OutcomeInput {
  resolution: ResolutionVariant;
  /** Must be null when `secret` is true: secret degrees are never written to public state. */
  degree: Degree | null;
  secret: boolean;
  /** Public, GM-approved text. */
  summary: string;
}

export interface CooldownInput {
  activityId: string;
  targetUuid: string;
  start: number;
  expires: number;
}

export interface ResolveCommand {
  rosterKey: string;
  assignmentId: string;
  expectedRevision: number;
  outcome: OutcomeInput;
  steps: readonly StepPlan[];
  cooldowns?: readonly CooldownInput[];
  /** Replaces the assignment's persisted job data (for example an Earn Income job's rate). */
  job?: Record<string, unknown>;
  /**
   * True for a check made during ongoing work (Search when called for, the Earn Income check at the
   * start of a job). The assignment stays open. False ends the assignment.
   */
  keepOpen?: boolean;
  /** Required to finish a timed task that is not yet due. Logged. */
  earlyReason?: string;
  /** Why the GM resolved despite unmet requirements. Logged with the resolution. */
  overrideReason?: string;
  /** A check on a custom project phase. Recorded in this same write. Never secret. */
  projectWork?: ProjectWork;
  /** A custom project phase's costs being charged. Recorded in this same write. */
  projectCosts?: ProjectCosts;
}

function validateOutcome(outcome: OutcomeInput): OutcomeInput {
  if (!["no-check", "manual", "rolled"].includes(outcome.resolution)) throw new DomainError("invalid-outcome", "Unknown resolution.");
  if (outcome.degree !== null && !isDegree(outcome.degree)) throw new DomainError("invalid-outcome", "Unknown degree of success.");
  if (outcome.secret && outcome.degree !== null) throw new DomainError("secret-leak", "A secret outcome cannot be stored publicly.");
  if (outcome.resolution === "no-check" && outcome.degree !== null) throw new DomainError("invalid-outcome", "A no-check outcome has no degree.");
  return { ...outcome, summary: sanitizeNote(outcome.summary, 500) };
}

export function validateSteps(steps: readonly StepPlan[]): OperationStep[] {
  if (steps.length > 50) throw new DomainError("invalid-steps", "Too many changes in one operation.");
  const seen = new Set<string>();
  return steps.map((step) => {
    if (typeof step.id !== "string" || !/^[a-z0-9-]{1,40}$/.test(step.id) || seen.has(step.id)) {
      throw new DomainError("invalid-steps", "Step IDs must be unique short slugs.");
    }
    seen.add(step.id);
    if (!(STEP_KINDS as readonly string[]).includes(step.kind)) throw new DomainError("invalid-steps", "Unknown step kind.");
    if (!(step.targetUuid === null || isUuid(step.targetUuid))) throw new DomainError("invalid-steps", "A step target is malformed.");
    if (!isPlainObject(step.params) || !isJsonValue(step.params)) throw new DomainError("invalid-steps", "Step parameters must be plain data.");
    return {
      id: step.id,
      kind: step.kind,
      targetUuid: step.targetUuid,
      label: sanitizeNote(step.label, 300),
      params: structuredClone(step.params),
      status: "pending" as StepStatus,
      error: null,
      completedAt: null,
    };
  });
}

function findAssignment(state: WorldState, rosterKey: string, assignmentId: string): Assignment {
  const assignment = state.rosterStates[rosterKey]?.assignments[assignmentId];
  if (!assignment) throw new DomainError("unknown-assignment", "That assignment no longer exists.");
  return assignment;
}

/** The cooldown active on a target for an activity at `now`, if any. */
export function activeCooldown(state: WorldState, activityId: string, targetUuid: string, now: number) {
  const cooldown = state.cooldowns[`${activityId}|${targetUuid}`];
  return cooldown && cooldown.expires > now ? cooldown : null;
}

/**
 * Records an outcome. With no steps, the assignment is finished at once. With steps, an operation
 * is opened in status "applying" and the assignment waits in "resolving" until every step is done.
 */
export function resolveAssignment(state: WorldState, command: ResolveCommand, ctx: OperationContext): OperationResult & { operationId: string | null } {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return { ...unchanged(state), operationId: null };
  const roster = draft.rosterStates[command.rosterKey];
  const assignment = findAssignment(draft, command.rosterKey, command.assignmentId);
  if (assignment.revision !== command.expectedRevision) throw new DomainError("stale-revision", "That assignment changed since this request was made.");
  if (assignment.operationId) {
    const existing = draft.operations[assignment.operationId];
    if (existing && (existing.status === "applying" || existing.status === "failed-partial")) {
      throw new DomainError("operation-in-progress", "Finish or reconcile this activity's earlier changes first.");
    }
  }
  const outcome = validateOutcome(command.outcome);
  const steps = validateSteps(command.steps);
  const keepOpen = command.keepOpen === true;

  const early = sanitizeNote(command.earlyReason ?? "");
  const override = sanitizeNote(command.overrideReason ?? "");
  if (override) assignment.overrideReason = override;
  if (!keepOpen) {
    if (assignment.lane === "task" && assignment.status === "active" && assignment.due !== null && !early) {
      throw new DomainError("not-due", "This task is not finished yet. Advance the clock, or give a reason to resolve it early.");
    }
    if (!["active", "due", "needs-adjudication", "failed-partial"].includes(assignment.status)) {
      throw new DomainError("invalid-transition", "This activity cannot be resolved from its current status.");
    }
  } else if (!["active", "due"].includes(assignment.status)) {
    throw new DomainError("invalid-transition", "Checks can only be recorded for work in progress.");
  }

  if (command.job !== undefined) {
    if (!isPlainObject(command.job) || !isJsonValue(command.job)) throw new DomainError("invalid-inputs", "Job data must be plain data.");
    assignment.job = structuredClone(command.job);
  }

  let projectSummary: ReturnType<typeof applyProjectChanges> = null;
  if (command.projectWork || command.projectCosts) {
    if (outcome.secret) throw new DomainError("secret-leak", "Project checks are public; they cannot be secret.");
    if (command.projectWork && command.projectWork.degree !== outcome.degree) throw new DomainError("invalid-outcome", "The project check does not match the outcome.");
    projectSummary = applyProjectChanges(draft, { work: command.projectWork, costs: command.projectCosts }, command.steps, ctx);
  }

  for (const cooldown of command.cooldowns ?? []) {
    if (!isUuid(cooldown.targetUuid) || !Number.isSafeInteger(cooldown.start) || !Number.isSafeInteger(cooldown.expires) || cooldown.expires < cooldown.start) {
      throw new DomainError("invalid-cooldown", "A cooldown is malformed.");
    }
    const key = `${cooldown.activityId}|${cooldown.targetUuid}`;
    draft.cooldowns[key] = { key, ...cooldown, operationId: steps.length > 0 ? ctx.operationId : null };
    appendHistory(draft, ctx, ctx.newId(), "cooldown-recorded", {
      rosterKey: command.rosterKey,
      actorUuid: cooldown.targetUuid,
      activityId: cooldown.activityId,
      assignmentId: assignment.id,
      reasonCode: String(cooldown.expires),
    });
  }

  let operationId: string | null = null;
  if (steps.length > 0) {
    operationId = ctx.operationId;
    const operation: Operation = {
      id: operationId,
      kind: keepOpen ? "check" : "resolve",
      rosterKey: command.rosterKey,
      assignmentId: assignment.id,
      status: "applying",
      summary: outcome.summary,
      steps,
      closesAssignment: !keepOpen,
      userId: ctx.userId,
      createdWorldTime: ctx.worldTime,
      updatedWorldTime: ctx.worldTime,
    };
    draft.operations[operationId] = operation;
    assignment.operationId = operationId;
  }

  const from = assignment.status;
  if (!keepOpen) {
    assignment.outcome = { ...outcome, operationId };
    if (steps.length > 0) {
      if (!canTransition(from, "resolving")) throw new DomainError("invalid-transition", "This activity cannot be resolved from its current status.");
      assignment.status = "resolving";
    } else {
      assignment.status = "resolved";
    }
  }
  touch(assignment, roster!, ctx);

  appendHistory(draft, ctx, ctx.operationId, keepOpen ? "check-recorded" : "resolved", {
    rosterKey: command.rosterKey,
    actorUuid: assignment.actorUuid,
    activityId: assignment.activityId,
    assignmentId: assignment.id,
    fromStatus: keepOpen ? null : from,
    toStatus: keepOpen ? null : assignment.status,
    resolution: outcome.resolution,
    degree: outcome.secret ? null : outcome.degree,
    reasonCode: override ? "override" : early ? "early" : null,
    note: [outcome.summary, early, override].filter(Boolean).join(" · "),
  });

  if (command.projectWork && projectSummary) {
    const project = draft.projects[command.projectWork.projectId]!.project;
    appendHistory(draft, ctx, ctx.newId(), projectSummary.projectCompleted ? "project-completed" : "project-progress", {
      rosterKey: command.rosterKey,
      actorUuid: assignment.actorUuid,
      activityId: assignment.activityId,
      assignmentId: assignment.id,
      degree: outcome.degree,
      reasonCode: project.id,
      note: `${project.name}: ${projectSummary.progressAdded >= 0 ? "+" : ""}${projectSummary.progressAdded}${projectSummary.phaseCompleted ? " (phase complete)" : ""}`,
    });
  }

  if (!keepOpen && assignment.status === "resolved" && assignment.lane === "task") resumeTravelIfFree(draft, roster!, assignment.actorUuid, ctx);
  return { ...finish(draft, assignment.id), operationId };
}

/**
 * Opens an operation that belongs to no single assignment (an encounter handoff, for example).
 * Same guarantees: written in full before the first change.
 */
export function openOperation(
  state: WorldState,
  command: { kind: string; rosterKey: string | null; summary: string; steps: readonly StepPlan[] },
  ctx: OperationContext,
): OperationResult & { operationId: string | null } {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return { ...unchanged(state), operationId: null };
  if (!/^[a-z0-9-]{1,60}$/.test(command.kind)) throw new DomainError("invalid-operation", "Operation kind is malformed.");
  const steps = validateSteps(command.steps);
  if (steps.length === 0) throw new DomainError("invalid-steps", "There is nothing to apply.");
  draft.operations[ctx.operationId] = {
    id: ctx.operationId,
    kind: command.kind,
    rosterKey: command.rosterKey,
    assignmentId: null,
    status: "applying",
    summary: sanitizeNote(command.summary, 500),
    steps,
    closesAssignment: false,
    userId: ctx.userId,
    createdWorldTime: ctx.worldTime,
    updatedWorldTime: ctx.worldTime,
  };
  appendHistory(draft, ctx, ctx.operationId, "operation-step", { rosterKey: command.rosterKey, reasonCode: "opened", note: sanitizeNote(command.summary, 500) });
  return { ...finish(draft), operationId: ctx.operationId };
}

export interface StepReport {
  operationId: string;
  stepId: string;
  status: Extract<StepStatus, "done" | "failed" | "uncertain">;
  error?: string | null;
}

/** Records what happened when the adapter performed one step. */
export function recordStep(state: WorldState, report: StepReport, ctx: OperationContext): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const operation = draft.operations[report.operationId];
  if (!operation) throw new DomainError("unknown-operation", "That operation no longer exists.");
  const step = operation.steps.find((s) => s.id === report.stepId);
  if (!step) throw new DomainError("unknown-step", "That step does not exist.");
  if (step.status !== "pending") throw new DomainError("step-not-pending", "That step was already handled.");
  step.status = report.status;
  step.error = report.status === "done" ? null : sanitizeNote(report.error ?? report.status, 200);
  step.completedAt = ctx.worldTime;
  operation.updatedWorldTime = ctx.worldTime;
  if (report.status !== "done") {
    appendHistory(draft, ctx, ctx.operationId, "operation-step", {
      rosterKey: operation.rosterKey,
      assignmentId: operation.assignmentId,
      reasonCode: report.status,
      note: `${step.label}${step.error ? ` · ${step.error}` : ""}`,
    });
  } else {
    // Keep the replay guard without flooding history: successful steps are recorded on the operation.
    appendHistory(draft, ctx, ctx.operationId, "operation-step", { rosterKey: operation.rosterKey, assignmentId: operation.assignmentId, reasonCode: "done", note: step.label });
  }
  return finish(draft, operation.assignmentId);
}

/**
 * Closes an operation once no step is pending. Every step done or skipped: the operation is applied
 * and its assignment resolved. Anything failed or uncertain: both wait in "failed-partial" for a GM.
 */
export function completeOperation(state: WorldState, command: { operationId: string }, ctx: OperationContext): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const operation = draft.operations[command.operationId];
  if (!operation) throw new DomainError("unknown-operation", "That operation no longer exists.");
  if (operation.steps.some((s) => s.status === "pending")) throw new DomainError("steps-pending", "Some changes have not been attempted yet.");
  const clean = operation.steps.every((s) => s.status === "done" || s.status === "skipped");
  const next = clean ? "applied" : "failed-partial";
  if (operation.status === next) return unchanged(state);
  operation.status = next;
  operation.updatedWorldTime = ctx.worldTime;

  const roster = operation.rosterKey ? draft.rosterStates[operation.rosterKey] : undefined;
  const assignment = roster && operation.assignmentId ? roster.assignments[operation.assignmentId] : undefined;
  if (assignment && roster && operation.closesAssignment) {
    const from = assignment.status;
    const to = clean ? "resolved" : "failed-partial";
    if (from !== to && canTransition(from, to)) {
      assignment.status = to;
      touch(assignment, roster, ctx);
      appendHistory(draft, ctx, ctx.newId(), "status-changed", {
        rosterKey: operation.rosterKey,
        actorUuid: assignment.actorUuid,
        activityId: assignment.activityId,
        assignmentId: assignment.id,
        fromStatus: from,
        toStatus: to,
      });
      if (to === "resolved" && assignment.lane === "task") resumeTravelIfFree(draft, roster, assignment.actorUuid, ctx);
    }
  }
  appendHistory(draft, ctx, ctx.operationId, "operation-reconciled", {
    rosterKey: operation.rosterKey,
    assignmentId: operation.assignmentId,
    reasonCode: next,
    note: operation.summary,
  });
  return finish(draft, operation.assignmentId);
}

export type ReconcileAction = "mark-done" | "skip" | "retry";

/**
 * GM decision on a failed or uncertain step after checking the document by hand:
 * it did happen (mark done), it should not happen (skip), or try it again (retry).
 */
export function reconcileStep(
  state: WorldState,
  command: { operationId: string; stepId: string; action: ReconcileAction; note?: string },
  ctx: OperationContext,
): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const operation = draft.operations[command.operationId];
  if (!operation) throw new DomainError("unknown-operation", "That operation no longer exists.");
  const step = operation.steps.find((s) => s.id === command.stepId);
  if (!step) throw new DomainError("unknown-step", "That step does not exist.");
  const manualPending = step.kind === "manual" && step.status === "pending";
  if (step.status !== "failed" && step.status !== "uncertain" && !manualPending) {
    throw new DomainError("step-not-failed", "Only failed, uncertain or manual steps need a decision.");
  }
  if (command.action === "retry") {
    if (step.kind === "manual") throw new DomainError("invalid-action", "A manual step is marked done or skipped, not retried.");
    step.status = "pending";
    step.error = null;
    step.completedAt = null;
    operation.status = "applying";
  } else {
    step.status = command.action === "mark-done" ? "done" : "skipped";
    step.completedAt = ctx.worldTime;
  }
  operation.updatedWorldTime = ctx.worldTime;
  const roster = operation.rosterKey ? draft.rosterStates[operation.rosterKey] : undefined;
  const assignment = roster && operation.assignmentId ? roster.assignments[operation.assignmentId] : undefined;
  if (command.action === "retry" && assignment && roster && assignment.status === "failed-partial") {
    assignment.status = "resolving";
    touch(assignment, roster, ctx);
  }
  appendHistory(draft, ctx, ctx.operationId, "operation-reconciled", {
    rosterKey: operation.rosterKey,
    assignmentId: operation.assignmentId,
    reasonCode: command.action,
    note: [step.label, sanitizeNote(command.note ?? "")].filter(Boolean).join(" · "),
  });
  return finish(draft, operation.assignmentId);
}

/** Pending steps of an operation, in order: what the adapter should do next. */
export function pendingSteps(state: WorldState, operationId: string): OperationStep[] {
  return (state.operations[operationId]?.steps ?? []).filter((s) => s.status === "pending" && s.kind !== "manual");
}

/** Operations a GM needs to look at: interrupted, failed, or waiting on a manual step. */
export function operationsNeedingAttention(state: WorldState): Operation[] {
  return Object.values(state.operations)
    .filter((op) => op.status === "failed-partial" || (op.status === "applying" && op.steps.some((s) => s.status !== "done" && s.status !== "skipped")))
    .sort((a, b) => a.createdWorldTime - b.createdWorldTime);
}
