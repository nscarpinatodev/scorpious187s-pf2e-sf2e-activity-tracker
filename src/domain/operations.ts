import { LIMITS } from "../constants.ts";
import { appendHistory, hasOperation } from "./ledger.ts";
import type { ActivityRegistry } from "./registry.ts";
import { assertTransition, isOccupying, isTerminal } from "./transitions.ts";
import type {
  ActivityDefinition,
  Assignment,
  AssignmentStatus,
  CustomRoster,
  Lane,
  OperationContext,
  ProposalPayload,
  ResolutionVariant,
  RosterState,
  WorldState,
} from "./types.ts";
import { DomainError } from "./types.ts";
import { isCount, isId, isJsonValue, isPlainObject, isRosterKey, isUuid, parseProposal, sanitizeNote } from "./validation.ts";

/**
 * Pure state operations. Each takes the current state and returns a new one; the input is never
 * mutated. Nothing here reads the clock, generates randomness or touches a document: world time,
 * IDs and the acting user arrive through OperationContext, supplied by the GM's own client.
 */

export interface OperationResult {
  state: WorldState;
  /** False when the operation was a suppressed replay and nothing changed. */
  changed: boolean;
  assignmentId: string | null;
}

/** Starts an operation on a private copy of the state, or reports a replay. */
export function begin(state: WorldState, ctx: OperationContext): { draft: WorldState; duplicate: boolean } {
  if (!isId(ctx.operationId)) throw new DomainError("invalid-operation", "Operation ID is malformed.");
  if (!Number.isSafeInteger(ctx.worldTime)) throw new DomainError("invalid-operation", "World time is not a whole number.");
  if (hasOperation(state, ctx.operationId)) return { draft: state, duplicate: true };
  return { draft: structuredClone(state), duplicate: false };
}

export function unchanged(state: WorldState): OperationResult {
  return { state, changed: false, assignmentId: null };
}

export function finish(draft: WorldState, assignmentId: string | null = null): OperationResult {
  for (const roster of Object.values(draft.rosterStates)) pruneFinished(roster);
  pruneOperations(draft);
  draft.revision += 1;
  return { state: draft, changed: true, assignmentId };
}

export function rosterStateFor(draft: WorldState, rosterKey: string): RosterState {
  if (!isRosterKey(rosterKey)) throw new DomainError("invalid-roster", "Roster key is malformed.");
  if (rosterKey.startsWith("roster:") && !draft.rosters[rosterKey.slice("roster:".length)]) {
    throw new DomainError("unknown-roster", "That roster no longer exists.");
  }
  let roster = draft.rosterStates[rosterKey];
  if (!roster) {
    roster = { rosterKey, revision: 0, assignments: {}, downtime: {} };
    draft.rosterStates[rosterKey] = roster;
  }
  return roster;
}

/** Drops the oldest finished assignments beyond the per-roster cap. History keeps the record. */
function pruneFinished(roster: RosterState): void {
  const finished = Object.values(roster.assignments)
    .filter((a) => isTerminal(a.status))
    .sort((a, b) => a.updatedWorldTime - b.updatedWorldTime || a.id.localeCompare(b.id));
  const excess = finished.length - LIMITS.finishedAssignmentsPerRoster;
  for (let i = 0; i < excess; i++) {
    const assignment = finished[i];
    if (assignment) delete roster.assignments[assignment.id];
  }
}

/** Drops the oldest finished operations beyond the cap. Unfinished ones are always kept. */
function pruneOperations(draft: WorldState): void {
  const finished = Object.values(draft.operations)
    .filter((op) => op.status === "applied" || op.status === "cancelled")
    .sort((a, b) => a.updatedWorldTime - b.updatedWorldTime || a.id.localeCompare(b.id));
  const excess = finished.length - LIMITS.finishedOperations;
  for (let i = 0; i < excess; i++) {
    const op = finished[i];
    if (op) delete draft.operations[op.id];
  }
}

