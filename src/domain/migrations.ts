import { STATE_SCHEMA_VERSION } from "../constants.ts";
import type { WorldState } from "./types.ts";
import { DomainError } from "./types.ts";
import { isPlainObject, parseWorldState } from "./validation.ts";
import { validateTemplate } from "./projects.ts";
import { upgradeProjectRecord } from "./project-state.ts";

export function createEmptyState(): WorldState {
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    revision: 0,
    rosters: {},
    rosterStates: {},
    history: [],
    processedProposals: [],
    operations: {},
    cooldowns: {},
    lastWorldTime: null,
    projectTemplates: {},
    projects: {},
    plans: {},
    living: {},
    crews: {},
  };
}

/**
 * Exploration activities that version 1 stored and that are timed tasks. Version 1 did not
 * record lanes; this fixed list (the built-in activities that existed under schema 1) is how the
 * upgrade tells a task from a travel activity. Anything not listed is treated as travel.
 */
const V1_TIMED_ACTIVITIES: ReadonlySet<string> = new Set([
  "pf2e.treat-wounds",
  "pf2e.refocus",
  "pf2e.repair",
  "pf2e.identify-magic",
  "pf2e.identify-alchemy",
  "pf2e.decipher-writing",
  "pf2e.learn-a-spell",
  "sf2e.treat-wounds",
  "sf2e.refocus",
  "sf2e.repair",
  "sf2e.identify-magic",
  "sf2e.decipher-writing",
  "sf2e.learn-a-spell",
  "sf2e.install-upgrade",
  "sf2e.implant-augmentation",
  "sf2e.recharge",
]);

type Raw = Record<string, unknown>;

/** Schema 1 → 2: lanes, durations, downtime budgets, outcomes, the operation ledger, cooldowns. */
function migrate1to2(state: Raw): Raw {
  const rosterStates = isPlainObject(state.rosterStates) ? state.rosterStates : {};
  const upgraded: Raw = {};
  for (const [key, roster] of Object.entries(rosterStates)) {
    if (!isPlainObject(roster)) {
      upgraded[key] = roster;
      continue;
    }
    const assignments: Raw = {};
    for (const [id, assignment] of Object.entries(isPlainObject(roster.assignments) ? roster.assignments : {})) {
      if (!isPlainObject(assignment)) {
        assignments[id] = assignment;
        continue;
      }
      const lane =
        assignment.mode === "downtime"
          ? "downtime"
          : typeof assignment.activityId === "string" && V1_TIMED_ACTIVITIES.has(assignment.activityId)
            ? "task"
            : "travel";
      const start = assignment.start;
      const due = assignment.due;
      const duration = typeof start === "number" && typeof due === "number" && due > start ? due - start : null;
      assignments[id] = {
        ...assignment,
        lane: assignment.lane ?? lane,
        durationSeconds: assignment.durationSeconds ?? duration,
        remainingSeconds: assignment.remainingSeconds ?? null,
        suspendedBy: assignment.suspendedBy ?? null,
        overrideReason: assignment.overrideReason ?? null,
        daysWorked: assignment.daysWorked ?? 0,
        job: assignment.job ?? {},
        outcome: assignment.outcome ?? null,
      };
    }
    upgraded[key] = { ...roster, assignments, downtime: roster.downtime ?? {} };
  }
  return {
    ...state,
    rosterStates: upgraded,
    operations: state.operations ?? {},
    cooldowns: state.cooldowns ?? {},
    lastWorldTime: state.lastWorldTime ?? null,
    projectTemplates: state.projectTemplates ?? {},
    projects: state.projects ?? {},
  };
}

/** Schema 2 → 3: downtime calendars. Older module versions treat schema 3 as newer and leave it alone. */
function migrate2to3(state: Raw): Raw {
  return { ...state, plans: state.plans ?? {} };
}

/**
 * Schema 3 → 4: project templates schema 2 (work-days, materials from a stockpile, requirements).
 * Templates and the template pinned in each project are converted; projects' progress is rescaled
 * to work-days. A value this step cannot read is left as it is, so validation reports it.
 */
