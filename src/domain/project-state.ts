import { appendHistory } from "./ledger.ts";
import { begin, finish, unchanged, type OperationResult } from "./operations.ts";
import {
  assertTemplate,
  availablePhases,
  cancelProject,
  contribute,
  createProject,
  openDeposits,
  openPhases,
  parseProject,
  rewardSteps,
  settleDeposits,
  startPhase,
  upgradeProjectV1,
  type DepositInput,
  type Project,
  type ProjectTemplate,
  type ProjectVisibility,
} from "./projects.ts";
import { validateSteps, type StepPlan } from "./resolution.ts";
import { DomainError, type Degree, type OperationContext, type WorldState } from "./types.ts";
import { isId, isPlainObject } from "./validation.ts";

/**
 * Custom projects inside world state.
 *
 * World state is readable by every client, so only public projects are stored here. A project
 * pins a copy of the template it was started from: editing a template later changes new projects
 * only, and an old project keeps working with the exact rules it was started under.
 *
 * Every change to a project (a check's work, a phase started, a deposit, rewards granted) is made
 * in the same world state write that records it and opens the operation for its document changes,
 * so it happens exactly once.
 */

export const PROJECT_STATE_LIMITS = Object.freeze({ templates: 100, projects: 50 });

export interface ProjectRecord {
  project: Project;
  /** The template exactly as it was when the project started. */
  template: ProjectTemplate;
}

/** One check's worth of work on a phase, declared by the planner and applied by resolution. */
export interface ProjectWork {
  projectId: string;
  phaseId: string;
  /** Project revision the preview was worked out against. A different revision is stale. */
  projectRevision: number;
  degree: Degree;
  /** Work-days the check covers. */
  days: number;
  /** The character who worked; gets the phase's rewards if this check completes it. */
  recipientUuid: string;
}

/** A placeholder contribution ID for previews; the real one is the operation ID. */
const PREVIEW_ID = "PREVIEW000000000";

function record(state: WorldState, projectId: string): ProjectRecord {
  const found = Object.hasOwn(state.projects, projectId) ? state.projects[projectId] : undefined;
  if (!found) throw new DomainError("unknown-project", "That project no longer exists.");
  return found;
}

/** What one check would do to a project, and the document changes it brings. Pure. */
export function projectWorkEffect(
  rec: ProjectRecord,
  work: Omit<ProjectWork, "projectRevision">,
  ids: { contributionId: string; operationId: string },
  worldTime: number,
): { record: ProjectRecord; steps: StepPlan[]; progressAdded: number; phaseCompleted: boolean; projectCompleted: boolean } {
  const result = contribute(rec.project, rec.template, {
    contributionId: ids.contributionId,
    phaseId: work.phaseId,
    actorUuid: work.recipientUuid,
    days: work.days,
    degree: work.degree,
    worldTime,
    operationId: ids.operationId,
  });
  let project = result.project;
  let steps: StepPlan[] = [];
  if (result.phaseCompleted) {
    const rewards = rewardSteps(project, rec.template, work.phaseId, work.recipientUuid);
    project = rewards.project;
    steps = rewards.steps;
  }
  return {
    record: { ...rec, project },
    steps,
    progressAdded: result.progressAdded,
    phaseCompleted: result.phaseCompleted,
    projectCompleted: result.projectCompleted,
  };
}

/** Preview of one check, for the planner. Uses a placeholder contribution ID. */
export function previewProjectWork(rec: ProjectRecord, work: Omit<ProjectWork, "projectRevision">, worldTime: number) {
  return projectWorkEffect(rec, work, { contributionId: PREVIEW_ID, operationId: PREVIEW_ID }, worldTime);
}

function requireStepsPlanned(derived: readonly StepPlan[], planned: readonly StepPlan[]): void {
  const plannedIds = new Set(planned.map((s) => s.id));
  for (const step of derived) {
    if (!plannedIds.has(step.id)) throw new DomainError("stale-revision", "The project changed since this was previewed. Preview it again.");
  }
}