/** Which lane an activity occupies. */
export function laneOf(definition: Pick<ActivityDefinition, "mode" | "kind">): Lane {
  if (definition.mode === "downtime") return "downtime";
  return definition.kind === "timed" ? "task" : "travel";
}

/** All unfinished assignments of one actor in one lane, oldest first. */
export function laneAssignments(state: WorldState, rosterKey: string, actorUuid: string, lane: Lane): Assignment[] {
  const roster = state.rosterStates[rosterKey];
  if (!roster) return [];
  return Object.values(roster.assignments)
    .filter((a) => a.actorUuid === actorUuid && a.lane === lane && isOccupying(a.status))
    .sort((a, b) => (a.plannedStart ?? a.createdWorldTime) - (b.plannedStart ?? b.createdWorldTime) || a.id.localeCompare(b.id));
}

/**
 * The assignment an actor is working on now in one lane: the first unfinished one that is not
 * waiting in a queue. Null when the lane is free (or holds only queued work).
 */
export function currentAssignment(state: WorldState, rosterKey: string, actorUuid: string, lane: Lane): Assignment | null {
  return laneAssignments(state, rosterKey, actorUuid, lane).find((a) => a.status !== "scheduled") ?? null;
}

/** Identifies the assignment a request was based on. A revision alone is not enough: see isCurrent. */
export interface AssignmentBase {
  assignmentId: string | null;
  revision: number | null;
}

/**
 * True when `base` still describes the actor's current assignment. Compares the ID as well as the
 * revision, because a replacement assignment starts again at revision 0.
 */
export function isCurrent(current: Assignment | null, base: AssignmentBase): boolean {
  return (current?.id ?? null) === base.assignmentId && (current?.revision ?? null) === base.revision;
}

export function touch(assignment: Assignment, roster: RosterState, ctx: OperationContext): void {
  assignment.revision += 1;
  assignment.updatedWorldTime = ctx.worldTime;
  roster.revision += 1;
}

/** End of the last piece of work in a lane, or null if any of it has no known end. */
export function laneEnd(assignments: readonly Assignment[], now: number): number | null {
  let end = now;
  for (const a of assignments) {
    if (a.status === "scheduled") {
      if (a.plannedStart === null || a.durationSeconds === null) return null;
      end = Math.max(end, a.plannedStart + a.durationSeconds);
    } else if (a.status === "paused") {
      return null;
    } else {
      if (a.due === null) return null;
      end = Math.max(end, a.due);
    }
  }
  return end;
}

/** Pauses the actor's running travel activity because a task started. */
export function suspendTravel(draft: WorldState, roster: RosterState, actorUuid: string, taskId: string, ctx: OperationContext): void {
  const travel = currentAssignment(draft, roster.rosterKey, actorUuid, "travel");
  if (!travel || travel.status !== "active") return;
  travel.status = "paused";
  travel.suspendedBy = taskId;
  touch(travel, roster, ctx);
  appendHistory(draft, ctx, ctx.newId(), "suspended", {
    rosterKey: roster.rosterKey,
    actorUuid,
    activityId: travel.activityId,
    assignmentId: travel.id,
    fromStatus: "active",
    toStatus: "paused",
    reasonCode: "task-started",
  });
}

/** Resumes travel suspended by a task once the actor has no task in progress. */
export function resumeTravelIfFree(draft: WorldState, roster: RosterState, actorUuid: string, ctx: OperationContext): void {
  const busy = laneAssignments(draft, roster.rosterKey, actorUuid, "task").some((a) => a.status !== "scheduled");
  if (busy) return;
  for (const travel of Object.values(roster.assignments)) {
    if (travel.actorUuid !== actorUuid || travel.lane !== "travel" || travel.status !== "paused" || !travel.suspendedBy) continue;
    travel.status = "active";
    travel.suspendedBy = null;
    touch(travel, roster, ctx);
    appendHistory(draft, ctx, ctx.newId(), "resumed", {
      rosterKey: roster.rosterKey,
      actorUuid,
      activityId: travel.activityId,
      assignmentId: travel.id,
      fromStatus: "paused",
      toStatus: "active",
      reasonCode: "task-finished",
    });
  }
}

