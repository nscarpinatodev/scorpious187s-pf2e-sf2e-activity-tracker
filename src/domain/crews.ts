import { SECONDS_PER_DAY } from "../constants.ts";
import { appendHistory } from "./ledger.ts";
import { begin, finish, unchanged, type OperationResult } from "./operations.ts";
import type { ProjectRecord } from "./project-state.ts";
import { contribute, missingMaterials, nextCheckDays, openPhases, phaseTarget, rewardSteps, startPhase, type ProjectMaterial, type ProjectPhase } from "./projects.ts";
import { validateSteps } from "./resolution.ts";
import { DomainError, type Degree, type OperationContext, type WorldState } from "./types.ts";
import { isCount, isDegree, isId, isPlainObject, isUuid, isWorldTime, sanitizeNote } from "./validation.ts";

/**
 * Project crews: NPCs who work on a project in the background, a work-day for every day of world
 * time that passes, while the party is away. A house rule, like custom projects (the GM Core's
 * "Investments" only says long projects can go on in the background under a trustworthy person).
 *
 * - Each world day (86,400 s, counted from when the worker started) banks one work-day. No downtime
 *   days are spent: the NPC is not a party member.
 * - When a check is due (the phase's `checkEvery` work-days, or what is left), the GM is told and
 *   makes it. Days keep banking while it waits, so none are lost; several checks can be due.
 * - A check is the same as a character's (domain/projects.ts `contribute`), counted for the NPC;
 *   rewards go to the party member the GM named.
 * - When a phase completes, a worker set to carry on moves to the next open phase, starting it
 *   from the stockpile. The crew HALTS (and the GM is told) when the stockpile cannot cover the next
 *   phase, the phase has no room, the work is done but needs more contributors, no phase is open,
 *   or the NPC is gone. Days while halted are not worked. The GM resumes it.
 *
 * Every change is one world-state write: banking, a check with its reward operation, a phase start.
 */

export const CREW_STATUSES = ["working", "check-due", "halted", "done"] as const;
export type CrewStatus = (typeof CREW_STATUSES)[number];

export const HALT_REASONS = ["materials", "phase-full", "contributors", "no-phase", "project-ended", "missing-actor", "manual"] as const;
export type HaltReason = (typeof HALT_REASONS)[number];

export const CREW_LIMIT = 50;

export interface CrewWorker {
  id: string;
  projectId: string;
  /** The NPC (any world actor) doing the work. */
  actorUuid: string;
  /** Display name, kept so the crew still reads well if the actor is deleted. */
  name: string;
  phaseId: string;
  /** The statistic the worker's checks use. */
  statistic: string;
  /** Move on to the next phase when this one is complete. */
  carryOn: boolean;
  /** The party member who receives the rewards of a phase this worker's check completes. */
  rewardsTo: string;
  /** Work-days banked and not yet covered by a check. */
  banked: number;
  /** World time whole days are counted from. */
  since: number;
  status: CrewStatus;
  haltReason: HaltReason | null;
  /** Public detail for a halt (what is missing). */
  haltNote: string;
}

function crewOf(state: WorldState, crewId: string): CrewWorker {
  const worker = Object.hasOwn(state.crews, crewId) ? state.crews[crewId] : undefined;
  if (!worker) throw new DomainError("unknown-crew", "That worker is no longer on the project.");
  return worker;
}

function recordOf(state: WorldState, projectId: string): ProjectRecord {
  const rec = Object.hasOwn(state.projects, projectId) ? state.projects[projectId] : undefined;
  if (!rec) throw new DomainError("unknown-project", "That project no longer exists.");
  return rec;
}

/** Characters and crew working on a phase now: party assignments plus active crew. */
export function crewOnPhase(state: WorldState, projectId: string, phaseId: string, exceptCrewId?: string): number {
  return Object.values(state.crews).filter((c) => c.projectId === projectId && c.phaseId === phaseId && c.id !== exceptCrewId && (c.status === "working" || c.status === "check-due")).length;
}

function materialText(materials: readonly ProjectMaterial[], money: (copper: number) => string): string {
  return materials
    .map((m) => (m.type === "currency" ? money(m.copper) : m.type === "item" ? `${m.quantity} × ${m.name}` : m.text))
    .join("; ");
}

/** Party characters on a phase now, from the roster's custom-project assignments. Supplied by the caller. */
export type PartyOnPhase = (projectId: string, phaseId: string) => number;

/**
 * Puts a worker on its next phase: the first open phase in template order (preferring one whose
 * skills include the worker's), started from the stockpile when it needs starting. Mutates `worker`
 * and returns the record (with the phase started) or a halt. Pure apart from the worker it is given.
 */