/**
 * Applies a check's project work inside a resolution draft. Throws if the project moved on since
 * the preview, or if the planned steps do not include every change the project now calls for.
 */
export function applyProjectChanges(
  draft: WorldState,
  changes: { work?: ProjectWork },
  plannedSteps: readonly StepPlan[],
  ctx: OperationContext,
): { progressAdded: number; phaseCompleted: boolean; projectCompleted: boolean } | null {
  if (!changes.work) return null;
  const rec = record(draft, changes.work.projectId);
  if (rec.project.revision !== changes.work.projectRevision) throw new DomainError("stale-revision", "The project changed since this was previewed.");
  const effect = projectWorkEffect(rec, changes.work, { contributionId: ctx.operationId, operationId: ctx.operationId }, ctx.worldTime);
  requireStepsPlanned(effect.steps, plannedSteps);
  draft.projects[rec.project.id] = effect.record;
  return { progressAdded: effect.progressAdded, phaseCompleted: effect.phaseCompleted, projectCompleted: effect.projectCompleted };
}

/** Puts a validated template into a draft. False when it is identical to the stored one. */
function putTemplate(draft: WorldState, template: ProjectTemplate, ctx: OperationContext, historyId: string): boolean {
  const existing = Object.hasOwn(draft.projectTemplates, template.id) ? draft.projectTemplates[template.id] : undefined;
  if (existing && JSON.stringify(existing) === JSON.stringify(template)) return false;
  if (existing && template.version <= existing.version) {
    throw new DomainError("template-version", `Raise the version of "${template.name}" above ${existing.version} to save changes.`);
  }
  if (!existing && Object.keys(draft.projectTemplates).length >= PROJECT_STATE_LIMITS.templates) {
    throw new DomainError("too-many-templates", "There are too many project templates.");
  }
  draft.projectTemplates[template.id] = template;
  appendHistory(draft, ctx, historyId, "template-saved", { reasonCode: template.id, note: `${template.name} v${template.version}` });
  return true;
}

/**
 * Saves templates (one edit, or an import) in one write. A changed template must have a higher
 * version. All or nothing: one invalid template saves none.
 */
export function saveTemplates(state: WorldState, raws: readonly unknown[], ctx: OperationContext): OperationResult {
  const templates = raws.map((raw) => assertTemplate(raw));
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  let changed = false;
  templates.forEach((template, index) => {
    if (putTemplate(draft, template, ctx, index === 0 ? ctx.operationId : ctx.newId())) changed = true;
  });
  return changed ? finish(draft) : unchanged(state);
}

/** Removes a template. Projects already started keep their own copy. */
export function deleteTemplate(state: WorldState, templateId: string, ctx: OperationContext): OperationResult {
  if (!Object.hasOwn(state.projectTemplates, templateId)) return unchanged(state);
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const name = draft.projectTemplates[templateId]!.name;
  delete draft.projectTemplates[templateId];
  appendHistory(draft, ctx, ctx.operationId, "template-deleted", { reasonCode: templateId, note: name });
  return finish(draft);
}

export interface StartProjectCommand {
  templateId: string;
  rosterKey: string;
  name?: string;
  visibility: ProjectVisibility;
}

/** Starts a project from a saved template. Only public projects can be stored in world state. */
export function startProject(state: WorldState, command: StartProjectCommand, ctx: OperationContext): OperationResult & { projectId: string | null } {
  if (command.visibility !== "public") {
    throw new DomainError("gm-projects-unsupported", "GM-only projects are not supported yet: world data is readable by every player's browser.");
  }
  const template = Object.hasOwn(state.projectTemplates, command.templateId) ? state.projectTemplates[command.templateId] : undefined;
  if (!template) throw new DomainError("unknown-template", "That template no longer exists.");
  if (Object.keys(state.projects).length >= PROJECT_STATE_LIMITS.projects) throw new DomainError("too-many-projects", "There are too many projects.");
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return { ...unchanged(state), projectId: null };
  const id = ctx.newId();
  const project = createProject(template, { id, rosterKey: command.rosterKey, name: command.name, visibility: "public", worldTime: ctx.worldTime });
  draft.projects[id] = { project, template: structuredClone(template) };
  appendHistory(draft, ctx, ctx.operationId, "project-created", { rosterKey: command.rosterKey, reasonCode: id, note: project.name });
  return { ...finish(draft), projectId: id };
}

