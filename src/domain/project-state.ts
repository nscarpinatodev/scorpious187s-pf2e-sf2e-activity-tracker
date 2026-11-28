import { appendHistory } from "./ledger.ts";
import { begin, finish, unchanged, type OperationResult } from "./operations.ts";
import {
  assertTemplate,
  availablePhases,
  cancelProject,
  contribute,
  costSteps,
  createProject,
  parseProject,
  rewardSteps,
  type Project,
  type ProjectTemplate,
  type ProjectVisibility,
} from "./projects.ts";
import type { StepPlan } from "./resolution.ts";
import { DomainError, type Degree, type OperationContext, type WorldState } from "./types.ts";
import { isId, isPlainObject } from "./validation.ts";

/**
 * Custom projects inside world state.
 *
 * World state is readable by every client, so only public projects are stored here. A project
 * pins a copy of the template it was started from: editing a template later changes new projects
 * only, and an old project keeps working with the exact rules it was started under.
 *
 * Every change to a project (a contribution, costs paid, rewards granted) is made in the same world
 * state write that records the check and opens the operation for its document changes, so it
 * happens exactly once.
 */

export const PROJECT_STATE_LIMITS = Object.freeze({ templates: 100, projects: 50 });

export interface ProjectRecord {
  project: Project;
  /** The template exactly as it was when the project started. */
  template: ProjectTemplate;
  /** Phase IDs whose costs were charged. */
  costsPaid: string[];
}

/** One check's worth of work on a phase, declared by the planner and applied by resolution. */
export interface ProjectWork {
  projectId: string;
  phaseId: string;
  /** Project revision the preview was worked out against. A different revision is stale. */
  projectRevision: number;
  degree: Degree;
  /** Gets the phase's rewards if this check completes it. */
  recipientUuid: string;
}

export interface ProjectCosts {
  projectId: string;
  phaseId: string;
  projectRevision: number;
  payerUuid: string;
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
  const phase = rec.template.phases.find((p) => p.id === work.phaseId);
  if (!phase) throw new DomainError("unknown-phase", "That phase is not part of this project.");
  const result = contribute(rec.project, rec.template, {
    contributionId: ids.contributionId,
    phaseId: work.phaseId,
    actorUuid: work.recipientUuid,
    days: phase.cadenceDays,
    degree: work.degree,
    worldTime,
    operationId: ids.operationId,
    // The planner's day bank makes each check cover different days.
    repeatAllowed: true,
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

/** Cost steps for a phase that has not been paid for. */
export function projectCostEffect(rec: ProjectRecord, phaseId: string, payerUuid: string): StepPlan[] {
  if (rec.project.status !== "active") throw new DomainError("project-not-active", "This project is no longer active.");
  if (rec.costsPaid.includes(phaseId)) throw new DomainError("costs-paid", "This phase's costs were already paid.");
  return costSteps(rec.template, phaseId, payerUuid);
}

function requireStepsPlanned(derived: readonly StepPlan[], planned: readonly StepPlan[]): void {
  const plannedIds = new Set(planned.map((s) => s.id));
  for (const step of derived) {
    if (!plannedIds.has(step.id)) throw new DomainError("stale-revision", "The project changed since this was previewed. Preview it again.");
  }
}

/**
 * Applies project work and costs inside a resolution draft. Throws if the project moved on since
 * the preview, or if the planned steps do not include every change the project now calls for.
 */
export function applyProjectChanges(
  draft: WorldState,
  changes: { work?: ProjectWork; costs?: ProjectCosts },
  plannedSteps: readonly StepPlan[],
  ctx: OperationContext,
): { progressAdded: number; phaseCompleted: boolean; projectCompleted: boolean } | null {
  let summary: { progressAdded: number; phaseCompleted: boolean; projectCompleted: boolean } | null = null;
  if (changes.costs) {
    const rec = record(draft, changes.costs.projectId);
    if (rec.project.revision !== changes.costs.projectRevision) throw new DomainError("stale-revision", "The project changed since this was previewed.");
    requireStepsPlanned(projectCostEffect(rec, changes.costs.phaseId, changes.costs.payerUuid), plannedSteps);
    draft.projects[rec.project.id] = {
      ...rec,
      costsPaid: [...rec.costsPaid, changes.costs.phaseId],
      project: { ...rec.project, revision: rec.project.revision + 1, updatedWorldTime: ctx.worldTime },
    };
  }
  if (changes.work) {
    const rec = record(draft, changes.work.projectId);
    if (rec.project.revision !== changes.work.projectRevision) throw new DomainError("stale-revision", "The project changed since this was previewed.");
    const effect = projectWorkEffect(rec, changes.work, { contributionId: ctx.operationId, operationId: ctx.operationId }, ctx.worldTime);
    requireStepsPlanned(effect.steps, plannedSteps);
    draft.projects[rec.project.id] = effect.record;
    summary = { progressAdded: effect.progressAdded, phaseCompleted: effect.phaseCompleted, projectCompleted: effect.projectCompleted };
  }
  return summary;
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
  draft.projects[id] = { project, template: structuredClone(template), costsPaid: [] };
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

/** Phases a character can be assigned to now. */
export function workablePhases(rec: ProjectRecord) {
  return availablePhases(rec.project, rec.template);
}

/** Validates stored project records. Throws DomainError("corrupt-state"). */
export function parseProjectRecords(raw: unknown, path = "projects"): Record<string, ProjectRecord> {
  if (!isPlainObject(raw)) throw new DomainError("corrupt-state", `Stored state is invalid at ${path}: expected an object`);
  const out: Record<string, ProjectRecord> = {};
  for (const [id, value] of Object.entries(raw)) {
    const at = `${path}.${id}`;
    if (!isId(id) || !isPlainObject(value)) throw new DomainError("corrupt-state", `Stored state is invalid at ${at}`);
    const keys = Object.keys(value).sort().join(",");
    if (keys !== "costsPaid,project,template") throw new DomainError("corrupt-state", `Stored state is invalid at ${at}: unexpected keys`);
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
    if (!Array.isArray(value.costsPaid) || !value.costsPaid.every((p) => typeof p === "string" && phaseIds.has(p))) {
      throw new DomainError("corrupt-state", `Stored state is invalid at ${at}.costsPaid`);
    }
    out[id] = { project, template, costsPaid: [...new Set(value.costsPaid as string[])] };
  }
  if (Object.keys(out).length > PROJECT_STATE_LIMITS.projects) throw new DomainError("corrupt-state", `Stored state is invalid at ${path}: too many`);
  return out;
}

export function parseProjectTemplates(raw: unknown, path = "projectTemplates"): Record<string, ProjectTemplate> {
  if (!isPlainObject(raw)) throw new DomainError("corrupt-state", `Stored state is invalid at ${path}: expected an object`);
  const out: Record<string, ProjectTemplate> = {};
  for (const [id, value] of Object.entries(raw)) {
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