export type Placement = "now" | "queue";

export interface AssignCommand {
  rosterKey: string;
  actorUuid: string;
  activityId: string;
  note?: string;
  /** Player who asked for this, only when the platform attested it. */
  originUserId?: string | null;
  /**
   * Members of the roster as read by the acting GM's client at execution time.
   * Never taken from a player's request.
   */
  memberUuids: readonly string[];
  /**
   * When given, the actor's current assignment in the activity's lane must be exactly this one at
   * this revision (both null meaning "none"). Rejects requests based on stale data.
   */
  expectedCurrent?: AssignmentBase;
  /** For tasks and downtime: start now (default) or queue after the work already in the lane. */
  placement?: Placement;
  /**
   * Replace unfinished work in a busy task or downtime lane. Requires a reason, which is logged.
   * Without it, a busy lane is a conflict.
   */
  overrideReason?: string | null;
  /** Length of a timed task in world seconds. Required by the caller for GM-set durations. */
  durationSeconds?: number | null;
  /** Activity-specific inputs, already validated by the activity's rules module. JSON values only. */
  inputs?: Record<string, unknown>;
  targetUuids?: readonly string[];
}

interface AssignInternals {
  historyKind: "assigned" | "proposal-accepted";
}

export function assertDuration(value: unknown): number {
  if (!isCount(value) || value <= 0 || value > LIMITS.maxTaskSeconds) {
    throw new DomainError("invalid-duration", "A duration must be a positive whole number of seconds, at most one year.");
  }
  return value;
}