function nextPhase(
  draft: WorldState,
  rec: ProjectRecord,
  worker: CrewWorker,
  party: PartyOnPhase,
  money: (copper: number) => string,
  worldTime: number,
): { rec: ProjectRecord; started: ProjectPhase | null } {
  if (rec.project.status !== "active") {
    worker.status = rec.project.status === "completed" ? "done" : "halted";
    worker.haltReason = rec.project.status === "completed" ? null : "project-ended";
    worker.haltNote = "";
    return { rec, started: null };
  }
  const open = openPhases(rec.project, rec.template);
  const current = open.find((p) => p.id === worker.phaseId);
  const candidates = current ? [current] : [...open.filter((p) => p.skills.includes(worker.statistic)), ...open.filter((p) => !p.skills.includes(worker.statistic))];
  if (candidates.length === 0) {
    worker.status = "halted";
    worker.haltReason = "no-phase";
    worker.haltNote = "";
    return { rec, started: null };
  }
  let lastHalt: { reason: HaltReason; note: string } = { reason: "no-phase", note: "" };
  for (const phase of candidates) {
    const room = phase.maxWorkers === undefined || crewOnPhase(draft, rec.project.id, phase.id, worker.id) + party(rec.project.id, phase.id) < phase.maxWorkers;
    if (!room) {
      lastHalt = { reason: "phase-full", note: phase.name };
      continue;
    }
    let next = rec;
    let started: ProjectPhase | null = null;
    if (!rec.project.phases[phase.id]?.started) {
      const missing = missingMaterials(rec.project, phase);
      if (missing.length > 0) {
        lastHalt = { reason: "materials", note: `${phase.name}: ${materialText(missing, money)}` };
        continue;
      }
      next = { ...rec, project: startPhase(rec.project, rec.template, phase.id, worldTime) };
      started = phase;
    }
    worker.phaseId = phase.id;
    if (!phase.skills.includes(worker.statistic) && phase.skills.length > 0) worker.statistic = phase.skills[0]!;
    worker.status = "working";
    worker.haltReason = null;
    worker.haltNote = "";
    return { rec: next, started };
  }
  worker.status = "halted";
  worker.haltReason = lastHalt.reason;
  worker.haltNote = lastHalt.note;
  return { rec, started: null };
}

/** A worker's status, read fresh (functions above change it in place). */
const statusOf = (worker: CrewWorker): CrewStatus => worker.status;

/** Sets "check-due" or "working" from what is banked. */
function settleStatus(rec: ProjectRecord, worker: CrewWorker): void {
  if (worker.status !== "working" && worker.status !== "check-due") return;
  const phase = rec.template.phases.find((p) => p.id === worker.phaseId);
  if (!phase) return;
  const state = rec.project.phases[phase.id];
  if (state && !state.completed && state.progress >= phaseTarget(phase)) {
    // The work is done; the phase waits for more distinct contributors.
    worker.status = "halted";
    worker.haltReason = "contributors";
    worker.haltNote = phase.name;
    return;
  }
  worker.status = worker.banked >= nextCheckDays(rec.project, phase) ? "check-due" : "working";
}

export interface AddCrewCommand {
  projectId: string;
  actorUuid: string;
  name: string;
  phaseId: string;
  statistic: string;
  carryOn: boolean;
  rewardsTo: string;
  /** Characters of the party on the phase now (their custom-project assignments). */
  partyOnPhase: number;
}