export function cancelProjectInState(state: WorldState, projectId: string, ctx: OperationContext): OperationResult {
  const rec = record(state, projectId);
  const cancelled = cancelProject(rec.project, ctx.worldTime);
  if (cancelled === rec.project) return unchanged(state);
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  draft.projects[projectId] = { ...rec, project: cancelled };
  appendHistory(draft, ctx, ctx.operationId, "project-cancelled", { rosterKey: rec.project.rosterKey, reasonCode: projectId, note: rec.project.name });
  return finish(draft);
}

/** Starts a phase: its materials are taken from the project's stockpile. */
export function startPhaseInState(state: WorldState, command: { projectId: string; phaseId: string }, ctx: OperationContext): OperationResult {
  const rec = record(state, command.projectId);
  const project = startPhase(rec.project, rec.template, command.phaseId, ctx.worldTime);
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  draft.projects[command.projectId] = { ...rec, project };
  const phase = rec.template.phases.find((p) => p.id === command.phaseId);
  appendHistory(draft, ctx, ctx.operationId, "project-progress", { rosterKey: rec.project.rosterKey, reasonCode: command.projectId, note: `${rec.project.name}: ${phase?.name ?? command.phaseId} started` });
  return finish(draft);
}

/**
 * Puts coins and items from a character into a project's stockpile: records the deposits as
 * pending and opens the operation that takes them from the sheet, in one write. Returns its ID.
 */
export function openDepositInState(
  state: WorldState,
  command: { projectId: string; deposit: DepositInput },
  ctx: OperationContext,
): OperationResult & { operationId: string | null } {
  const rec = record(state, command.projectId);
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return { ...unchanged(state), operationId: null };
  const { project, steps } = openDeposits(rec.project, command.deposit, { operationId: ctx.operationId, newId: ctx.newId }, ctx.worldTime);
  draft.projects[command.projectId] = { ...rec, project };
  draft.operations[ctx.operationId] = {
    id: ctx.operationId,
    kind: "project-deposit",
    rosterKey: rec.project.rosterKey,
    assignmentId: null,
    status: "applying",
    summary: `Stockpile for ${rec.project.name}`,
    steps: validateSteps(steps),
    closesAssignment: false,
    userId: ctx.userId,
    createdWorldTime: ctx.worldTime,
    updatedWorldTime: ctx.worldTime,
  };
  appendHistory(draft, ctx, ctx.operationId, "project-progress", { rosterKey: rec.project.rosterKey, actorUuid: command.deposit.actorUuid, reasonCode: command.projectId, note: `${rec.project.name}: stockpile` });
  return { ...finish(draft), operationId: ctx.operationId };
}

/** Counts (or voids) a deposit operation's deposits according to its steps. */
export function settleDepositsInState(state: WorldState, command: { operationId: string }, ctx: OperationContext): OperationResult {
  const operation = state.operations[command.operationId];
  if (!operation) return unchanged(state);
  const changes: [string, ProjectRecord][] = [];
  for (const [id, rec] of Object.entries(state.projects)) {
    const project = settleDeposits(rec.project, operation);
    if (project !== rec.project) changes.push([id, { ...rec, project }]);
  }
  if (changes.length === 0) return unchanged(state);
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  for (const [id, rec] of changes) draft.projects[id] = rec;
  return finish(draft);
}

/** Phases a character can be assigned to now (started, unlocked, not complete). */
export function workablePhases(rec: ProjectRecord) {
  return availablePhases(rec.project, rec.template);
}