function assignInto(
  draft: WorldState,
  command: AssignCommand,
  ctx: OperationContext,
  registry: ActivityRegistry,
  internals: AssignInternals,
): string {
  if (!isUuid(command.actorUuid)) throw new DomainError("invalid-actor", "Actor UUID is malformed.");
  const definition = registry.get(command.activityId);
  if (!definition) throw new DomainError("unknown-activity", "That activity is not registered.");
  if (!command.memberUuids.includes(command.actorUuid)) {
    throw new DomainError("not-a-member", "That actor is not a member of this roster.");
  }
  const inputs = command.inputs ?? {};
  if (!isPlainObject(inputs) || !isJsonValue(inputs)) throw new DomainError("invalid-inputs", "Activity inputs must be plain data.");
  const targetUuids = [...(command.targetUuids ?? [])];
  if (!targetUuids.every(isUuid) || targetUuids.length > 20) throw new DomainError("invalid-target", "A target UUID is malformed.");

  const lane = laneOf(definition);
  const roster = rosterStateFor(draft, command.rosterKey);
  const current = currentAssignment(draft, command.rosterKey, command.actorUuid, lane);

  if (command.expectedCurrent !== undefined && !isCurrent(current, command.expectedCurrent)) {
    throw new DomainError("stale-revision", "The actor's activity changed since this request was made.");
  }

  let duration: number | null = null;
  if (lane !== "travel") {
    if (command.durationSeconds !== undefined && command.durationSeconds !== null) duration = assertDuration(command.durationSeconds);
    else if (definition.duration.type === "fixed") duration = definition.duration.seconds;
  }

  const unfinished = laneAssignments(draft, command.rosterKey, command.actorUuid, lane);
  let placement: Placement = command.placement ?? "now";
  let plannedStart = ctx.worldTime;
  let overrideReason: string | null = null;

  if (lane === "travel") {
    // One travel activity at a time: a new choice replaces the old one, and is logged.
    for (const previous of unfinished) {
      const from = previous.status;
      previous.status = "cancelled";
      previous.operationId = null;
      previous.suspendedBy = null;
      touch(previous, roster, ctx);
      appendHistory(draft, ctx, ctx.newId(), "superseded", {
        rosterKey: command.rosterKey,
        actorUuid: previous.actorUuid,
        activityId: previous.activityId,
        assignmentId: previous.id,
        fromStatus: from,
        toStatus: "cancelled",
        reasonCode: "superseded",
      });
    }
    placement = "now";
  } else if (unfinished.length > 0) {
    if (placement === "queue") {
      const end = laneEnd(unfinished, ctx.worldTime);
      if (end === null || duration === null) {
        throw new DomainError("cannot-queue", "Work in this lane has no known end time, so nothing can be queued after it.");
      }
      plannedStart = end;
    } else {
      const reason = sanitizeNote(command.overrideReason ?? "");
      if (!reason) throw new DomainError("lane-busy", "This character is already busy with another task.");
      if (unfinished.some((a) => a.operationId && draft.operations[a.operationId]?.status === "applying")) {
        throw new DomainError("operation-in-progress", "Changes for the current task are still being applied.");
      }
      overrideReason = reason;
      for (const previous of unfinished) {
        const from = previous.status;
        assertTransition(from, "cancelled");
        previous.status = "cancelled";
        previous.operationId = null;
        touch(previous, roster, ctx);
        appendHistory(draft, ctx, ctx.newId(), "conflict-overridden", {
          rosterKey: command.rosterKey,
          actorUuid: previous.actorUuid,
          activityId: previous.activityId,
          assignmentId: previous.id,
          fromStatus: from,
          toStatus: "cancelled",
          reasonCode: "override",
          note: reason,
        });
      }
    }
  } else {
    placement = "now";
  }
  // A reason given to override an eligibility problem is kept and shown even when no work was replaced.
  if (overrideReason === null && sanitizeNote(command.overrideReason ?? "")) overrideReason = sanitizeNote(command.overrideReason ?? "");

  const id = ctx.newId();
  const queued = placement === "queue";
  const assignment: Assignment = {
    id,
    actorUuid: command.actorUuid,
    activityId: definition.id,
    mode: definition.mode,
    lane,
    inputs: structuredClone(inputs),
    targetUuids,
    plannedStart,
    start: queued ? null : ctx.worldTime,
    due: duration === null ? null : plannedStart + duration,
    status: queued ? "scheduled" : "active",
    revision: 0,
    originUserId: command.originUserId ?? null,
    sourceRule: { ...definition.rules },
    visibility: "public",
    operationId: null,
    note: sanitizeNote(command.note),
    createdWorldTime: ctx.worldTime,
    updatedWorldTime: ctx.worldTime,
    durationSeconds: duration,
    remainingSeconds: null,
    suspendedBy: null,
    overrideReason,
    daysWorked: 0,
    job: {},
    outcome: null,
  };
  roster.assignments[id] = assignment;
  roster.revision += 1;

  if (lane === "travel") {
    // A new travel choice made while a task is running waits until the task ends.
    const task = currentAssignment(draft, command.rosterKey, command.actorUuid, "task");
    if (task) {
      assignment.status = "paused";
      assignment.suspendedBy = task.id;
    }
  } else if (lane === "task" && !queued) {
    suspendTravel(draft, roster, command.actorUuid, id, ctx);
  }

  appendHistory(draft, ctx, ctx.operationId, queued ? "scheduled" : internals.historyKind, {
    rosterKey: command.rosterKey,
    actorUuid: assignment.actorUuid,
    activityId: assignment.activityId,
    assignmentId: id,
    originUserId: assignment.originUserId,
    toStatus: assignment.status,
    note: overrideReason ? `${assignment.note ? `${assignment.note} · ` : ""}${overrideReason}` : assignment.note,
  });
  return id;
}

/** GM assigns an activity to a roster member. */
export function assignActivity(
  state: WorldState,
  command: AssignCommand,
  ctx: OperationContext,
  registry: ActivityRegistry,
): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const id = assignInto(draft, command, ctx, registry, { historyKind: "assigned" });
  return finish(draft, id);
}

export interface TransitionCommand {
  rosterKey: string;
  assignmentId: string;
  to: AssignmentStatus;
  /** Revision of the assignment the caller acted on. A mismatch means the request is stale. */
  expectedRevision: number;
  note?: string;
}

