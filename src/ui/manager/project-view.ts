import type { Localize } from "../../domain/format.ts";
import type { ProjectRecord } from "../../domain/project-state.ts";
import {
  formatWorkDays,
  missingMaterials,
  needsStart,
  nextCheckDays,
  phaseTarget,
  stockpileTotals,
  type ProjectEntry,
  type ProjectMaterial,
  type ProjectPhase,
  type ProjectTemplate,
} from "../../domain/projects.ts";
import { isOccupying } from "../../domain/transitions.ts";
import { crewOnPhase, haltText } from "../../domain/crews.ts";
import type { HistoryKind, WorldState } from "../../domain/types.ts";
import { CUSTOM_PROJECT_ID, requirementLabel } from "../../rules/project-planner.ts";
import { DC_ADJUSTMENTS, formatCopper, levelBasedDC } from "../../rules/tables.ts";

/**
 * View models for custom projects and history filters. Pure: no Foundry globals.
 * Projects are house rules; every view says so.
 */

export interface PhaseView {
  id: string;
  name: string;
  description: string;
  /** Hundredths of a work-day, for the progress bar. */
  progress: number;
  target: number;
  progressLabel: string;
  percent: number;
  completed: boolean;
  /** Waiting on another phase. */
  locked: boolean;
  /** Unlocked, not complete and started: characters can be assigned. */
  workable: boolean;
  started: boolean;
  needsStart: boolean;
  /** The GM can start it now: unlocked, not started, and the stockpile holds its materials. */
  canStart: boolean;
  checkLabel: string;
  dcLabel: string;
  skillsLabel: string;
  requirementsLabel: string;
  materialsLabel: string;
  missingLabel: string;
  rewardsLabel: string;
  rewardsGranted: boolean;
  contributorsLabel: string;
  workersLabel: string;
  skills: string[];
}

/** An NPC working on a project in the background. */
export interface CrewView {
  id: string;
  name: string;
  phaseName: string;
  status: string;
  statusLabel: string;
  /** What it is doing: days banked and the next check, or why it halted. */
  detail: string;
  canCheck: boolean;
  canResume: boolean;
  canRemove: boolean;
}

export interface ProjectView {
  id: string;
  name: string;
  templateLabel: string;
  statusLabel: string;
  isActive: boolean;
  canManage: boolean;
  stockpileLabel: string;
  phases: PhaseView[];
  workers: string[];
  /** NPCs working in the background. */
  crew: CrewView[];
  /** The GM can add an NPC worker: the project is active and a phase is started. */
  canAddCrew: boolean;
}

export interface TemplateRow {
  id: string;
  name: string;
  version: number;
  description: string;
  phaseCount: number;
}

type ItemName = (uuid: string) => string;

function entryLabel(entry: ProjectEntry, itemName: ItemName): string {
  switch (entry.type) {
    case "currency":
      return formatCopper(entry.copper);
    case "item":
      return `${entry.quantity} × ${itemName(entry.itemUuid) || entry.itemUuid}`;
    case "note":
      return entry.text;
  }
}

