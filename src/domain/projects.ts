import type { StepPlan } from "./resolution.ts";
import type { Degree } from "./types.ts";
import { DomainError } from "./types.ts";
import { isCount, isDegree, isId, isPlainObject, isRosterKey, isUuid, isWorldTime, sanitizeNote } from "./validation.ts";

/**
 * GM-defined custom downtime projects. These are house rules, never rules as written: every
 * template and every project carries `houseRule: true`, and the UI must label them as such.
 *
 * Templates are pure data. Nothing in a template is ever executed: there are no formulas, macros or
 * scripts, and a string that happens to look like code is just text. Functions, class instances,
 * accessor properties and unknown keys are rejected outright.
 *
 * Time model: one contribution is one check, and one check covers exactly one cadence period of a
 * phase. A contribution's `days` must equal the phase's `cadenceDays`; to work several periods,
 * record several contributions (normally at successive world times). The caller is responsible for
 * spending the actor's downtime days (see downtime.ts) in the same write.
 *
 * Every operation here is pure: it never mutates its input and returns a new project.
 */

export const PROJECT_TEMPLATE_SCHEMA = 1;

export const PROJECT_LIMITS = Object.freeze({
  phases: 50,
  skillsPerPhase: 20,
  entriesPerList: 20,
  nameLength: 100,
  descriptionLength: 2000,
  noteLength: 500,
  maxProgressStep: 1000,
  maxTarget: 100_000,
  maxCadenceDays: 365,
  maxContributors: 20,
  maxFixedDc: 100,
  minLevel: -1,
  maxLevel: 25,
  maxItemQuantity: 9999,
  /** Upper bound on stored contributions per project, so world state stays bounded. */
  contributionsPerProject: 5000,
});

export const PROJECT_DC_ADJUSTMENTS = ["incredibly-easy", "very-easy", "easy", "normal", "hard", "very-hard", "incredibly-hard"] as const;
export type ProjectDcAdjustment = (typeof PROJECT_DC_ADJUSTMENTS)[number];

/** Describes how a phase's DC is chosen. The level-based DC itself is computed elsewhere. */
export type ProjectDc =
  | { type: "fixed"; value: number }
  | { type: "level"; level: number; adjustment: ProjectDcAdjustment }
  | { type: "gm" };

/** A typed cost or reward entry. Currency is integer copper. */
export type ProjectEntry =
  | { type: "currency"; copper: number }
  | { type: "item"; itemUuid: string; quantity: number }
  | { type: "note"; text: string };
export type ProjectCost = ProjectEntry;
export type ProjectReward = ProjectEntry;

/** Progress per degree of success, indexed by degree: [critical failure, failure, success, critical success]. */
export type ProgressByDegree = [number, number, number, number];

export interface ProjectPhase {
  id: string;
  name: string;
  /** Phase IDs that must be completed before this phase can be worked on. */
  dependsOn: string[];
  /** Statistic slugs the GM allows for checks on this phase. */
  skills: string[];
  dc: ProjectDc;
  /** Days of work one check covers. */
  cadenceDays: number;
  progressByDegree: ProgressByDegree;
  /** Progress points needed to complete the phase. */
  target: number;
  costs: ProjectCost[];
  rewards: ProjectReward[];
  /** Distinct actors who must have contributed before the phase can complete. */
  requiredContributors: number;
  /** Most contributions to this phase that may share one world time (one check period). */
  maxContributorsPerCheck?: number;
}

export interface ProjectTemplate {
  schema: typeof PROJECT_TEMPLATE_SCHEMA;
  id: string;
  name: string;
  description: string;
  version: number;
  houseRule: true;
  phases: ProjectPhase[];
}

export interface PhaseProgress {
  progress: number;
  completed: boolean;
  completedAt: number | null;
}

export interface Contribution {
  id: string;
  phaseId: string;
  actorUuid: string;
  days: number;
  degree: Degree;
  /** Progress actually applied after capping and flooring. May be negative for a setback. */
  progress: number;
  worldTime: number;
  operationId: string;
}