/**
 * Changes an assignment's status by hand (pause, resume, finish without a check, cancel),
 * enforcing the state machine and the caller's revision.
 */
export function transitionAssignment(
  state: WorldState,
  command: TransitionCommand,
  ctx: OperationContext,
  registry: ActivityRegistry,
): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const roster = draft.rosterStates[command.rosterKey];
  const assignment = roster?.assignments[command.assignmentId];
  if (!roster || !assignment) throw new DomainError("unknown-assignment", "That assignment no longer exists.");
  if (assignment.revision !== command.expectedRevision) {
    throw new DomainError("stale-revision", "That assignment changed since this request was made.");
  }
  if (assignment.operationId && draft.operations[assignment.operationId]?.status === "applying") {
    throw new DomainError("operation-in-progress", "Changes for this activity are still being applied.");
  }
  assertTransition(assignment.status, command.to);
  if (assignment.status === "paused" && command.to === "active" && assignment.suspendedBy) {
    throw new DomainError("suspended", "This activity resumes by itself when the character's task ends.");
  }

  const from = assignment.status;
  // A paused timer keeps its remaining time; resuming restarts the clock from now.
  if (command.to === "paused" && assignment.due !== null && assignment.status === "active") {
    assignment.remainingSeconds = Math.max(0, assignment.due - ctx.worldTime);
    assignment.due = null;
  } else if (from === "paused" && command.to === "active" && assignment.remainingSeconds !== null) {
    assignment.due = ctx.worldTime + assignment.remainingSeconds;
    assignment.remainingSeconds = null;
  }
  assignment.status = command.to;
  if (isTerminal(command.to)) assignment.suspendedBy = null;
  touch(assignment, roster, ctx);

  // Nothing here rolls: an assignment finished by hand was either a no-check activity or was
  // decided by the GM. Record which, so history never implies a roll happened.
  let resolution: ResolutionVariant | null = null;
  if (command.to === "resolved") {
    resolution = registry.get(assignment.activityId)?.resolution === "no-check" ? "no-check" : "manual";
    assignment.outcome = {
      resolution,
      degree: null,
      secret: false,
      summary: sanitizeNote(command.note),
      operationId: null,
    };
  }

  appendHistory(draft, ctx, ctx.operationId, command.to === "cancelled" ? "cancelled" : "status-changed", {
    rosterKey: command.rosterKey,
    actorUuid: assignment.actorUuid,
    activityId: assignment.activityId,
    assignmentId: assignment.id,
    fromStatus: from,
    toStatus: command.to,
    resolution,
    note: sanitizeNote(command.note),
  });

  if (assignment.lane === "task" && (isTerminal(command.to) || command.to === "paused")) {
    resumeTravelIfFree(draft, roster, assignment.actorUuid, ctx);
  }
  return finish(draft, assignment.id);
}

export type ProposalEvaluation =
  /**
   * `replaces`: the lane is busy and the request cannot be queued after the current work, so
   * accepting it replaces that work. The GM must give a reason, which is logged.
   */
  | { status: "valid"; proposal: ProposalPayload; replaces: boolean }
  | { status: "invalid"; code: string; proposalId: string | null };

export interface ProposalEnvelope {
  rosterKey: string;
  actorUuid: string;
  /** The flag slot (activity mode) the proposal was found in. Must match the proposal's own mode. */
  slot: string;
  raw: unknown;
  memberUuids: readonly string[];
}

/** True when a request for this activity could be queued after the actor's current work. */
function canQueue(state: WorldState, envelope: ProposalEnvelope, definition: ActivityDefinition, lane: Lane): boolean {
  if (definition.duration.type !== "fixed") return false;
  return laneEnd(laneAssignments(state, envelope.rosterKey, envelope.actorUuid, lane), 0) !== null;
}

/**
 * Decides whether an untrusted proposal may be accepted right now. Used both to label proposals
 * in the review queue and, again, immediately before accepting one.
 */
