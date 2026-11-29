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
 * Time model (template schema 2): a phase needs a number of WORK-DAYS. Every downtime day a
 * character spends on it is one work-day, so several characters working at once finish it sooner,
 * while each of them spends only their own days (the world clock is not involved). Every
 * `checkEvery` work-days a character makes a check, and the degree scales the work those days count
 * for (`workByDegree`, in percent: by default a critical success counts 150%, a success 100%, a
 * failure nothing and a critical failure sets the phase back by half). Progress is kept in
 * hundredths of a work-day so those percentages stay exact.
 *
 * Materials: each project has a STOCKPILE that party members put coins and items into (taken from
 * their sheets by an operation). Starting a phase uses its materials from the stockpile; a phase
 * with materials cannot be worked on before it is started.
 *
 * Requirements (a skill rank, a level, a feat, a tool held or worn) are checked against each
 * character working on the phase.
 *
 * Every operation here is pure: it never mutates its input and returns a new project.
 */

export const PROJECT_TEMPLATE_SCHEMA = 2;

/** Progress units per work-day: progress is kept in hundredths of a work-day. */
export const WORK_UNIT = 100;

export const PROJECT_LIMITS = Object.freeze({
  phases: 50,
  skillsPerPhase: 20,
  entriesPerList: 20,
  requirementsPerPhase: 10,
  nameLength: 100,
  descriptionLength: 2000,
  phaseDescriptionLength: 500,
  noteLength: 500,
  maxWorkDays: 3650,
  maxCheckEvery: 365,
  maxPercent: 500,
  maxContributors: 20,
  maxFixedDc: 100,
  minLevel: -1,
  maxLevel: 25,
  maxItemQuantity: 9999,
  /** Bounds the size of a stored project. */
  contributionsPerProject: 5000,
  depositsPerProject: 1000,
  // Schema 1 limits, used to read old templates.
  maxProgressStep: 1000,
  maxTarget: 100_000,
  maxCadenceDays: 365,
});

export const PROJECT_DC_ADJUSTMENTS = ["incredibly-easy", "very-easy", "easy", "normal", "hard", "very-hard", "incredibly-hard"] as const;
export type ProjectDcAdjustment = (typeof PROJECT_DC_ADJUSTMENTS)[number];

/** Describes how a phase's DC is chosen. The level-based DC itself is computed elsewhere. */
export type ProjectDc =
  | { type: "fixed"; value: number }
  | { type: "level"; level: number; adjustment: ProjectDcAdjustment }
  | { type: "gm" };

/** A reward entry. Currency is integer copper; an item is a compendium (or world) item UUID. */
export type ProjectEntry =
  | { type: "currency"; copper: number }
  | { type: "item"; itemUuid: string; quantity: number }
  | { type: "note"; text: string };
export type ProjectReward = ProjectEntry;

/**
 * A material a phase uses from the stockpile when it starts. Items are matched by the system's item
 * slug (e.g. "lumber"), whatever compendium they came from. A note is a reminder for the GM.
 */
export type ProjectMaterial = { type: "currency"; copper: number } | { type: "item"; slug: string; name: string; quantity: number } | { type: "note"; text: string };

/** Proficiency ranks: 1 trained, 2 expert, 3 master, 4 legendary. */
export type ProficiencyRank = 1 | 2 | 3 | 4;

/**
 * What a character working on a phase must have. `skill: "used"` means the skill they make the
 * phase's checks with. An item must be held or worn.
 */
export type ProjectRequirement =
  | { type: "skill-rank"; skill: string; rank: ProficiencyRank }
  | { type: "level"; min: number }
  | { type: "feat"; slug: string; name: string }
  | { type: "item"; slug: string; name: string };

/** Percent of the work-days a check covers, by degree: [critical failure, failure, success, critical success]. */
export type WorkByDegree = [number, number, number, number];

export const DEFAULT_WORK_BY_DEGREE: WorkByDegree = [-50, 0, 100, 150];

export interface ProjectPhase {
  id: string;
  name: string;
  description: string;
  /** Phase IDs that must be completed before this phase can be worked on. */
  dependsOn: string[];
  /** Statistic slugs allowed for this phase's checks. */
  skills: string[];
  dc: ProjectDc;
  /** Work-days the phase needs in total, from everyone working on it. */
  workDays: number;
  /** Work-days a character works between checks. */
  checkEvery: number;
  workByDegree: WorkByDegree;
  materials: ProjectMaterial[];
  requirements: ProjectRequirement[];
  rewards: ProjectReward[];
  /** Distinct characters who must have worked on it before it can complete. */
  requiredContributors: number;
  /** Most characters who may work on it at once. */
  maxWorkers?: number;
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
  /** Hundredths of a work-day. */
  progress: number;
  completed: boolean;
  completedAt: number | null;
  /** True once the phase was started and its materials taken from the stockpile. */
  started: boolean;
}