function materialLabel(material: ProjectMaterial): string {
  switch (material.type) {
    case "currency":
      return formatCopper(material.copper);
    case "item":
      return `${material.quantity} × ${material.name}`;
    case "note":
      return material.text;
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

function phaseView(rec: ProjectRecord, phase: ProjectPhase, workers: number, options: { canManage: boolean; localize: Localize; itemName: ItemName }): PhaseView {
  const { localize } = options;
  const state = rec.project.phases[phase.id] ?? { progress: 0, completed: false, completedAt: null, started: false };
  const locked = !phase.dependsOn.every((dep) => rec.project.phases[dep]?.completed === true);
  const contributors = new Set(Object.values(rec.project.contributions).filter((c) => c.phaseId === phase.id).map((c) => c.actorUuid)).size;
  const target = phaseTarget(phase);
  const active = rec.project.status === "active";
  const missing = !state.started && !state.completed ? missingMaterials(rec.project, phase) : [];
  return {
    id: phase.id,
    name: phase.name,
    description: phase.description,
    progress: state.progress,
    target,
    progressLabel: localize("PF2EAM.Project.workProgress", { done: formatWorkDays(state.progress), total: phase.workDays }),
    percent: target > 0 ? Math.min(100, Math.round((state.progress / target) * 100)) : 0,
    completed: state.completed,
    locked,
    workable: active && !state.completed && !locked && state.started,
    started: state.started,
    needsStart: needsStart(phase),
    canStart: options.canManage && active && !state.completed && !locked && !state.started && missing.length === 0,
    checkLabel: localize("PF2EAM.Project.checkEvery", { days: phase.checkEvery }),
    dcLabel: dcLabel(phase, localize),
    skillsLabel: phase.skills.length ? phase.skills.join(", ") : localize("PF2EAM.Project.anySkill"),
    requirementsLabel: phase.requirements.map(requirementLabel).join("; "),
    materialsLabel: phase.materials.map(materialLabel).join("; "),
    missingLabel: missing.map(materialLabel).join("; "),
    rewardsLabel: phase.rewards.map((r) => entryLabel(r, options.itemName)).join("; "),
    rewardsGranted: rec.project.rewardsGranted.includes(phase.id),
    contributorsLabel: localize("PF2EAM.Project.contributors", { count: contributors, required: phase.requiredContributors }),
    workersLabel:
      phase.maxWorkers !== undefined ? localize("PF2EAM.Project.workersMax", { count: workers, max: phase.maxWorkers }) : localize("PF2EAM.Project.workers", { count: workers }),
    skills: [...phase.skills],
  };
}

/** Projects for one roster. Every project in world state is public, so players see them too. */
export function projectViews(
  state: WorldState,
  rosterKey: string | null,
  names: ReadonlyMap<string, string>,
  options: { isGM: boolean; canWrite: boolean; localize: Localize; itemName?: ItemName },
): ProjectView[] {
  if (!rosterKey) return [];
  const { localize } = options;
  const itemName = options.itemName ?? (() => "");
  const workers = new Map<string, string[]>();
  const perPhase = new Map<string, number>();
  for (const assignment of Object.values(state.rosterStates[rosterKey]?.assignments ?? {})) {
    if (assignment.activityId !== CUSTOM_PROJECT_ID || !isOccupying(assignment.status)) continue;
    const id = typeof assignment.inputs.projectId === "string" ? assignment.inputs.projectId : "";
    const phase = typeof assignment.inputs.phaseId === "string" ? assignment.inputs.phaseId : "";
    const list = workers.get(id) ?? [];
    list.push(`${names.get(assignment.actorUuid) ?? assignment.actorUuid} (${phase})`);
    workers.set(id, list);
    perPhase.set(`${id}|${phase}`, (perPhase.get(`${id}|${phase}`) ?? 0) + 1);
  }
  return Object.values(state.projects)
    .filter((rec) => rec.project.rosterKey === rosterKey)
    .sort((a, b) => a.project.createdWorldTime - b.project.createdWorldTime || a.project.name.localeCompare(b.project.name))
    .map((rec) => {
      const canManage = options.isGM && options.canWrite && rec.project.status === "active";
      const totals = stockpileTotals(rec.project);
      const stock = [totals.copper > 0 ? formatCopper(totals.copper) : "", ...Object.values(totals.items).map((i) => `${i.quantity} × ${i.name}`)].filter(Boolean);
      const pending = Object.values(rec.project.stockpile.deposits).some((d) => d.status === "pending");
      return {
        id: rec.project.id,
        name: rec.project.name,
        templateLabel: localize("PF2EAM.Project.fromTemplate", { name: rec.template.name, version: rec.template.version }),
        statusLabel: localize(`PF2EAM.Project.status.${rec.project.status}`),
        isActive: rec.project.status === "active",
        canManage,
        stockpileLabel: `${stock.length ? stock.join("; ") : localize("PF2EAM.Project.stockpileEmpty")}${pending ? ` ${localize("PF2EAM.Project.stockpilePending")}` : ""}`,
        phases: rec.template.phases.map((phase) =>
          phaseView(rec, phase, (perPhase.get(`${rec.project.id}|${phase.id}`) ?? 0) + crewOnPhase(state, rec.project.id, phase.id), { canManage, localize, itemName }),
        ),
        workers: workers.get(rec.project.id) ?? [],
        crew: Object.values(state.crews)
          .filter((c) => c.projectId === rec.project.id)
          .map((c): CrewView => {
            const phase = rec.template.phases.find((p) => p.id === c.phaseId);
            const next = phase && rec.project.status === "active" ? nextCheckDays(rec.project, phase) : 0;
            const detail =
              c.status === "halted"
                ? haltText(c.haltReason, c.haltNote)
                : c.status === "done"
                  ? localize("PF2EAM.Crew.doneDetail")
                  : localize("PF2EAM.Crew.detail", { banked: c.banked, next, skill: c.statistic, rewardsTo: names.get(c.rewardsTo) ?? "?" });
            const gm = options.isGM && options.canWrite;
            return {
              id: c.id,
              name: c.name,
              phaseName: phase?.name ?? c.phaseId,
              status: c.status,
              statusLabel: localize(`PF2EAM.Crew.status.${c.status}`),
              detail,
              canCheck: gm && c.status === "check-due",
              canResume: gm && c.status === "halted" && rec.project.status === "active",
              canRemove: gm,
            };
          }),
        canAddCrew: canManage && rec.template.phases.some((p) => rec.project.phases[p.id]?.started && !rec.project.phases[p.id]?.completed),
      };
    });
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
  "living-charged": "time",
  "downtime-event": "time",
  "living-set": "admin",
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