export function evaluateProposal(state: WorldState, envelope: ProposalEnvelope, registry: ActivityRegistry): ProposalEvaluation {
  const parsed = parseProposal(envelope.raw);
  if (!parsed.ok) {
    const raw = envelope.raw as { id?: unknown } | null;
    const proposalId = raw && typeof raw === "object" && isId(raw.id) ? raw.id : null;
    return { status: "invalid", code: parsed.code, proposalId };
  }
  const proposal = parsed.proposal;
  const invalid = (code: string): ProposalEvaluation => ({ status: "invalid", code, proposalId: proposal.id });

  if (state.processedProposals.includes(proposal.id)) return invalid("duplicate");
  if (proposal.mode !== envelope.slot) return invalid("mode-mismatch");
  const definition = registry.get(proposal.activityId);
  if (!definition) return invalid("unknown-activity");
  if (definition.mode !== proposal.mode) return invalid("mode-mismatch");
  if (!envelope.memberUuids.includes(envelope.actorUuid)) return invalid("not-a-member");
  const lane = laneOf(definition);
  const current = currentAssignment(state, envelope.rosterKey, envelope.actorUuid, lane);
  if (!isCurrent(current, { assignmentId: proposal.baseAssignmentId, revision: proposal.baseRevision })) return invalid("stale");
// A busy lane takes a request after the current work when it can be queued there; otherwise
  // accepting the request replaces the current work, which needs the GM's reason.
  const replaces =
    lane !== "travel" &&
    laneAssignments(state, envelope.rosterKey, envelope.actorUuid, lane).length > 0 &&
    !canQueue(state, envelope, definition, lane);
  return { status: "valid", proposal, replaces };
}

function rememberProposal(draft: WorldState, proposalId: string): void {
  draft.processedProposals.push(proposalId);
  if (draft.processedProposals.length > LIMITS.processedProposals) {
    draft.processedProposals.splice(0, draft.processedProposals.length - LIMITS.processedProposals);
  }
}

export interface AcceptProposalCommand extends ProposalEnvelope {
  /** User the server reported as the author of the flag write, if this client saw it happen. */
  attestedUserId: string | null;
  /** The GM's reason, required when accepting replaces the character's current work. */
  overrideReason?: string;
}

/**
 * Accepts a proposal after re-evaluating it against current state. A proposal that was already
 * processed is a no-op; one that is no longer valid throws with the evaluation's code. A request
 * for a task or downtime activity while the lane is busy is queued after the current work when it
 * can be; otherwise it replaces that work, which needs a reason (`lane-busy` without one).
 */
export function acceptProposal(
  state: WorldState,
  command: AcceptProposalCommand,
  ctx: OperationContext,
  registry: ActivityRegistry,
): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const evaluation = evaluateProposal(draft, command, registry);
  if (evaluation.status === "invalid") {
    if (evaluation.code === "duplicate") return unchanged(state);
    throw new DomainError(evaluation.code, "The proposal can no longer be accepted.");
  }
  const { proposal, replaces } = evaluation;
  const definition = registry.get(proposal.activityId)!;
  const lane = laneOf(definition);
  const busy = lane !== "travel" && laneAssignments(draft, command.rosterKey, command.actorUuid, lane).length > 0;
  const overrideReason = sanitizeNote(command.overrideReason ?? "");
  if (replaces && !overrideReason) throw new DomainError("lane-busy", "Accepting this replaces the character's current work; give a reason.");
  const id = assignInto(
    draft,
    {
      rosterKey: command.rosterKey,
      actorUuid: command.actorUuid,
      activityId: proposal.activityId,
      note: proposal.note,
      originUserId: command.attestedUserId,
      memberUuids: command.memberUuids,
      expectedCurrent: { assignmentId: proposal.baseAssignmentId, revision: proposal.baseRevision },
      placement: busy && !replaces ? "queue" : "now",
      ...(replaces ? { overrideReason } : {}),
    },
    ctx,
    registry,
    { historyKind: "proposal-accepted" },
  );
  rememberProposal(draft, proposal.id);
  return finish(draft, id);
}