export interface Contribution {
  id: string;
  phaseId: string;
  actorUuid: string;
  /** Work-days the check covered. */
  days: number;
  degree: Degree;
  /** Progress actually applied (hundredths of a work-day) after capping. Negative for a setback. */
  progress: number;
  worldTime: number;
  operationId: string;
}

/** Coins or an item put into the stockpile by one step of an operation. */
export interface Deposit {
  id: string;
  actorUuid: string;
  /** The operation and step that take it from the character's sheet. */
  operationId: string;
  stepId: string;
  /** Counted in the stockpile only once the step is done; void when it was skipped or cancelled. */
  status: "pending" | "done" | "void";
  copper: number;
  slug: string | null;
  name: string;
  quantity: number;
  worldTime: number;
}

/** Materials a started phase used from the stockpile. */
export interface MaterialUse {
  copper: number;
  items: Record<string, number>;
}

export interface Stockpile {
  deposits: Record<string, Deposit>;
  used: Record<string, MaterialUse>;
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
  /** Only "public" projects may be stored in world state; "gm" is reserved for GM-only storage. */
  visibility: ProjectVisibility;
  phases: Record<string, PhaseProgress>;
  contributions: Record<string, Contribution>;
  stockpile: Stockpile;
  status: ProjectStatus;
  /** Phase IDs whose rewards were granted. Guards against giving them twice. */
  rewardsGranted: string[];
  revision: number;
  createdWorldTime: number;
  updatedWorldTime: number;
}

export type TemplateValidation = { ok: true; template: ProjectTemplate } | { ok: false; problems: string[] };

const PHASE_ID = /^[a-z0-9-]{1,40}$/;
const SKILL_SLUG = /^[a-z0-9-]{1,60}$/;
const ITEM_SLUG = /^[a-z0-9-]{1,80}$/;
/** Valid slugs that would collide with Object.prototype members when used as record keys. */
const RESERVED_IDS: ReadonlySet<string> = new Set(["constructor", "prototype"]);