export const PROJECT_STATUSES = ["active", "completed", "cancelled"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export const PROJECT_VISIBILITIES = ["public", "gm"] as const;
export type ProjectVisibility = (typeof PROJECT_VISIBILITIES)[number];

export interface Project {
  id: string;
  templateId: string;
  templateVersion: number;
  name: string;
  houseRule: true;
  rosterKey: string;
  /** "gm" projects must be stored in GM-only storage; world state is readable by every client. */
  visibility: ProjectVisibility;
  phases: Record<string, PhaseProgress>;
  contributions: Record<string, Contribution>;
  status: ProjectStatus;
  /** Phase IDs whose rewards were already handed out. */
  rewardsGranted: string[];
  revision: number;
  createdWorldTime: number;
  updatedWorldTime: number;
}

export type TemplateValidation = { ok: true; template: ProjectTemplate } | { ok: false; problems: string[] };

const PHASE_ID = /^[a-z0-9-]{1,40}$/;
const SKILL_SLUG = /^[a-z0-9-]{1,60}$/;
/** Valid slugs that would collide with Object.prototype members when used as record keys. */
const RESERVED_IDS: ReadonlySet<string> = new Set(["constructor", "prototype"]);

const TEMPLATE_KEYS = ["schema", "id", "name", "description", "version", "houseRule", "phases"];
const PHASE_KEYS = [
  "id",
  "name",
  "dependsOn",
  "skills",
  "dc",
  "cadenceDays",
  "progressByDegree",
  "target",
  "costs",
  "rewards",
  "requiredContributors",
  "maxContributorsPerCheck",
];
const ENTRY_KEYS: Record<ProjectEntry["type"], string[]> = {
  currency: ["type", "copper"],
  item: ["type", "itemUuid", "quantity"],
  note: ["type", "text"],
};
const DC_KEYS: Record<ProjectDc["type"], string[]> = {
  fixed: ["type", "value"],
  level: ["type", "level", "adjustment"],
  gm: ["type"],
};

/** Reads a data property without ever invoking a getter. */
function dataValue(raw: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(raw, key);
  return descriptor && "value" in descriptor ? descriptor.value : undefined;
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** Collects problems with a path, so a GM sees every issue at once. */
class Checker {
  readonly problems: string[] = [];

  add(path: string, code: string): undefined {
    this.problems.push(`${path}: ${code}`);
    return undefined;
  }

  /** A plain data object with only allowed keys and no accessors. */
  object(raw: unknown, path: string, allowed: readonly string[]): Record<string, unknown> | undefined {
    if (!isPlainObject(raw)) return this.add(path, "expected-object");
    let ok = true;
    for (const key of Reflect.ownKeys(raw)) {
      if (typeof key !== "string" || !allowed.includes(key)) {
        this.add(`${path}.${String(key)}`, "unknown-key");
        ok = false;
        continue;
      }
      const descriptor = Object.getOwnPropertyDescriptor(raw, key);
      if (!descriptor || !("value" in descriptor)) {
        this.add(`${path}.${key}`, "accessor-property");
        ok = false;
      }
    }
    return ok ? raw : undefined;
  }

  array(raw: unknown, path: string, max: number, min = 0): unknown[] | undefined {
    if (!Array.isArray(raw) || Object.getPrototypeOf(raw) !== Array.prototype) return this.add(path, "expected-array");
    if (raw.length > max) return this.add(path, "too-many");
    if (raw.length < min) return this.add(path, "too-few");
    const items: unknown[] = [];
    for (let i = 0; i < raw.length; i++) {
      const descriptor = Object.getOwnPropertyDescriptor(raw, i);
      if (!descriptor || !("value" in descriptor)) return this.add(`${path}[${i}]`, "accessor-property");
      items.push(descriptor.value);
    }
    return items;
  }

  int(raw: unknown, path: string, min: number, max: number): number | undefined {
    if (typeof raw !== "number" || !Number.isSafeInteger(raw)) return this.add(path, "expected-integer");
    if (raw < min || raw > max) return this.add(path, "out-of-range");
    return raw;
  }

  text(raw: unknown, path: string, max: number, allowEmpty = false): string | undefined {
    if (typeof raw !== "string") return this.add(path, "expected-string");
    if (raw.length > max) return this.add(path, "too-long");
    const clean = sanitizeNote(raw, max);
    if (!allowEmpty && clean.length === 0) return this.add(path, "empty");
    return clean;
  }

  slug(raw: unknown, path: string, pattern: RegExp): string | undefined {
    if (typeof raw !== "string" || !pattern.test(raw)) return this.add(path, "invalid-id");
    return raw;
  }
}

function checkDc(c: Checker, raw: unknown, path: string): ProjectDc | undefined {
  if (!isPlainObject(raw)) return c.add(path, "expected-object");
  const type = dataValue(raw, "type");
  if (type !== "fixed" && type !== "level" && type !== "gm") return c.add(`${path}.type`, "unknown-type");
  const obj = c.object(raw, path, DC_KEYS[type]);
  if (!obj) return undefined;
  if (type === "gm") return { type };
  if (type === "fixed") {
    const value = c.int(obj.value, `${path}.value`, 0, PROJECT_LIMITS.maxFixedDc);
    return value === undefined ? undefined : { type, value };
  }
  const level = c.int(obj.level, `${path}.level`, PROJECT_LIMITS.minLevel, PROJECT_LIMITS.maxLevel);
  const adjustment = obj.adjustment;
  if (!(PROJECT_DC_ADJUSTMENTS as readonly unknown[]).includes(adjustment)) return c.add(`${path}.adjustment`, "unknown-adjustment");
  return level === undefined ? undefined : { type, level, adjustment: adjustment as ProjectDcAdjustment };
}

function checkEntry(c: Checker, raw: unknown, path: string): ProjectEntry | undefined {
  if (!isPlainObject(raw)) return c.add(path, "expected-object");
  const type = dataValue(raw, "type");
  if (type !== "currency" && type !== "item" && type !== "note") return c.add(`${path}.type`, "unknown-type");
  const obj = c.object(raw, path, ENTRY_KEYS[type]);
  if (!obj) return undefined;
  if (type === "currency") {
    const copper = c.int(obj.copper, `${path}.copper`, 0, Number.MAX_SAFE_INTEGER);
    return copper === undefined ? undefined : { type, copper };
  }
  if (type === "item") {
    if (!isUuid(obj.itemUuid)) return c.add(`${path}.itemUuid`, "invalid-uuid");
    const quantity = c.int(obj.quantity, `${path}.quantity`, 1, PROJECT_LIMITS.maxItemQuantity);
    return quantity === undefined ? undefined : { type, itemUuid: obj.itemUuid, quantity };
  }
  const text = c.text(obj.text, `${path}.text`, PROJECT_LIMITS.noteLength);
  return text === undefined ? undefined : { type, text };
}

function checkEntries(c: Checker, raw: unknown, path: string): ProjectEntry[] | undefined {
  const list = c.array(raw, path, PROJECT_LIMITS.entriesPerList);
  if (!list) return undefined;
  const entries = list.map((entry, i) => checkEntry(c, entry, `${path}[${i}]`));
  return entries.every((e): e is ProjectEntry => e !== undefined) ? entries : undefined;
}

function checkSlugList(c: Checker, raw: unknown, path: string, pattern: RegExp, max: number, min: number): string[] | undefined {
  const list = c.array(raw, path, max, min);
  if (!list) return undefined;
  const slugs = list.map((s, i) => c.slug(s, `${path}[${i}]`, pattern));
  if (!slugs.every((s): s is string => s !== undefined)) return undefined;
  if (new Set(slugs).size !== slugs.length) return c.add(path, "duplicate");
  return slugs;
}

function checkPhase(c: Checker, raw: unknown, path: string): ProjectPhase | undefined {
  const obj = c.object(raw, path, PHASE_KEYS);
  if (!obj) return undefined;
  const before = c.problems.length;
  const id = c.slug(obj.id, `${path}.id`, PHASE_ID);
  if (id !== undefined && RESERVED_IDS.has(id)) c.add(`${path}.id`, "reserved-id");
  const name = c.text(obj.name, `${path}.name`, PROJECT_LIMITS.nameLength);
  const dependsOn = checkSlugList(c, obj.dependsOn, `${path}.dependsOn`, PHASE_ID, PROJECT_LIMITS.phases, 0);
  const skills = checkSlugList(c, obj.skills, `${path}.skills`, SKILL_SLUG, PROJECT_LIMITS.skillsPerPhase, 1);
  const dc = checkDc(c, obj.dc, `${path}.dc`);
  const cadenceDays = c.int(obj.cadenceDays, `${path}.cadenceDays`, 1, PROJECT_LIMITS.maxCadenceDays);
  const rawProgress = c.array(obj.progressByDegree, `${path}.progressByDegree`, 4, 4);
  const progress = rawProgress?.map((p, i) => c.int(p, `${path}.progressByDegree[${i}]`, -PROJECT_LIMITS.maxProgressStep, PROJECT_LIMITS.maxProgressStep));
  const target = c.int(obj.target, `${path}.target`, 1, PROJECT_LIMITS.maxTarget);
  const costs = checkEntries(c, obj.costs, `${path}.costs`);
  const rewards = checkEntries(c, obj.rewards, `${path}.rewards`);
  const requiredContributors = c.int(obj.requiredContributors, `${path}.requiredContributors`, 1, PROJECT_LIMITS.maxContributors);
  const maxPerCheck =
    obj.maxContributorsPerCheck === undefined ? undefined : c.int(obj.maxContributorsPerCheck, `${path}.maxContributorsPerCheck`, 1, PROJECT_LIMITS.maxContributors);
  if (c.problems.length > before) return undefined;
  const phase: ProjectPhase = {
    id: id!,
    name: name!,
    dependsOn: dependsOn!,
    skills: skills!,
    dc: dc!,
    cadenceDays: cadenceDays!,
    progressByDegree: progress as ProgressByDegree,
    target: target!,
    costs: costs!,
    rewards: rewards!,
    requiredContributors: requiredContributors!,
  };
  if (maxPerCheck !== undefined) phase.maxContributorsPerCheck = maxPerCheck;
  return phase;
}

/** Returns the IDs of phases on a dependency cycle, found by depth-first search. Self-dependency is a cycle. */
function findCycles(phases: readonly ProjectPhase[]): string[] {
  const byId = new Map(phases.map((p) => [p.id, p]));
  const state = new Map<string, "visiting" | "done">();
  const onCycle = new Set<string>();
  const visit = (id: string, trail: string[]): void => {
    const mark = state.get(id);
    if (mark === "done") return;
    if (mark === "visiting") {
      for (const p of trail.slice(trail.indexOf(id))) onCycle.add(p);
      return;
    }
    state.set(id, "visiting");
    trail.push(id);
    for (const dep of byId.get(id)?.dependsOn ?? []) visit(dep, trail);
    trail.pop();
    state.set(id, "done");
  };
  for (const phase of phases) visit(phase.id, []);
  return phases.map((p) => p.id).filter((id) => onCycle.has(id));
}

/**
 * Strictly validates an untrusted template and returns a fresh, sanitized copy. Unknown keys are
 * rejected at every level; numbers must be finite integers within range; IDs must be unique;
 * dependencies must reference existing phases and must not form a cycle.
 */
export function validateTemplate(raw: unknown): TemplateValidation {
  const c = new Checker();
  const obj = c.object(raw, "template", TEMPLATE_KEYS);
  if (!obj) return { ok: false, problems: c.problems };
  if (obj.schema !== PROJECT_TEMPLATE_SCHEMA) c.add("template.schema", "unsupported-schema");
  if (!isId(obj.id)) c.add("template.id", "invalid-id");
  const name = c.text(obj.name, "template.name", PROJECT_LIMITS.nameLength);
  const description = c.text(obj.description, "template.description", PROJECT_LIMITS.descriptionLength, true);
  const version = c.int(obj.version, "template.version", 1, Number.MAX_SAFE_INTEGER);
  if (obj.houseRule !== true) c.add("template.houseRule", "must-be-house-rule");
  const list = c.array(obj.phases, "template.phases", PROJECT_LIMITS.phases, 1);
  const phases = list?.map((p, i) => checkPhase(c, p, `template.phases[${i}]`));
  if (phases && phases.every((p): p is ProjectPhase => p !== undefined)) {
    const ids = new Set<string>();
    phases.forEach((phase, i) => {
      if (ids.has(phase.id)) c.add(`template.phases[${i}].id`, "duplicate-id");
      ids.add(phase.id);
    });
    let referencesOk = true;
    phases.forEach((phase, i) => {
      for (const dep of phase.dependsOn) {
        if (!ids.has(dep)) {
          c.add(`template.phases[${i}].dependsOn`, "unknown-dependency");
          referencesOk = false;
        }
      }
    });
    if (referencesOk) {
      for (const id of findCycles(phases)) c.add(`template.phases[${phases.findIndex((p) => p.id === id)}].dependsOn`, "cycle");
    }
  }
  if (c.problems.length > 0) return { ok: false, problems: c.problems };
  return {
    ok: true,
    template: {
      schema: PROJECT_TEMPLATE_SCHEMA,
      id: obj.id as string,
      name: name!,
      description: description!,
      version: version!,
      houseRule: true,
      phases: phases as ProjectPhase[],
    },
  };
}

/** Validates a template and throws DomainError("invalid-template") listing its problems. */
export function assertTemplate(raw: unknown): ProjectTemplate {
  const result = validateTemplate(raw);
  if (!result.ok) throw new DomainError("invalid-template", `The project template is invalid: ${result.problems.join("; ")}`);
  return result.template;
}

function findPhase(template: ProjectTemplate, phaseId: string): ProjectPhase {
  const phase = typeof phaseId === "string" ? template.phases.find((p) => p.id === phaseId) : undefined;
  if (!phase) throw new DomainError("unknown-phase", "That phase is not part of this project.");
  return phase;
}

function phaseState(project: Project, phaseId: string): PhaseProgress {
  const state = hasOwn(project.phases, phaseId) ? project.phases[phaseId] : undefined;
  if (!state) throw new DomainError("unknown-phase", "That phase is not part of this project.");
  return state;
}

function assertMatches(project: Project, template: ProjectTemplate): void {
  if (project.templateId !== template.id || project.templateVersion !== template.version) {
    throw new DomainError("template-mismatch", "This project was created from a different template or template version.");
  }
}

export interface CreateProjectInput {
  id: string;
  rosterKey: string;
  name?: string;
  visibility: ProjectVisibility;
  worldTime: number;
}

/** Starts a project from a template. The template is revalidated first. */
export function createProject(template: ProjectTemplate, input: CreateProjectInput): Project {
  const valid = assertTemplate(template);
  if (!isId(input.id)) throw new DomainError("invalid-id", "A project needs a 16-character ID.");
  if (!isRosterKey(input.rosterKey)) throw new DomainError("invalid-roster", "Unknown roster key.");
  if (!(PROJECT_VISIBILITIES as readonly unknown[]).includes(input.visibility)) throw new DomainError("invalid-visibility", "Unknown visibility.");
  if (!isWorldTime(input.worldTime)) throw new DomainError("invalid-time", "World time must be whole seconds.");
  const name = input.name === undefined ? valid.name : sanitizeNote(input.name, PROJECT_LIMITS.nameLength);
  if (!name) throw new DomainError("invalid-name", "A project needs a name.");
  const phases: Record<string, PhaseProgress> = {};
  for (const phase of valid.phases) phases[phase.id] = { progress: 0, completed: false, completedAt: null };
  return {
    id: input.id,
    templateId: valid.id,
    templateVersion: valid.version,
    name,
    houseRule: true,
    rosterKey: input.rosterKey,
    visibility: input.visibility,
    phases,
    contributions: {},
    status: "active",
    rewardsGranted: [],
    revision: 0,
    createdWorldTime: input.worldTime,
    updatedWorldTime: input.worldTime,
  };
}

function dependenciesMet(project: Project, phase: ProjectPhase): boolean {
  return phase.dependsOn.every((dep) => hasOwn(project.phases, dep) && project.phases[dep]?.completed === true);
}

/** Phases that can be worked on now: not completed, with every dependency completed. Empty unless active. */
export function availablePhases(project: Project, template: ProjectTemplate): ProjectPhase[] {
  assertMatches(project, template);
  if (project.status !== "active") return [];
  return template.phases.filter((phase) => {
    const state = hasOwn(project.phases, phase.id) ? project.phases[phase.id] : undefined;
    return state !== undefined && !state.completed && dependenciesMet(project, phase);
  });
}

export interface ContributeInput {
  contributionId: string;
  phaseId: string;
  actorUuid: string;
  /** Must equal the phase's cadenceDays: one contribution is one check covering one cadence period. */
  days: number;
  degree: Degree;
  worldTime: number;
  operationId: string;
  /**
   * True when the caller already guarantees each contribution covers different days (the downtime
   * lane banks days and every check spends a cadence of them). The same actor may then contribute
   * more than once at one world time, for days worked without the clock moving.
   */
  repeatAllowed?: boolean;
}

export interface ContributeResult {
  project: Project;
  /** Progress actually applied. Zero for a duplicate; negative for a setback. */
  progressAdded: number;
  /** True only when this call completed the phase. */
  phaseCompleted: boolean;
  /** True only when this call completed the project. */
  projectCompleted: boolean;
}

function sameContribution(existing: Contribution, input: ContributeInput): boolean {
  return (
    existing.phaseId === input.phaseId &&
    existing.actorUuid === input.actorUuid &&
    existing.days === input.days &&
    existing.degree === input.degree &&
    existing.worldTime === input.worldTime &&
    existing.operationId === input.operationId
  );
}

/**
 * Records one check's worth of work on a phase. A contribution ID already on the project is a
 * receipt: replaying the same contribution changes nothing. Progress is floored at 0 and capped at
 * the phase target. A phase completes when its progress reaches the target and enough distinct
 * actors have contributed; the project completes when every phase has.
 */
export function contribute(project: Project, template: ProjectTemplate, input: ContributeInput): ContributeResult {
  if (!isId(input.contributionId)) throw new DomainError("invalid-id", "A contribution needs a 16-character ID.");
  if (hasOwn(project.contributions, input.contributionId)) {
    const existing = project.contributions[input.contributionId]!;
    if (!sameContribution(existing, input)) throw new DomainError("contribution-id-reused", "That contribution ID was already used for different work.");
    return { project, progressAdded: 0, phaseCompleted: false, projectCompleted: false };
  }
  assertMatches(project, template);
  if (project.status !== "active") throw new DomainError("project-not-active", "This project is no longer active.");
  const phase = findPhase(template, input.phaseId);
  const current = phaseState(project, phase.id);
  if (current.completed) throw new DomainError("phase-completed", "That phase is already complete.");
  if (!dependenciesMet(project, phase)) throw new DomainError("phase-locked", "Complete this phase's prerequisites first.");
  if (!isUuid(input.actorUuid)) throw new DomainError("invalid-actor", "The contributing actor is malformed.");
  if (!isCount(input.days) || input.days !== phase.cadenceDays) {
    throw new DomainError("invalid-days", `Each check on this phase covers exactly ${phase.cadenceDays} day(s).`);
  }
  if (!isDegree(input.degree)) throw new DomainError("invalid-degree", "Unknown degree of success.");
  if (!isWorldTime(input.worldTime)) throw new DomainError("invalid-time", "World time must be whole seconds.");
  if (!isId(input.operationId)) throw new DomainError("invalid-id", "A contribution needs an operation ID.");
  const existing = Object.values(project.contributions);
  if (existing.length >= PROJECT_LIMITS.contributionsPerProject) throw new DomainError("too-many-contributions", "This project has too many recorded checks.");
  const samePeriod = existing.filter((c) => c.phaseId === phase.id && c.worldTime === input.worldTime);
  if (input.repeatAllowed !== true && samePeriod.some((c) => c.actorUuid === input.actorUuid)) {
    throw new DomainError("duplicate-contributor", "That actor already contributed to this phase at this time.");
  }
  if (phase.maxContributorsPerCheck !== undefined && samePeriod.length >= phase.maxContributorsPerCheck) {
    throw new DomainError("too-many-contributors", "This phase already has the most contributors allowed for one check.");
  }

  const next = structuredClone(project);
  const state = next.phases[phase.id]!;
  const raw = phase.progressByDegree[input.degree];
  const newProgress = Math.min(phase.target, Math.max(0, state.progress + raw));
  const progressAdded = newProgress - state.progress;
  state.progress = newProgress;
  next.contributions[input.contributionId] = {
    id: input.contributionId,
    phaseId: phase.id,
    actorUuid: input.actorUuid,
    days: input.days,
    degree: input.degree,
    progress: progressAdded,
    worldTime: input.worldTime,
    operationId: input.operationId,
  };
  const contributors = new Set(Object.values(next.contributions).filter((c) => c.phaseId === phase.id).map((c) => c.actorUuid));
  let phaseCompleted = false;
  if (state.progress >= phase.target && contributors.size >= phase.requiredContributors) {
    state.completed = true;
    state.completedAt = input.worldTime;
    phaseCompleted = true;
  }
  let projectCompleted = false;
  if (phaseCompleted && template.phases.every((p) => next.phases[p.id]?.completed === true)) {
    next.status = "completed";
    projectCompleted = true;
  }
  next.revision += 1;
  next.updatedWorldTime = input.worldTime;
  return { project: next, progressAdded, phaseCompleted, projectCompleted };
}

function formatCopper(copper: number): string {
  const gp = Math.floor(copper / 100);
  const sp = Math.floor((copper % 100) / 10);
  const cp = copper % 10;
  const parts = [gp ? `${gp} gp` : "", sp ? `${sp} sp` : "", cp ? `${cp} cp` : ""].filter(Boolean);
  return parts.length ? parts.join(" ") : "0 cp";
}

function stepId(prefix: string, index: number, phaseId: string): string {
  return `${prefix}-${index + 1}-${phaseId}`.slice(0, 40).replace(/-+$/, "");
}

function assertActor(actorUuid: string, who: string): void {
  if (!isUuid(actorUuid)) throw new DomainError("invalid-target", `${who} is malformed.`);
}

/**
 * Steps that hand out a completed phase's rewards, at most once per phase. The phase is recorded in
 * `rewardsGranted` in the returned project; a second call returns no steps. Persist the returned
 * project in the same write that opens the operation for these steps.
 */
export function rewardSteps(project: Project, template: ProjectTemplate, phaseId: string, recipientActorUuid: string): { steps: StepPlan[]; project: Project } {
  assertMatches(project, template);
  const phase = findPhase(template, phaseId);
  if (!phaseState(project, phase.id).completed) throw new DomainError("phase-not-completed", "Rewards are given when the phase is complete.");
  if (project.rewardsGranted.includes(phase.id)) return { steps: [], project };
  assertActor(recipientActorUuid, "The reward recipient");
  const steps = phase.rewards.map((reward, i): StepPlan => {
    const id = stepId("reward", i, phase.id);
    switch (reward.type) {
      case "currency":
        return { id, kind: "add-coins", targetUuid: recipientActorUuid, label: `Add ${formatCopper(reward.copper)} project reward (${phase.name}).`, params: { copper: reward.copper, reason: "project-reward" } };
      case "item":
        return { id, kind: "create-item", targetUuid: recipientActorUuid, label: `Give ${reward.quantity} × ${reward.itemUuid} as a project reward (${phase.name}).`, params: { itemUuid: reward.itemUuid, quantity: reward.quantity } };
      case "note":
        return { id, kind: "manual", targetUuid: recipientActorUuid, label: reward.text.slice(0, 300), params: { text: reward.text } };
    }
  });
  const next = structuredClone(project);
  next.rewardsGranted.push(phase.id);
  next.revision += 1;
  return { steps, project: next };
}

/**
 * Steps that charge a phase's costs. Currency is removed automatically; items and notes are manual
 * steps because removing an item must be confirmed by the GM.
 */
export function costSteps(template: ProjectTemplate, phaseId: string, payerActorUuid: string): StepPlan[] {
  const phase = findPhase(template, phaseId);
  assertActor(payerActorUuid, "The paying actor");
  return phase.costs.map((cost, i): StepPlan => {
    const id = stepId("cost", i, phase.id);
    switch (cost.type) {
      case "currency":
        return { id, kind: "remove-coins", targetUuid: payerActorUuid, label: `Remove ${formatCopper(cost.copper)} for the project (${phase.name}).`, params: { copper: cost.copper, reason: "project-cost" } };
      case "item":
        return { id, kind: "manual", targetUuid: payerActorUuid, label: `Remove ${cost.quantity} × ${cost.itemUuid} for the project (${phase.name}).`, params: { itemUuid: cost.itemUuid, quantity: cost.quantity } };
      case "note":
        return { id, kind: "manual", targetUuid: payerActorUuid, label: cost.text.slice(0, 300), params: { text: cost.text } };
    }
  });
}

/** Cancels an active project. Cancelling a cancelled project changes nothing; a completed one cannot be cancelled. */
export function cancelProject(project: Project, worldTime: number): Project {
  if (project.status === "cancelled") return project;
  if (project.status === "completed") throw new DomainError("project-completed", "A completed project cannot be cancelled.");
  if (!isWorldTime(worldTime)) throw new DomainError("invalid-time", "World time must be whole seconds.");
  return { ...structuredClone(project), status: "cancelled", revision: project.revision + 1, updatedWorldTime: worldTime };
}

function corrupt(path: string, problem: string): never {
  throw new DomainError("corrupt-state", `Stored project is invalid at ${path}: ${problem}`);
}

const PROJECT_KEYS = [
  "id",
  "templateId",
  "templateVersion",
  "name",
  "houseRule",
  "rosterKey",
  "visibility",
  "phases",
  "contributions",
  "status",
  "rewardsGranted",
  "revision",
  "createdWorldTime",
  "updatedWorldTime",
];

function strictKeys(raw: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(raw)) if (!allowed.includes(key)) corrupt(`${path}.${key}`, "unknown key");
}

/** Parses a stored project into a fresh, validated copy. Throws DomainError("corrupt-state"). */
export function parseProject(raw: unknown): Project {
  if (!isPlainObject(raw)) corrupt("project", "expected an object");
  strictKeys(raw, PROJECT_KEYS, "project");
  if (!isId(raw.id) || !isId(raw.templateId)) corrupt("project.id", "expected IDs");
  if (!isCount(raw.templateVersion) || raw.templateVersion < 1) corrupt("project.templateVersion", "expected a version");
  if (typeof raw.name !== "string" || raw.name.length > PROJECT_LIMITS.nameLength) corrupt("project.name", "expected a name");
  if (raw.houseRule !== true) corrupt("project.houseRule", "projects are always house rules");
  if (!isRosterKey(raw.rosterKey)) corrupt("project.rosterKey", "invalid roster key");
  if (!(PROJECT_VISIBILITIES as readonly unknown[]).includes(raw.visibility)) corrupt("project.visibility", "unknown visibility");
  if (!(PROJECT_STATUSES as readonly unknown[]).includes(raw.status)) corrupt("project.status", "unknown status");
  if (!isCount(raw.revision)) corrupt("project.revision", "expected a count");
  if (!isWorldTime(raw.createdWorldTime) || !isWorldTime(raw.updatedWorldTime)) corrupt("project", "expected whole seconds");
  if (!isPlainObject(raw.phases)) corrupt("project.phases", "expected an object");
  const phases: Record<string, PhaseProgress> = {};
  for (const [id, value] of Object.entries(raw.phases)) {
    const path = `project.phases.${id}`;
    if (!PHASE_ID.test(id) || RESERVED_IDS.has(id)) corrupt(path, "invalid phase ID");
    if (!isPlainObject(value)) corrupt(path, "expected an object");
    strictKeys(value, ["progress", "completed", "completedAt"], path);
    if (!isCount(value.progress) || value.progress > PROJECT_LIMITS.maxTarget) corrupt(`${path}.progress`, "expected progress");
    if (typeof value.completed !== "boolean") corrupt(`${path}.completed`, "expected a boolean");
    if (!(value.completedAt === null || isWorldTime(value.completedAt))) corrupt(`${path}.completedAt`, "expected whole seconds or null");
    if (value.completed !== (value.completedAt !== null)) corrupt(path, "completion time does not match completion");
    phases[id] = { progress: value.progress, completed: value.completed, completedAt: value.completedAt };
  }
  if (!isPlainObject(raw.contributions)) corrupt("project.contributions", "expected an object");
  const entries = Object.entries(raw.contributions);
  if (entries.length > PROJECT_LIMITS.contributionsPerProject) corrupt("project.contributions", "too many");
  const contributions: Record<string, Contribution> = {};
  for (const [id, value] of entries) {
    const path = `project.contributions.${id}`;
    if (!isPlainObject(value)) corrupt(path, "expected an object");
    strictKeys(value, ["id", "phaseId", "actorUuid", "days", "degree", "progress", "worldTime", "operationId"], path);
    if (value.id !== id || !isId(id)) corrupt(`${path}.id`, "ID does not match its key");
    if (typeof value.phaseId !== "string" || !hasOwn(phases, value.phaseId)) corrupt(`${path}.phaseId`, "unknown phase");
    if (!isUuid(value.actorUuid)) corrupt(`${path}.actorUuid`, "expected a UUID");
    if (!isCount(value.days) || value.days < 1 || value.days > PROJECT_LIMITS.maxCadenceDays) corrupt(`${path}.days`, "expected days");
    if (!isDegree(value.degree)) corrupt(`${path}.degree`, "expected a degree");
    if (typeof value.progress !== "number" || !Number.isSafeInteger(value.progress) || Math.abs(value.progress) > PROJECT_LIMITS.maxTarget) {
      corrupt(`${path}.progress`, "expected whole progress");
    }
    if (!isWorldTime(value.worldTime)) corrupt(`${path}.worldTime`, "expected whole seconds");
    if (!isId(value.operationId)) corrupt(`${path}.operationId`, "expected an ID");
    contributions[id] = {
      id,
      phaseId: value.phaseId,
      actorUuid: value.actorUuid,
      days: value.days,
      degree: value.degree,
      progress: value.progress,
      worldTime: value.worldTime,
      operationId: value.operationId,
    };
  }
  if (!Array.isArray(raw.rewardsGranted) || !raw.rewardsGranted.every((p) => typeof p === "string" && hasOwn(phases, p))) {
    corrupt("project.rewardsGranted", "expected phase IDs");
  }
  return {
    id: raw.id,
    templateId: raw.templateId,
    templateVersion: raw.templateVersion,
    name: sanitizeNote(raw.name, PROJECT_LIMITS.nameLength),
    houseRule: true,
    rosterKey: raw.rosterKey,
    visibility: raw.visibility as ProjectVisibility,
    phases,
    contributions,
    status: raw.status as ProjectStatus,
    rewardsGranted: [...new Set(raw.rewardsGranted as string[])],
    revision: raw.revision,
    createdWorldTime: raw.createdWorldTime,
    updatedWorldTime: raw.updatedWorldTime,
  };
}
