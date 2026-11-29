import type { Localize } from "../../domain/format.ts";
import type { ProjectRecord } from "../../domain/project-state.ts";
import type { ProjectEntry, ProjectPhase, ProjectTemplate } from "../../domain/projects.ts";
import { isOccupying } from "../../domain/transitions.ts";
import type { HistoryKind, WorldState } from "../../domain/types.ts";
import { CUSTOM_PROJECT_ID } from "../../rules/project-planner.ts";
import { DC_ADJUSTMENTS, formatCopper, levelBasedDC } from "../../rules/tables.ts";

/**
 * View models for custom projects and history filters. Pure: no Foundry globals.
 * Projects are house rules; every view says so.
 */

export interface PhaseView {
  id: string;
  name: string;
  progress: number;
  target: number;
  percent: number;
  completed: boolean;
  /** Waiting on another phase. */
  locked: boolean;
  workable: boolean;
  cadenceLabel: string;
  dcLabel: string;
  skillsLabel: string;
  costsLabel: string;
  costsPaid: boolean;
  rewardsLabel: string;
  rewardsGranted: boolean;
  contributorsLabel: string;
  skills: string[];
}

export interface ProjectView {
  id: string;
  name: string;
  templateLabel: string;
  statusLabel: string;
  isActive: boolean;
  canManage: boolean;
  phases: PhaseView[];
  workers: string[];
}

export interface TemplateRow {
  id: string;
  name: string;
  version: number;
  description: string;
  phaseCount: number;
}

function entryLabel(entry: ProjectEntry): string {
  switch (entry.type) {
    case "currency":
      return formatCopper(entry.copper);
    case "item":
      return `${entry.quantity} × ${entry.itemUuid}`;
    case "note":
      return entry.text;
  }
}

function dcLabel(phase: ProjectPhase, localize: Localize): string {
  switch (phase.dc.type) {
    case "fixed":
      return localize("PF2EAM.Project.dcFixed", { dc: phase.dc.value });
    case "level":
      return localize("PF2EAM.Project.dcLevel", {
        dc: levelBasedDC(phase.dc.level) + DC_ADJUSTMENTS[phase.dc.adjustment],
        level: phase.dc.level,
        adjustment: localize(`PF2EAM.Project.adjustment.${phase.dc.adjustment}`),
      });
    case "gm":
      return localize("PF2EAM.Project.dcGM");
  }
}

function phaseView(rec: ProjectRecord, phase: ProjectPhase, localize: Localize): PhaseView {
  const state = rec.project.phases[phase.id] ?? { progress: 0, completed: false, completedAt: null };
  const locked = !phase.dependsOn.every((dep) => rec.project.phases[dep]?.completed === true);
  const contributors = new Set(Object.values(rec.project.contributions).filter((c) => c.phaseId === phase.id).map((c) => c.actorUuid)).size;
  return {
    id: phase.id,
    name: phase.name,
    progress: state.progress,
    target: phase.target,
    percent: phase.target > 0 ? Math.min(100, Math.round((state.progress / phase.target) * 100)) : 0,
    completed: state.completed,
    locked,
    workable: rec.project.status === "active" && !state.completed && !locked,
    cadenceLabel: localize("PF2EAM.Project.cadence", { days: phase.cadenceDays }),
    dcLabel: dcLabel(phase, localize),
    skillsLabel: phase.skills.length ? phase.skills.join(", ") : localize("PF2EAM.Project.anySkill"),
    costsLabel: phase.costs.map(entryLabel).join("; "),
    costsPaid: rec.costsPaid.includes(phase.id),
    rewardsLabel: phase.rewards.map(entryLabel).join("; "),
    rewardsGranted: rec.project.rewardsGranted.includes(phase.id),
    contributorsLabel: localize("PF2EAM.Project.contributors", { count: contributors, required: phase.requiredContributors }),
    skills: [...phase.skills],
  };
}

/** Projects for one roster. Every project in world state is public, so players see them too. */
export function projectViews(
  state: WorldState,
  rosterKey: string | null,
  names: ReadonlyMap<string, string>,
  options: { isGM: boolean; canWrite: boolean; localize: Localize },
): ProjectView[] {
  if (!rosterKey) return [];
  const { localize } = options;
  const workers = new Map<string, string[]>();
  for (const assignment of Object.values(state.rosterStates[rosterKey]?.assignments ?? {})) {
    if (assignment.activityId !== CUSTOM_PROJECT_ID || !isOccupying(assignment.status)) continue;
    const id = typeof assignment.inputs.projectId === "string" ? assignment.inputs.projectId : "";
    const phase = typeof assignment.inputs.phaseId === "string" ? assignment.inputs.phaseId : "";
    const list = workers.get(id) ?? [];
    list.push(`${names.get(assignment.actorUuid) ?? assignment.actorUuid} (${phase})`);
    workers.set(id, list);
  }
  return Object.values(state.projects)
    .filter((rec) => rec.project.rosterKey === rosterKey)
    .sort((a, b) => a.project.createdWorldTime - b.project.createdWorldTime || a.project.name.localeCompare(b.project.name))
    .map((rec) => ({
      id: rec.project.id,
      name: rec.project.name,
      templateLabel: localize("PF2EAM.Project.fromTemplate", { name: rec.template.name, version: rec.template.version }),
      statusLabel: localize(`PF2EAM.Project.status.${rec.project.status}`),
      isActive: rec.project.status === "active",
      canManage: options.isGM && options.canWrite && rec.project.status === "active",
      phases: rec.template.phases.map((phase) => phaseView(rec, phase, localize)),
      workers: workers.get(rec.project.id) ?? [],
    }));
}

export function templateRows(templates: Readonly<Record<string, ProjectTemplate>>): TemplateRow[] {
  return Object.values(templates)
    .map((t) => ({ id: t.id, name: t.name, version: t.version, description: t.description, phaseCount: t.phases.length }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/* ---------------------------------------- History filters ---------------------------------------- */

export const HISTORY_CATEGORIES = ["assignments", "checks", "changes", "time", "projects", "admin"] as const;
export type HistoryCategory = (typeof HISTORY_CATEGORIES)[number];

const CATEGORY_OF: Readonly<Record<HistoryKind, HistoryCategory>> = {
  assigned: "assignments",
  superseded: "assignments",
  "status-changed": "assignments",
  cancelled: "assignments",
  "proposal-accepted": "assignments",
  "proposal-rejected": "assignments",
  "conflict-overridden": "assignments",
  suspended: "assignments",
  resumed: "assignments",
  scheduled: "assignments",
  "became-active": "time",
  "became-due": "time",
  "clock-advanced": "time",
  "clock-rewound": "time",
  "downtime-granted": "time",
  "downtime-spent": "time",
  "plan-created": "time",
  "plan-cancelled": "time",
  "plan-run": "time",
  resolved: "checks",
  "check-recorded": "checks",
  "cooldown-recorded": "checks",
  "operation-step": "changes",
  "operation-reconciled": "changes",
  "operation-cancelled": "changes",
  "template-saved": "projects",
  "template-deleted": "projects",
  "project-created": "projects",
  "project-cancelled": "projects",
  "project-progress": "projects",
  "project-completed": "projects",
  "roster-created": "admin",
  "roster-updated": "admin",
  "roster-deleted": "admin",
  "state-reset": "admin",
};

export function historyCategory(kind: HistoryKind): HistoryCategory {
  return CATEGORY_OF[kind];
}

export function isHistoryCategory(value: unknown): value is HistoryCategory {
  return typeof value === "string" && (HISTORY_CATEGORIES as readonly string[]).includes(value);
}