/** Puts an NPC to work on a started, open phase. Work counts from now. */
export function addCrew(state: WorldState, command: AddCrewCommand, ctx: OperationContext): OperationResult & { crewId: string | null } {
  const rec = recordOf(state, command.projectId);
  if (rec.project.status !== "active") throw new DomainError("project-not-active", "This project is no longer active.");
  if (!isUuid(command.actorUuid) || !isUuid(command.rewardsTo)) throw new DomainError("invalid-target", "Choose the worker and who gets the rewards.");
  if (!/^[a-z0-9-]{1,60}$/.test(command.statistic)) throw new DomainError("invalid-statistic", "Choose the skill the worker uses.");
  const phase = openPhases(rec.project, rec.template).find((p) => p.id === command.phaseId);
  if (!phase) throw new DomainError("phase-locked", "That phase is complete or waiting on another phase.");
  if (!rec.project.phases[phase.id]?.started) throw new DomainError("phase-not-started", "Start the phase first: its materials come from the stockpile.");
  if (Object.values(state.crews).some((c) => c.projectId === command.projectId && c.actorUuid === command.actorUuid && c.status !== "done")) {
    throw new DomainError("already-working", "That NPC already works on this project.");
  }
  if (phase.maxWorkers !== undefined && crewOnPhase(state, rec.project.id, phase.id) + command.partyOnPhase >= phase.maxWorkers) {
    throw new DomainError("not-eligible", `At most ${phase.maxWorkers} can work on ${phase.name} at once.`);
  }
  if (Object.keys(state.crews).length >= CREW_LIMIT) throw new DomainError("too-many-crew", "There are too many project workers.");
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return { ...unchanged(state), crewId: null };
  const id = ctx.newId();
  draft.crews[id] = {
    id,
    projectId: rec.project.id,
    actorUuid: command.actorUuid,
    name: sanitizeNote(command.name, 80) || "NPC",
    phaseId: phase.id,
    statistic: command.statistic,
    carryOn: command.carryOn === true,
    rewardsTo: command.rewardsTo,
    banked: 0,
    since: ctx.worldTime,
    status: "working",
    haltReason: null,
    haltNote: "",
  };
  appendHistory(draft, ctx, ctx.operationId, "project-progress", { rosterKey: rec.project.rosterKey, actorUuid: command.actorUuid, reasonCode: rec.project.id, note: `${rec.project.name}: ${draft.crews[id]!.name} works on ${phase.name}` });
  return { ...finish(draft), crewId: id };
}

/** Takes a worker off the project. Banked days are lost. */
export function removeCrew(state: WorldState, crewId: string, ctx: OperationContext): OperationResult {
  if (!Object.hasOwn(state.crews, crewId)) return unchanged(state);
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const worker = draft.crews[crewId]!;
  delete draft.crews[crewId];
  const rec = draft.projects[worker.projectId];
  appendHistory(draft, ctx, ctx.operationId, "project-progress", { rosterKey: rec?.project.rosterKey ?? null, actorUuid: worker.actorUuid, reasonCode: worker.projectId, note: `${rec?.project.name ?? "Project"}: ${worker.name} stopped working` });
  return finish(draft);
}

export interface CrewChange {
  crewId: string;
  projectId: string;
  name: string;
  /** What happened: became due, halted, finished, or moved to a phase. */
  kind: "check-due" | "halted" | "done";
  /** Checks now due (for "check-due"). */
  checks: number;
}

/**
 * Counts the whole world days passed since each worker's last count and banks them. Reports the
 * workers that just became due for a check, halted or finished. `exists(actorUuid)` says whether the
 * NPC still exists. A rewind (world time before `since`) moves `since` back and banks nothing.
 */
export function advanceCrews(
  state: WorldState,
  command: { exists: (actorUuid: string) => boolean; party: PartyOnPhase; money: (copper: number) => string },
  ctx: OperationContext,
): OperationResult & { changes: CrewChange[] } {
  const now = ctx.worldTime;
  const touched = Object.values(state.crews).filter((c) => c.status !== "done" && (now < c.since || now - c.since >= SECONDS_PER_DAY));
  if (touched.length === 0) return { ...unchanged(state), changes: [] };
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return { ...unchanged(state), changes: [] };
  const changes: CrewChange[] = [];
  for (const original of touched) {
    const worker = draft.crews[original.id]!;
    const before = worker.status;
    if (now < worker.since) {
      worker.since = now;
      continue;
    }
    const days = Math.floor((now - worker.since) / SECONDS_PER_DAY);
    worker.since += days * SECONDS_PER_DAY;
    let rec = draft.projects[worker.projectId];
    if (!rec || rec.project.status !== "active") {
      worker.status = rec?.project.status === "completed" ? "done" : "halted";
      worker.haltReason = worker.status === "halted" ? "project-ended" : null;
    } else if (!command.exists(worker.actorUuid)) {
      worker.status = "halted";
      worker.haltReason = "missing-actor";
      worker.haltNote = worker.name;
    } else if (worker.status === "working" || worker.status === "check-due") {
      // The phase may have been finished by someone else: carry on to the next one first.
      if (rec.project.phases[worker.phaseId]?.completed) {
        if (worker.carryOn) {
          const moved = nextPhase(draft, rec, worker, command.party, command.money, now);
          rec = moved.rec;
          draft.projects[rec.project.id] = rec;
        } else {
          worker.status = "done";
        }
      }
      if (worker.status === "working" || worker.status === "check-due") {
        worker.banked += days;
        settleStatus(rec, worker);
      }
    }
    if (worker.status !== before) {
      const phase = rec?.template.phases.find((p) => p.id === worker.phaseId);
      const checks = rec && phase && worker.status === "check-due" ? Math.max(1, Math.floor(worker.banked / nextCheckDays(rec.project, phase))) : 0;
      if (worker.status === "check-due" || worker.status === "halted" || worker.status === "done") {
        changes.push({ crewId: worker.id, projectId: worker.projectId, name: worker.name, kind: worker.status, checks });
      }
    }
  }
  return { ...finish(draft), changes };
}