export interface RejectProposalCommand {
  rosterKey: string;
  actorUuid: string;
  /** Null when the proposal was too malformed to carry a usable ID. */
  proposalId: string | null;
  /** Activity the proposal named, if it parsed that far. For display only. */
  activityId: string | null;
  reasonCode: string;
  attestedUserId: string | null;
}

/** Records that a proposal was turned down. Replays of an already-processed proposal are no-ops. */
export function rejectProposal(state: WorldState, command: RejectProposalCommand, ctx: OperationContext): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  if (command.proposalId !== null) {
    if (draft.processedProposals.includes(command.proposalId)) return unchanged(state);
    rememberProposal(draft, command.proposalId);
  }
  appendHistory(draft, ctx, ctx.operationId, "proposal-rejected", {
    rosterKey: isRosterKey(command.rosterKey) ? command.rosterKey : null,
    actorUuid: isUuid(command.actorUuid) ? command.actorUuid : null,
    activityId: command.activityId,
    originUserId: command.attestedUserId,
    reasonCode: command.reasonCode.slice(0, 60),
  });
  return finish(draft);
}

function cleanActorUuids(actorUuids: readonly unknown[]): string[] {
  const unique = new Set<string>();
  for (const uuid of actorUuids) {
    if (!isUuid(uuid)) throw new DomainError("invalid-actor", "Roster contains a malformed actor UUID.");
    unique.add(uuid);
  }
  return [...unique];
}

function cleanRosterName(name: unknown): string {
  const cleaned = sanitizeNote(name, LIMITS.rosterNameLength);
  if (cleaned.length === 0) throw new DomainError("invalid-roster", "A roster needs a name.");
  return cleaned;
}

/** Creates a GM-defined roster for actors that are not in a party. */
export function createRoster(
  state: WorldState,
  command: { name: string; actorUuids: readonly string[] },
  ctx: OperationContext,
): OperationResult & { rosterKey: string | null } {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return { ...unchanged(state), rosterKey: null };
  const roster: CustomRoster = {
    id: ctx.newId(),
    name: cleanRosterName(command.name),
    actorUuids: cleanActorUuids(command.actorUuids),
  };
  draft.rosters[roster.id] = roster;
  const rosterKey = `roster:${roster.id}`;
  appendHistory(draft, ctx, ctx.operationId, "roster-created", { rosterKey, note: roster.name });
  return { ...finish(draft), rosterKey };
}

/** Renames a custom roster or changes its members. Existing assignments are kept. */
export function updateRoster(
  state: WorldState,
  command: { rosterId: string; name: string; actorUuids: readonly string[] },
  ctx: OperationContext,
): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const roster = draft.rosters[command.rosterId];
  if (!roster) throw new DomainError("unknown-roster", "That roster no longer exists.");
  roster.name = cleanRosterName(command.name);
  roster.actorUuids = cleanActorUuids(command.actorUuids);
  appendHistory(draft, ctx, ctx.operationId, "roster-updated", { rosterKey: `roster:${roster.id}`, note: roster.name });
  return finish(draft);
}

/**
 * Deletes a custom roster together with its assignments. History entries are kept.
 * Destructive: callers must confirm with the GM first. Refused while an operation for it is unfinished.
 */
export function deleteRoster(state: WorldState, command: { rosterId: string }, ctx: OperationContext): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const roster = draft.rosters[command.rosterId];
  if (!roster) throw new DomainError("unknown-roster", "That roster no longer exists.");
  const rosterKey = `roster:${roster.id}`;
  if (Object.values(draft.operations).some((op) => op.rosterKey === rosterKey && (op.status === "applying" || op.status === "failed-partial"))) {
    throw new DomainError("operation-in-progress", "Finish or reconcile this roster's unfinished changes first.");
  }
  delete draft.rosters[roster.id];
  delete draft.rosterStates[rosterKey];
  appendHistory(draft, ctx, ctx.operationId, "roster-deleted", { rosterKey, note: roster.name });
  return finish(draft);
}