const TEMPLATE_KEYS = ["schema", "id", "name", "description", "version", "houseRule", "phases"];
const PHASE_KEYS = [
  "id",
  "name",
  "description",
  "dependsOn",
  "skills",
  "dc",
  "workDays",
  "checkEvery",
  "workByDegree",
  "materials",
  "requirements",
  "rewards",
  "requiredContributors",
  "maxWorkers",
];
const PHASE_KEYS_V1 = ["id", "name", "dependsOn", "skills", "dc", "cadenceDays", "progressByDegree", "target", "costs", "rewards", "requiredContributors", "maxContributorsPerCheck"];
const ENTRY_KEYS: Record<ProjectEntry["type"], string[]> = {
  currency: ["type", "copper"],
  item: ["type", "itemUuid", "quantity"],
  note: ["type", "text"],
};
const MATERIAL_KEYS: Record<ProjectMaterial["type"], string[]> = {
  currency: ["type", "copper"],
  item: ["type", "slug", "name", "quantity"],
  note: ["type", "text"],
};
const REQUIREMENT_KEYS: Record<ProjectRequirement["type"], string[]> = {
  "skill-rank": ["type", "skill", "rank"],
  level: ["type", "min"],
  feat: ["type", "slug", "name"],
  item: ["type", "slug", "name"],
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

function checkMaterial(c: Checker, raw: unknown, path: string): ProjectMaterial | undefined {
  if (!isPlainObject(raw)) return c.add(path, "expected-object");
  const type = dataValue(raw, "type");
  if (type !== "currency" && type !== "item" && type !== "note") return c.add(`${path}.type`, "unknown-type");
  const obj = c.object(raw, path, MATERIAL_KEYS[type]);
  if (!obj) return undefined;
  if (type === "currency") {
    const copper = c.int(obj.copper, `${path}.copper`, 1, Number.MAX_SAFE_INTEGER);
    return copper === undefined ? undefined : { type, copper };
  }
  if (type === "item") {
    const slug = c.slug(obj.slug, `${path}.slug`, ITEM_SLUG);
    const name = c.text(obj.name, `${path}.name`, PROJECT_LIMITS.nameLength);
    const quantity = c.int(obj.quantity, `${path}.quantity`, 1, PROJECT_LIMITS.maxItemQuantity);
    return slug === undefined || name === undefined || quantity === undefined ? undefined : { type, slug, name, quantity };
  }
  const text = c.text(obj.text, `${path}.text`, PROJECT_LIMITS.noteLength);
  return text === undefined ? undefined : { type, text };
}

function checkRequirement(c: Checker, raw: unknown, path: string): ProjectRequirement | undefined {
  if (!isPlainObject(raw)) return c.add(path, "expected-object");
  const type = dataValue(raw, "type");
  if (type !== "skill-rank" && type !== "level" && type !== "feat" && type !== "item") return c.add(`${path}.type`, "unknown-type");
  const obj = c.object(raw, path, REQUIREMENT_KEYS[type]);
  if (!obj) return undefined;
  if (type === "skill-rank") {
    const skill = obj.skill === "used" ? "used" : c.slug(obj.skill, `${path}.skill`, SKILL_SLUG);
    const rank = c.int(obj.rank, `${path}.rank`, 1, 4);
    return skill === undefined || rank === undefined ? undefined : { type, skill, rank: rank as ProficiencyRank };
  }
  if (type === "level") {
    const min = c.int(obj.min, `${path}.min`, PROJECT_LIMITS.minLevel, PROJECT_LIMITS.maxLevel);
    return min === undefined ? undefined : { type, min };
  }
  const slug = c.slug(obj.slug, `${path}.slug`, ITEM_SLUG);
  const name = c.text(obj.name, `${path}.name`, PROJECT_LIMITS.nameLength);
  return slug === undefined || name === undefined ? undefined : { type, slug, name };
}

function checkList<T>(c: Checker, raw: unknown, path: string, max: number, each: (c: Checker, raw: unknown, path: string) => T | undefined): T[] | undefined {
  const list = c.array(raw, path, max);
  if (!list) return undefined;
  const items = list.map((entry, i) => each(c, entry, `${path}[${i}]`));
  return items.every((e): e is T => e !== undefined) ? items : undefined;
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
  const description = c.text(obj.description, `${path}.description`, PROJECT_LIMITS.phaseDescriptionLength, true);
  const dependsOn = checkSlugList(c, obj.dependsOn, `${path}.dependsOn`, PHASE_ID, PROJECT_LIMITS.phases, 0);
  const skills = checkSlugList(c, obj.skills, `${path}.skills`, SKILL_SLUG, PROJECT_LIMITS.skillsPerPhase, 1);
  const dc = checkDc(c, obj.dc, `${path}.dc`);
  const workDays = c.int(obj.workDays, `${path}.workDays`, 1, PROJECT_LIMITS.maxWorkDays);
  const checkEvery = c.int(obj.checkEvery, `${path}.checkEvery`, 1, PROJECT_LIMITS.maxCheckEvery);
  const rawWork = c.array(obj.workByDegree, `${path}.workByDegree`, 4, 4);
  const work = rawWork?.map((p, i) => c.int(p, `${path}.workByDegree[${i}]`, -PROJECT_LIMITS.maxPercent, PROJECT_LIMITS.maxPercent));
  const materials = checkList(c, obj.materials, `${path}.materials`, PROJECT_LIMITS.entriesPerList, checkMaterial);
  const requirements = checkList(c, obj.requirements, `${path}.requirements`, PROJECT_LIMITS.requirementsPerPhase, checkRequirement);
  const rewards = checkEntries(c, obj.rewards, `${path}.rewards`);
  const requiredContributors = c.int(obj.requiredContributors, `${path}.requiredContributors`, 1, PROJECT_LIMITS.maxContributors);
  const maxWorkers = obj.maxWorkers === undefined ? undefined : c.int(obj.maxWorkers, `${path}.maxWorkers`, 1, PROJECT_LIMITS.maxContributors);
  if (materials) {
    const slugs = materials.filter((m) => m.type === "item").map((m) => (m as { slug: string }).slug);
    if (new Set(slugs).size !== slugs.length) c.add(`${path}.materials`, "duplicate-item");
    if (materials.filter((m) => m.type === "currency").length > 1) c.add(`${path}.materials`, "duplicate-currency");
  }
  if (maxWorkers !== undefined && requiredContributors !== undefined && maxWorkers < requiredContributors) c.add(`${path}.maxWorkers`, "below-required-contributors");
  if (c.problems.length > before) return undefined;
  const phase: ProjectPhase = {
    id: id!,
    name: name!,
    description: description!,
    dependsOn: dependsOn!,
    skills: skills!,
    dc: dc!,
    workDays: workDays!,
    checkEvery: checkEvery!,
    workByDegree: work as WorkByDegree,
    materials: materials!,
    requirements: requirements!,
    rewards: rewards!,
    requiredContributors: requiredContributors!,
  };
  if (maxWorkers !== undefined) phase.maxWorkers = maxWorkers;
  return phase;
}

/* ---------------------------------------- Schema 1 (read and upgraded) ---------------------------------------- */

interface PhaseV1 {
  id: string;
  name: string;
  dependsOn: string[];
  skills: string[];
  dc: ProjectDc;
  cadenceDays: number;
  progressByDegree: [number, number, number, number];
  target: number;
  costs: ProjectEntry[];
  rewards: ProjectEntry[];
  requiredContributors: number;
  maxContributorsPerCheck?: number;
}

function checkPhaseV1(c: Checker, raw: unknown, path: string): PhaseV1 | undefined {
  const obj = c.object(raw, path, PHASE_KEYS_V1);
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
  return {
    id: id!,
    name: name!,
    dependsOn: dependsOn!,
    skills: skills!,
    dc: dc!,
    cadenceDays: cadenceDays!,
    progressByDegree: progress as [number, number, number, number],
    target: target!,
    costs: costs!,
    rewards: rewards!,
    requiredContributors: requiredContributors!,
    ...(maxPerCheck !== undefined ? { maxContributorsPerCheck: maxPerCheck } : {}),
  };
}

/**
 * Converts a schema 1 phase. Its length becomes the work-days that its target took with successes
 * only; each check still covers its cadence; the progress per degree becomes a percentage of a
 * success. Item costs had no slug to match against the stockpile, so they become notes.
 */
export function upgradePhaseV1(p: PhaseV1): ProjectPhase {
  const success = p.progressByDegree[2];
  const checks = Math.max(1, Math.ceil(p.target / Math.max(1, success)));
  const clampPct = (v: number) => Math.max(-PROJECT_LIMITS.maxPercent, Math.min(PROJECT_LIMITS.maxPercent, v));
  const phase: ProjectPhase = {
    id: p.id,
    name: p.name,
    description: "",
    dependsOn: [...p.dependsOn],
    skills: [...p.skills],
    dc: structuredClone(p.dc),
    workDays: Math.min(PROJECT_LIMITS.maxWorkDays, checks * p.cadenceDays),
    checkEvery: Math.min(PROJECT_LIMITS.maxCheckEvery, p.cadenceDays),
    workByDegree: success > 0 ? (p.progressByDegree.map((v) => clampPct(Math.round((v / success) * 100))) as WorkByDegree) : [...DEFAULT_WORK_BY_DEGREE],
    materials: p.costs
      .filter((cost) => !(cost.type === "currency" && cost.copper === 0))
      .map((cost): ProjectMaterial => (cost.type === "item" ? { type: "note", text: `${cost.quantity} × ${cost.itemUuid}` } : structuredClone(cost))),
    requirements: [],
    rewards: structuredClone(p.rewards),
    requiredContributors: p.requiredContributors,
  };
  if (p.maxContributorsPerCheck !== undefined) phase.maxWorkers = Math.max(p.maxContributorsPerCheck, p.requiredContributors);
  return phase;
}

/** Returns the IDs of phases on a dependency cycle, found by depth-first search. Self-dependency is a cycle. */
function findCycles(phases: readonly { id: string; dependsOn: string[] }[]): string[] {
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
 * dependencies must reference existing phases and must not form a cycle. A schema 1 template is
 * validated by the old rules and returned converted to schema 2 (same ID and version).
 */
export function validateTemplate(raw: unknown): TemplateValidation {
  const c = new Checker();
  const obj = c.object(raw, "template", TEMPLATE_KEYS);
  if (!obj) return { ok: false, problems: c.problems };
  const schema = obj.schema;
  if (schema !== PROJECT_TEMPLATE_SCHEMA && schema !== 1) c.add("template.schema", "unsupported-schema");
  if (!isId(obj.id)) c.add("template.id", "invalid-id");
  const name = c.text(obj.name, "template.name", PROJECT_LIMITS.nameLength);
  const description = c.text(obj.description, "template.description", PROJECT_LIMITS.descriptionLength, true);
  const version = c.int(obj.version, "template.version", 1, Number.MAX_SAFE_INTEGER);
  if (obj.houseRule !== true) c.add("template.houseRule", "must-be-house-rule");
  const list = c.array(obj.phases, "template.phases", PROJECT_LIMITS.phases, 1);
  const phases =
    schema === 1
      ? list?.map((p, i) => {
          const v1 = checkPhaseV1(c, p, `template.phases[${i}]`);
          return v1 ? upgradePhaseV1(v1) : undefined;
        })
      : list?.map((p, i) => checkPhase(c, p, `template.phases[${i}]`));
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

export function findPhase(template: ProjectTemplate, phaseId: string): ProjectPhase {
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

/** True when a phase uses materials, so it must be started before work on it counts. */
export function needsStart(phase: ProjectPhase): boolean {
  return phase.materials.length > 0;
}

/** Work a phase needs, in hundredths of a work-day. */
export function phaseTarget(phase: ProjectPhase): number {
  return phase.workDays * WORK_UNIT;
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
  for (const phase of valid.phases) phases[phase.id] = { progress: 0, completed: false, completedAt: null, started: !needsStart(phase) };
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
    stockpile: { deposits: {}, used: {} },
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

/** Phases that are unlocked and not complete (they may still need starting). Empty unless active. */
export function openPhases(project: Project, template: ProjectTemplate): ProjectPhase[] {
  assertMatches(project, template);
  if (project.status !== "active") return [];
  return template.phases.filter((phase) => {
    const state = hasOwn(project.phases, phase.id) ? project.phases[phase.id] : undefined;
    return state !== undefined && !state.completed && dependenciesMet(project, phase);
  });
}

/** Phases that can be worked on now: unlocked, not complete and started. */
export function availablePhases(project: Project, template: ProjectTemplate): ProjectPhase[] {
  return openPhases(project, template).filter((phase) => project.phases[phase.id]?.started === true);
}

/* ---------------------------------------- Stockpile ---------------------------------------- */

/** What the stockpile holds now: done deposits less what started phases used. */
export function stockpileTotals(project: Project): { copper: number; items: Record<string, { name: string; quantity: number }> } {
  let copper = 0;
  const items: Record<string, { name: string; quantity: number }> = {};
  for (const deposit of Object.values(project.stockpile.deposits)) {
    if (deposit.status !== "done") continue;
    copper += deposit.copper;
    if (deposit.slug) {
      const entry = (items[deposit.slug] ??= { name: deposit.name, quantity: 0 });
      entry.quantity += deposit.quantity;
    }
  }
  for (const use of Object.values(project.stockpile.used)) {
    copper -= use.copper;
    for (const [slug, quantity] of Object.entries(use.items)) {
      const entry = (items[slug] ??= { name: slug, quantity: 0 });
      entry.quantity -= quantity;
    }
  }
  for (const [slug, entry] of Object.entries(items)) if (entry.quantity <= 0) delete items[slug];
  return { copper, items };
}

/** Materials a phase still lacks in the stockpile. Empty when it can start. */
export function missingMaterials(project: Project, phase: ProjectPhase): ProjectMaterial[] {
  const totals = stockpileTotals(project);
  const missing: ProjectMaterial[] = [];
  for (const material of phase.materials) {
    if (material.type === "currency" && totals.copper < material.copper) missing.push({ type: "currency", copper: material.copper - totals.copper });
    if (material.type === "item") {
      const have = totals.items[material.slug]?.quantity ?? 0;
      if (have < material.quantity) missing.push({ ...material, quantity: material.quantity - have });
    }
  }
  return missing;
}

/** Starts a phase: its materials are taken from the stockpile. */
export function startPhase(project: Project, template: ProjectTemplate, phaseId: string, worldTime: number): Project {
  assertMatches(project, template);
  if (project.status !== "active") throw new DomainError("project-not-active", "This project is no longer active.");
  const phase = findPhase(template, phaseId);
  const state = phaseState(project, phase.id);
  if (state.completed) throw new DomainError("phase-completed", "That phase is already complete.");
  if (state.started) throw new DomainError("phase-started", "That phase was already started.");
  if (!dependenciesMet(project, phase)) throw new DomainError("phase-locked", "Complete this phase's prerequisites first.");
  if (missingMaterials(project, phase).length > 0) throw new DomainError("materials-missing", "The stockpile does not hold this phase's materials yet.");
  const next = structuredClone(project);
  const use: MaterialUse = { copper: 0, items: {} };
  for (const material of phase.materials) {
    if (material.type === "currency") use.copper += material.copper;
    if (material.type === "item") use.items[material.slug] = (use.items[material.slug] ?? 0) + material.quantity;
  }
  next.stockpile.used[phase.id] = use;
  next.phases[phase.id]!.started = true;
  next.revision += 1;
  next.updatedWorldTime = worldTime;
  return next;
}

export interface DepositInput {
  actorUuid: string;
  copper: number;
  items: readonly { slug: string; name: string; quantity: number }[];
}

/**
 * Records what a character puts into the stockpile, as pending deposits, and the steps that take it
 * from their sheet. The deposits count once their steps are done (settleDeposits).
 */
export function openDeposits(project: Project, input: DepositInput, ids: { operationId: string; newId: () => string }, worldTime: number): { project: Project; steps: StepPlan[] } {
  if (project.status !== "active") throw new DomainError("project-not-active", "This project is no longer active.");
  if (!isUuid(input.actorUuid)) throw new DomainError("invalid-actor", "The character is malformed.");
  if (!Number.isSafeInteger(input.copper) || input.copper < 0) throw new DomainError("invalid-amount", "Coins must be a whole number.");
  if (input.items.length > PROJECT_LIMITS.entriesPerList) throw new DomainError("too-many", "Put in at most 20 kinds of item at once.");
  if (input.copper === 0 && input.items.length === 0) throw new DomainError("nothing-to-deposit", "Choose coins or items to put in.");
  if (Object.keys(project.stockpile.deposits).length + input.items.length + 1 > PROJECT_LIMITS.depositsPerProject) {
    throw new DomainError("too-many", "This project's stockpile has too many entries.");
  }
  const next = structuredClone(project);
  const steps: StepPlan[] = [];
  const add = (step: StepPlan, deposit: Omit<Deposit, "id" | "operationId" | "stepId" | "status" | "worldTime" | "actorUuid">) => {
    steps.push(step);
    const id = ids.newId();
    next.stockpile.deposits[id] = { id, actorUuid: input.actorUuid, operationId: ids.operationId, stepId: step.id, status: "pending", worldTime, ...deposit };
  };
  if (input.copper > 0) {
    add(
      { id: "stockpile-coins", kind: "remove-coins", targetUuid: input.actorUuid, label: `Remove ${formatCopper(input.copper)} for the project stockpile (${project.name}).`, params: { copper: input.copper, reason: "project-stockpile" } },
      { copper: input.copper, slug: null, name: "", quantity: 0 },
    );
  }
  input.items.forEach((item, i) => {
    if (!ITEM_SLUG.test(item.slug)) throw new DomainError("invalid-item", "An item has no usable slug.");
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > PROJECT_LIMITS.maxItemQuantity) throw new DomainError("invalid-amount", "Quantities must be whole numbers.");
    const name = sanitizeNote(item.name, PROJECT_LIMITS.nameLength) || item.slug;
    add(
      { id: `stockpile-item-${i + 1}`, kind: "remove-item", targetUuid: input.actorUuid, label: `Remove ${item.quantity} × ${name} for the project stockpile (${project.name}).`, params: { slug: item.slug, quantity: item.quantity } },
      { copper: 0, slug: item.slug, name, quantity: item.quantity },
    );
  });
  next.revision += 1;
  next.updatedWorldTime = worldTime;
  return { project: next, steps };
}

/**
 * Brings deposits in line with their steps: done steps count, skipped steps (or a cancelled
 * operation) void the deposit, anything else stays pending. Returns the same object when unchanged.
 */
export function settleDeposits(project: Project, operation: { id: string; status: string; steps: readonly { id: string; status: string }[] }): Project {
  let next: Project | null = null;
  for (const deposit of Object.values(project.stockpile.deposits)) {
    if (deposit.operationId !== operation.id || deposit.status !== "pending") continue;
    const step = operation.steps.find((s) => s.id === deposit.stepId);
    const status = step?.status === "done" ? "done" : step?.status === "skipped" || operation.status === "cancelled" || !step ? "void" : "pending";
    if (status === "pending") continue;
    next ??= structuredClone(project);
    next.stockpile.deposits[deposit.id]!.status = status;
  }
  if (!next) return project;
  next.revision += 1;
  return next;
}

/* ---------------------------------------- Work ---------------------------------------- */

export interface ContributeInput {
  contributionId: string;
  phaseId: string;
  actorUuid: string;
  /**
   * Work-days the check covers: the phase's checkEvery, or fewer when that is all the phase still
   * needs.
   */
  days: number;
  degree: Degree;
  worldTime: number;
  operationId: string;
}

export interface ContributeResult {
  project: Project;
  /** Progress actually applied (hundredths of a work-day). Zero for a duplicate; negative for a setback. */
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

/** Whole work-days a phase still needs. */
export function remainingWorkDays(project: Project, phase: ProjectPhase): number {
  const state = hasOwn(project.phases, phase.id) ? project.phases[phase.id] : undefined;
  return Math.max(0, Math.ceil((phaseTarget(phase) - (state?.progress ?? 0)) / WORK_UNIT));
}

/** Work-days the next check covers. */
export function nextCheckDays(project: Project, phase: ProjectPhase): number {
  return Math.max(1, Math.min(phase.checkEvery, remainingWorkDays(project, phase)));
}

/**
 * Records one check's worth of work on a phase. A contribution ID already on the project is a
 * receipt: replaying the same contribution changes nothing. Progress is the days covered times the
 * degree's percentage, floored at 0 and capped at the phase's work-days. A phase completes when its
 * work is done and enough distinct characters have worked on it; the project completes when every
 * phase has.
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
  if (!current.started) throw new DomainError("phase-not-started", "Start the phase first: its materials come from the stockpile.");
  if (!isUuid(input.actorUuid)) throw new DomainError("invalid-actor", "The contributing actor is malformed.");
  const allowed = nextCheckDays(project, phase);
  if (!isCount(input.days) || input.days < 1 || input.days > phase.checkEvery || (input.days !== phase.checkEvery && input.days < allowed)) {
    throw new DomainError("invalid-days", `Each check on this phase covers ${phase.checkEvery} work-day(s), or what is left.`);
  }
  if (!isDegree(input.degree)) throw new DomainError("invalid-degree", "Unknown degree of success.");
  if (!isWorldTime(input.worldTime)) throw new DomainError("invalid-time", "World time must be whole seconds.");
  if (!isId(input.operationId)) throw new DomainError("invalid-id", "A contribution needs an operation ID.");
  const existing = Object.values(project.contributions);
  if (existing.length >= PROJECT_LIMITS.contributionsPerProject) throw new DomainError("too-many-contributions", "This project has too many recorded checks.");

  const next = structuredClone(project);
  const state = next.phases[phase.id]!;
  const raw = input.days * phase.workByDegree[input.degree] * (WORK_UNIT / 100);
  const newProgress = Math.min(phaseTarget(phase), Math.max(0, state.progress + Math.round(raw)));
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
  if (state.progress >= phaseTarget(phase) && contributors.size >= phase.requiredContributors) {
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

export function formatCopper(copper: number): string {
  const gp = Math.floor(copper / 100);
  const sp = Math.floor((copper % 100) / 10);
  const cp = copper % 10;
  const parts = [gp ? `${gp} gp` : "", sp ? `${sp} sp` : "", cp ? `${cp} cp` : ""].filter(Boolean);
  return parts.length ? parts.join(" ") : "0 cp";
}

/** Work-days for display: "4", "4.5", "4.25". */
export function formatWorkDays(units: number): string {
  const days = units / WORK_UNIT;
  return Number.isInteger(days) ? String(days) : String(Math.round(days * 100) / 100);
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

/** Cancels an active project. Cancelling a cancelled project changes nothing; a completed one cannot be cancelled. */
export function cancelProject(project: Project, worldTime: number): Project {
  if (project.status === "cancelled") return project;
  if (project.status === "completed") throw new DomainError("project-completed", "A completed project cannot be cancelled.");
  if (!isWorldTime(worldTime)) throw new DomainError("invalid-time", "World time must be whole seconds.");
  return { ...structuredClone(project), status: "cancelled", revision: project.revision + 1, updatedWorldTime: worldTime };
}

/* ---------------------------------------- Stored projects ---------------------------------------- */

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
  "stockpile",
  "status",
  "rewardsGranted",
  "revision",
  "createdWorldTime",
  "updatedWorldTime",
];

function strictKeys(raw: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(raw)) if (!allowed.includes(key)) corrupt(`${path}.${key}`, "unknown key");
}

function parseStockpile(raw: unknown, phases: Record<string, PhaseProgress>): Stockpile {
  if (!isPlainObject(raw)) corrupt("project.stockpile", "expected an object");
  strictKeys(raw, ["deposits", "used"], "project.stockpile");
  if (!isPlainObject(raw.deposits) || !isPlainObject(raw.used)) corrupt("project.stockpile", "expected deposits and used");
  const entries = Object.entries(raw.deposits);
  if (entries.length > PROJECT_LIMITS.depositsPerProject) corrupt("project.stockpile.deposits", "too many");
  const deposits: Record<string, Deposit> = {};
  for (const [id, value] of entries) {
    const path = `project.stockpile.deposits.${id}`;
    if (!isPlainObject(value)) corrupt(path, "expected an object");
    strictKeys(value, ["id", "actorUuid", "operationId", "stepId", "status", "copper", "slug", "name", "quantity", "worldTime"], path);
    if (value.id !== id || !isId(id)) corrupt(`${path}.id`, "ID does not match its key");
    if (!isUuid(value.actorUuid) || !isId(value.operationId)) corrupt(path, "expected a UUID and an operation ID");
    if (typeof value.stepId !== "string" || !/^[a-z0-9-]{1,40}$/.test(value.stepId)) corrupt(`${path}.stepId`, "expected a step ID");
    if (value.status !== "pending" && value.status !== "done" && value.status !== "void") corrupt(`${path}.status`, "unknown status");
    if (!isCount(value.copper) || !isCount(value.quantity)) corrupt(path, "expected counts");
    if (!(value.slug === null || (typeof value.slug === "string" && ITEM_SLUG.test(value.slug)))) corrupt(`${path}.slug`, "expected a slug or null");
    if (typeof value.name !== "string" || !isWorldTime(value.worldTime)) corrupt(path, "expected a name and world time");
    deposits[id] = {
      id,
      actorUuid: value.actorUuid,
      operationId: value.operationId,
      stepId: value.stepId,
      status: value.status,
      copper: value.copper,
      slug: value.slug as string | null,
      name: sanitizeNote(value.name, PROJECT_LIMITS.nameLength),
      quantity: value.quantity,
      worldTime: value.worldTime,
    };
  }
  const used: Record<string, MaterialUse> = {};
  for (const [phaseId, value] of Object.entries(raw.used)) {
    const path = `project.stockpile.used.${phaseId}`;
    if (!hasOwn(phases, phaseId) || !isPlainObject(value)) corrupt(path, "unknown phase");
    strictKeys(value, ["copper", "items"], path);
    if (!isCount(value.copper) || !isPlainObject(value.items)) corrupt(path, "expected coins and items");
    const items: Record<string, number> = {};
    for (const [slug, quantity] of Object.entries(value.items)) {
      if (!ITEM_SLUG.test(slug) || !isCount(quantity)) corrupt(`${path}.items`, "expected slugs and counts");
      items[slug] = quantity;
    }
    used[phaseId] = { copper: value.copper, items };
  }
  return { deposits, used };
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
    strictKeys(value, ["progress", "completed", "completedAt", "started"], path);
    if (!isCount(value.progress) || value.progress > PROJECT_LIMITS.maxWorkDays * WORK_UNIT) corrupt(`${path}.progress`, "expected progress");
    if (typeof value.completed !== "boolean" || typeof value.started !== "boolean") corrupt(path, "expected booleans");
    if (!(value.completedAt === null || isWorldTime(value.completedAt))) corrupt(`${path}.completedAt`, "expected whole seconds or null");
    if (value.completed !== (value.completedAt !== null)) corrupt(path, "completion time does not match completion");
    phases[id] = { progress: value.progress, completed: value.completed, completedAt: value.completedAt, started: value.started };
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
    if (!isCount(value.days) || value.days < 1 || value.days > PROJECT_LIMITS.maxCheckEvery) corrupt(`${path}.days`, "expected days");
    if (!isDegree(value.degree)) corrupt(`${path}.degree`, "expected a degree");
    if (typeof value.progress !== "number" || !Number.isSafeInteger(value.progress) || Math.abs(value.progress) > PROJECT_LIMITS.maxWorkDays * WORK_UNIT) {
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
    stockpile: parseStockpile(raw.stockpile, phases),
    status: raw.status as ProjectStatus,
    rewardsGranted: [...new Set(raw.rewardsGranted as string[])],
    revision: raw.revision,
    createdWorldTime: raw.createdWorldTime,
    updatedWorldTime: raw.updatedWorldTime,
  };
}

/**
 * Converts a stored schema 1 project (and the costs-paid list of its record) to schema 2, against
 * its schema 1 template's phases: progress points become work-day hundredths in proportion to the
 * old target; a phase whose costs were paid (or that had none) counts as started. Unknown shapes are
 * returned unchanged so validation reports them.
 */
export function upgradeProjectV1(rawProject: unknown, rawTemplate: unknown, costsPaid: unknown): unknown {
  if (!isPlainObject(rawProject) || !isPlainObject(rawTemplate) || rawTemplate.schema !== 1 || !Array.isArray(rawTemplate.phases)) return rawProject;
  const upgraded = validateTemplate(rawTemplate);
  if (!upgraded.ok) return rawProject;
  const paid = Array.isArray(costsPaid) ? costsPaid : [];
  const oldPhases = new Map((rawTemplate.phases as Record<string, unknown>[]).map((p) => [p.id, p]));
  const scale = (phaseId: string, points: number): number => {
    const old = oldPhases.get(phaseId);
    const phase = upgraded.template.phases.find((p) => p.id === phaseId);
    const target = typeof old?.target === "number" && old.target > 0 ? old.target : 1;
    return phase ? Math.round((points / target) * phaseTarget(phase)) : points;
  };
  const phases: Record<string, unknown> = {};
  for (const [id, value] of Object.entries(isPlainObject(rawProject.phases) ? rawProject.phases : {})) {
    const phase = upgraded.template.phases.find((p) => p.id === id);
    if (!isPlainObject(value) || !phase) {
      phases[id] = value;
      continue;
    }
    const progress = typeof value.progress === "number" ? Math.min(phaseTarget(phase), scale(id, value.progress)) : value.progress;
    phases[id] = { ...value, progress, started: paid.includes(id) || !needsStart(phase) };
  }
  const contributions: Record<string, unknown> = {};
  for (const [id, value] of Object.entries(isPlainObject(rawProject.contributions) ? rawProject.contributions : {})) {
    contributions[id] = isPlainObject(value) && typeof value.progress === "number" && typeof value.phaseId === "string" ? { ...value, progress: scale(value.phaseId, value.progress) } : value;
  }
  return { ...rawProject, phases, contributions, stockpile: { deposits: {}, used: {} } };
}