function migrate3to4(state: Raw): Raw {
  const templates: Raw = {};
  for (const [id, raw] of Object.entries(isPlainObject(state.projectTemplates) ? state.projectTemplates : {})) {
    const result = isPlainObject(raw) && raw.schema === 1 ? validateTemplate(raw) : null;
    templates[id] = result?.ok ? result.template : raw;
  }
  const projects: Raw = {};
  for (const [id, raw] of Object.entries(isPlainObject(state.projects) ? state.projects : {})) projects[id] = upgradeProjectRecord(raw);
  return { ...state, projectTemplates: templates, projects };
}

/**
 * Schema 4 → 5: a calendar can run part of its days at a time. `ranDays` counts the days already
 * run: all of them for a calendar that is done, none for one that is not.
 */
function migrate4to5(state: Raw): Raw {
  const plans: Raw = {};
  for (const [key, raw] of Object.entries(isPlainObject(state.plans) ? state.plans : {})) {
    plans[key] = isPlainObject(raw) && raw.ranDays === undefined ? { ...raw, ranDays: raw.status === "done" ? raw.days : 0 } : raw;
  }
  return { ...state, plans };
}

/** Schema 5 → 6: standards of living and downtime events (`living`). */
function migrate5to6(state: Raw): Raw {
  return { ...state, living: state.living ?? {} };
}

/** Schema 6 → 7: project crews (NPCs working in the background). */
function migrate6to7(state: Raw): Raw {
  return { ...state, crews: state.crews ?? {} };
}

/**
 * One step per schema version: `MIGRATIONS[n]` upgrades a version-n value to version n+1.
 * Steps must be pure, must not throw on already-upgraded fields, and must never drop data they
 * do not understand.
 */
type MigrationStep = (state: Raw) => Raw;
const MIGRATIONS: Readonly<Record<number, MigrationStep>> = {
  1: migrate1to2,
  2: migrate2to3,
  3: migrate3to4,
  4: migrate4to5,
  5: migrate5to6,
  6: migrate6to7,
};

export type LoadStatus =
  /** Nothing stored yet. `state` is a fresh empty state. */
  | "empty"
  /** Stored state is current and valid. */
  | "ok"
  /** Stored state was older and has been upgraded in memory. It is written on the next change. */
  | "migrated"
  /** Stored state comes from a newer module version. Read-only: writing could destroy data. */
  | "newer"
  /** Stored state failed validation. Read-only until a GM explicitly backs it up and resets. */
  | "corrupt";

export interface LoadResult {
  status: LoadStatus;
  /** Usable state. For "newer" and "corrupt" this is an empty placeholder that must not be written. */
  state: WorldState;
  /** True when the store may be written. */
  writable: boolean;
  /** Human-readable detail for "corrupt". */
  problem: string | null;
}

/**
 * Turns whatever is stored into usable state without ever discarding the stored value:
 * anything this function cannot understand is reported, not overwritten.
 * Running it on its own output is a no-op, so repeated upgrades are safe.
 */
export function loadState(raw: unknown): LoadResult {
  if (raw === undefined || raw === null || (isPlainObject(raw) && Object.keys(raw).length === 0)) {
    return { status: "empty", state: createEmptyState(), writable: true, problem: null };
  }
  if (!isPlainObject(raw) || typeof raw.schemaVersion !== "number" || !Number.isSafeInteger(raw.schemaVersion)) {
    return { status: "corrupt", state: createEmptyState(), writable: false, problem: "Missing schema version." };
  }
  if (raw.schemaVersion > STATE_SCHEMA_VERSION) {
    return { status: "newer", state: createEmptyState(), writable: false, problem: null };
  }
  if (raw.schemaVersion < 1) {
    return { status: "corrupt", state: createEmptyState(), writable: false, problem: "Unknown schema version." };
  }

  try {
    let working = structuredClone(raw);
    let migrated = false;
    for (let version = raw.schemaVersion; version < STATE_SCHEMA_VERSION; version++) {
      const step = MIGRATIONS[version];
      if (!step) throw new DomainError("corrupt-state", `No migration from schema version ${version}.`);
      working = { ...step(working), schemaVersion: version + 1 };
      migrated = true;
    }
    const state = parseWorldState(working, STATE_SCHEMA_VERSION);
    return { status: migrated ? "migrated" : "ok", state, writable: true, problem: null };
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    return { status: "corrupt", state: createEmptyState(), writable: false, problem };
  }
}