export interface CrewCheckCommand {
  crewId: string;
  degree: Degree;
  /** The statistic the check used, when the GM changed it. */
  statistic?: string;
  /** Project revision the GM saw; a different one is stale. */
  projectRevision: number;
  party: PartyOnPhase;
  money: (copper: number) => string;
}

export interface CrewCheckResult {
  summary: string;
  operationId: string | null;
  phaseCompleted: boolean;
  projectCompleted: boolean;
  /** The phase the worker moved on to and started, if any. */
  startedPhase: string | null;
  halted: { reason: HaltReason; note: string } | null;
}

/**
 * Records a worker's check: the work counts for the NPC (as a contributor) and the phase's rewards,
 * when this check completes it, go to the party member the GM named, through an operation. When
 * the phase completes and the worker carries on, it moves to the next phase (or halts).
 */
export function crewCheck(state: WorldState, command: CrewCheckCommand, ctx: OperationContext): OperationResult & { result: CrewCheckResult | null } {
  const worker0 = crewOf(state, command.crewId);
  if (worker0.status !== "check-due") throw new DomainError("not-due", "No check is due for this worker.");
  if (!isDegree(command.degree)) throw new DomainError("invalid-outcome", "Unknown degree of success.");
  const rec0 = recordOf(state, worker0.projectId);
  if (rec0.project.revision !== command.projectRevision) throw new DomainError("stale-revision", "The project changed since this was opened. Try again.");
  const phase = rec0.template.phases.find((p) => p.id === worker0.phaseId);
  if (!phase) throw new DomainError("unknown-phase", "That phase is not part of the project.");
  const days = nextCheckDays(rec0.project, phase);
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return { ...unchanged(state), result: null };
  const worker = draft.crews[command.crewId]!;
  if (command.statistic && /^[a-z0-9-]{1,60}$/.test(command.statistic)) worker.statistic = command.statistic;
  const contributed = contribute(rec0.project, rec0.template, {
    contributionId: ctx.operationId,
    phaseId: phase.id,
    actorUuid: worker.actorUuid,
    days,
    degree: command.degree,
    worldTime: ctx.worldTime,
    operationId: ctx.operationId,
  });
  let project = contributed.project;
  let operationId: string | null = null;
  if (contributed.phaseCompleted) {
    const rewards = rewardSteps(project, rec0.template, phase.id, worker.rewardsTo);
    project = rewards.project;
    if (rewards.steps.length > 0) {
      operationId = ctx.operationId;
      draft.operations[operationId] = {
        id: operationId,
        kind: "project-crew",
        rosterKey: project.rosterKey,
        assignmentId: null,
        status: "applying",
        summary: `${project.name}: ${phase.name} rewards`,
        steps: validateSteps(rewards.steps),
        closesAssignment: false,
        userId: ctx.userId,
        createdWorldTime: ctx.worldTime,
        updatedWorldTime: ctx.worldTime,
      };
    }
  }
  let rec: ProjectRecord = { ...rec0, project };
  worker.banked = Math.max(0, worker.banked - days);
  worker.status = "working";
  let startedPhase: string | null = null;
  if (contributed.phaseCompleted || contributed.projectCompleted) {
    if (worker.carryOn && !contributed.projectCompleted) {
      const moved = nextPhase(draft, rec, worker, command.party, command.money, ctx.worldTime);
      rec = moved.rec;
      startedPhase = moved.started?.name ?? null;
    } else {
      worker.status = "done";
    }
  }
  draft.projects[rec.project.id] = rec;
  settleStatus(rec, worker);
  const sign = contributed.progressAdded >= 0 ? "+" : "−";
  const parts = [
    `${worker.name}, ${phase.name}: ${sign}${Math.abs(contributed.progressAdded) / 100} work-days`,
    contributed.projectCompleted ? "project complete" : contributed.phaseCompleted ? "phase complete" : "",
    worker.phaseId !== phase.id ? `now on ${rec.template.phases.find((p) => p.id === worker.phaseId)?.name ?? worker.phaseId}${startedPhase ? " (started from the stockpile)" : ""}` : "",
  ].filter(Boolean);
  const halted = statusOf(worker) === "halted" && worker.haltReason ? { reason: worker.haltReason, note: worker.haltNote } : null;
  appendHistory(draft, ctx, ctx.operationId, contributed.projectCompleted ? "project-completed" : "project-progress", {
    rosterKey: project.rosterKey,
    actorUuid: worker.actorUuid,
    reasonCode: project.id,
    degree: command.degree,
    note: `${project.name}: ${parts.join(", ")}`,
  });
  return {
    ...finish(draft),
    result: { summary: `${parts.join(", ")}.`, operationId, phaseCompleted: contributed.phaseCompleted, projectCompleted: contributed.projectCompleted, startedPhase, halted },
  };
}