/** Phases unlocked and not complete, started or not. */
export function unlockedPhases(rec: ProjectRecord) {
  return openPhases(rec.project, rec.template);
}

/**
 * Converts a schema 1 record ({ project, template, costsPaid }) to schema 2. Anything else is
 * returned unchanged. Used by the state migration; also safe to run on schema 2 records.
 */
export function upgradeProjectRecord(raw: unknown): unknown {
  if (!isPlainObject(raw) || !isPlainObject(raw.template) || raw.template.schema !== 1) return raw;
  const template = (() => {
    try {
      return assertTemplate(raw.template);
    } catch {
      return null;
    }
  })();
  if (!template) return raw;
  return { project: upgradeProjectV1(raw.project, raw.template, raw.costsPaid), template };
}

/** Validates stored project records. Throws DomainError("corrupt-state"). */
export function parseProjectRecords(raw: unknown, path = "projects"): Record<string, ProjectRecord> {
  if (!isPlainObject(raw)) throw new DomainError("corrupt-state", `Stored state is invalid at ${path}: expected an object`);
  const out: Record<string, ProjectRecord> = {};
  for (const [id, value] of Object.entries(raw)) {
    const at = `${path}.${id}`;
    if (!isId(id) || !isPlainObject(value)) throw new DomainError("corrupt-state", `Stored state is invalid at ${at}`);
    const keys = Object.keys(value).sort().join(",");
    if (keys !== "project,template") throw new DomainError("corrupt-state", `Stored state is invalid at ${at}: unexpected keys`);
    if (!isPlainObject(value.template) || value.template.schema !== 2) throw new DomainError("corrupt-state", `Stored state is invalid at ${at}.template: expected schema 2`);
    let template: ProjectTemplate;
    try {
      template = assertTemplate(value.template);
    } catch {
      throw new DomainError("corrupt-state", `Stored state is invalid at ${at}.template`);
    }
    const project = parseProject(value.project);
    if (project.id !== id) throw new DomainError("corrupt-state", `Stored state is invalid at ${at}: ID does not match its key`);
    if (project.visibility !== "public") throw new DomainError("corrupt-state", `Stored state is invalid at ${at}: only public projects are stored`);
    if (project.templateId !== template.id || project.templateVersion !== template.version) {
      throw new DomainError("corrupt-state", `Stored state is invalid at ${at}: template does not match`);
    }
    const phaseIds = new Set(template.phases.map((p) => p.id));
    if (Object.keys(project.phases).some((p) => !phaseIds.has(p))) throw new DomainError("corrupt-state", `Stored state is invalid at ${at}: unknown phase`);
    out[id] = { project, template };
  }
  if (Object.keys(out).length > PROJECT_STATE_LIMITS.projects) throw new DomainError("corrupt-state", `Stored state is invalid at ${path}: too many`);
  return out;
}

export function parseProjectTemplates(raw: unknown, path = "projectTemplates"): Record<string, ProjectTemplate> {
  if (!isPlainObject(raw)) throw new DomainError("corrupt-state", `Stored state is invalid at ${path}: expected an object`);
  const out: Record<string, ProjectTemplate> = {};
  for (const [id, value] of Object.entries(raw)) {
    if (!isPlainObject(value) || value.schema !== 2) throw new DomainError("corrupt-state", `Stored state is invalid at ${path}.${id}: expected schema 2`);
    let template: ProjectTemplate;
    try {
      template = assertTemplate(value);
    } catch {
      throw new DomainError("corrupt-state", `Stored state is invalid at ${path}.${id}`);
    }
    if (template.id !== id) throw new DomainError("corrupt-state", `Stored state is invalid at ${path}.${id}: ID does not match its key`);
    out[id] = template;
  }
  if (Object.keys(out).length > PROJECT_STATE_LIMITS.templates) throw new DomainError("corrupt-state", `Stored state is invalid at ${path}: too many`);
  return out;
}