/**
 * Resumes a halted worker: tries its phase again (or the next one, starting it from the stockpile).
 * Days while it was halted are not worked; counting starts again now.
 */
export function resumeCrew(state: WorldState, command: { crewId: string; party: PartyOnPhase; money: (copper: number) => string }, ctx: OperationContext): OperationResult & { halted: { reason: HaltReason; note: string } | null } {
  const original = crewOf(state, command.crewId);
  if (original.status !== "halted") return { ...unchanged(state), halted: null };
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return { ...unchanged(state), halted: null };
  const worker = draft.crews[command.crewId]!;
  const rec0 = recordOf(draft, worker.projectId);
  worker.status = "working";
  worker.since = ctx.worldTime;
  const current = rec0.project.phases[worker.phaseId];
  let rec = rec0;
  if (!current || current.completed || worker.haltReason === "materials" || worker.haltReason === "no-phase" || worker.haltReason === "phase-full") {
    const moved = nextPhase(draft, rec0, worker, command.party, command.money, ctx.worldTime);
    rec = moved.rec;
    draft.projects[rec.project.id] = rec;
  } else {
    worker.haltReason = null;
    worker.haltNote = "";
  }
  settleStatus(rec, worker);
  appendHistory(draft, ctx, ctx.operationId, "project-progress", { rosterKey: rec.project.rosterKey, actorUuid: worker.actorUuid, reasonCode: rec.project.id, note: `${rec.project.name}: ${worker.name} ${statusOf(worker) === "halted" ? "still halted" : "back at work"}` });
  return { ...finish(draft), halted: statusOf(worker) === "halted" && worker.haltReason ? { reason: worker.haltReason, note: worker.haltNote } : null };
}

/** Why a project worker halted, in words. */
export function haltText(reason: HaltReason | null, note: string): string {
  switch (reason) {
    case "materials":
      return `not enough in the stockpile to start ${note}.`;
    case "phase-full":
      return `no room on ${note}: it already has as many workers as it allows.`;
    case "contributors":
      return `the work on ${note} is done, but it needs more different characters to finish.`;
    case "no-phase":
      return "no phase is open to work on (the rest wait on other phases).";
    case "project-ended":
      return "the project was cancelled.";
    case "missing-actor":
      return `${note} no longer exists.`;
    default:
      return "stopped by the GM.";
  }
}

/** Validates stored crews. Throws DomainError("corrupt-state"). */
export function parseCrews(raw: unknown): Record<string, CrewWorker> {
  const fail = (path: string, why: string): never => {
    throw new DomainError("corrupt-state", `Stored state is invalid at ${path}: ${why}`);
  };
  if (!isPlainObject(raw)) return fail("crews", "expected an object");
  const out: Record<string, CrewWorker> = {};
  const KEYS = ["actorUuid", "banked", "carryOn", "haltNote", "haltReason", "id", "name", "phaseId", "projectId", "rewardsTo", "since", "statistic", "status"].join(",");
  for (const [id, v] of Object.entries(raw)) {
    const path = `crews.${id}`;
    if (!isId(id) || !isPlainObject(v)) fail(path, "expected a worker");
    const w = v as Record<string, unknown>;
    if (Object.keys(w).sort().join(",") !== KEYS) fail(path, "unexpected keys");
    if (w.id !== id || !isId(w.projectId) || !isUuid(w.actorUuid) || !isUuid(w.rewardsTo)) fail(path, "bad IDs");
    if (typeof w.name !== "string" || typeof w.phaseId !== "string" || typeof w.statistic !== "string" || typeof w.haltNote !== "string") fail(path, "bad text");
    if (typeof w.carryOn !== "boolean" || !isCount(w.banked) || !isWorldTime(w.since)) fail(path, "bad numbers");
    if (!(CREW_STATUSES as readonly unknown[]).includes(w.status)) fail(`${path}.status`, "unknown status");
    if (!(w.haltReason === null || (HALT_REASONS as readonly unknown[]).includes(w.haltReason))) fail(`${path}.haltReason`, "unknown reason");
    out[id] = w as unknown as CrewWorker;
  }
  if (Object.keys(out).length > CREW_LIMIT) fail("crews", "too many");
  return out;
}
