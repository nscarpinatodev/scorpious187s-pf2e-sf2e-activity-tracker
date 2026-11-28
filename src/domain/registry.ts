import type { ActivityDefinition, ActivityDescriptor, ActivityMode } from "./types.ts";
import {
  ACTIVITY_KINDS,
  ACTIVITY_MODES,
  AUTOMATION_LEVELS,
  DomainError,
  FEAT_SUPPORT,
  OVERLAP_POLICIES,
  RESOLUTION_VARIANTS,
  SECRECY_POLICIES,
  TARGET_CONSTRAINTS,
} from "./types.ts";
import { isPlainObject } from "./validation.ts";

const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KEY_PATTERN = /^[A-Za-z0-9_.-]{1,120}$/;

function includes<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (list as readonly string[]).includes(value);
}

function isStringArray(value: unknown, pattern?: RegExp): value is string[] {
  return (
    Array.isArray(value) && value.every((v) => typeof v === "string" && (pattern ? pattern.test(v) : v.length <= 120))
  );
}

/**
 * Checks an activity definition supplied by module code. Returns a list of problems;
 * an empty list means the definition is acceptable.
 */
export function validateDefinition(def: unknown): string[] {
  const problems: string[] = [];
  if (!isPlainObject(def)) return ["definition must be a plain object"];
  const d = def as Record<string, unknown>;

  if (typeof d.id !== "string" || !ID_PATTERN.test(d.id)) problems.push("id must look like 'namespace.activity-slug'");
  if (typeof d.labelKey !== "string" || !KEY_PATTERN.test(d.labelKey)) problems.push("labelKey must be a localization key");
  if (!includes(ACTIVITY_MODES, d.mode)) problems.push("mode is invalid");
  if (!includes(ACTIVITY_KINDS, d.kind)) problems.push("kind is invalid");
  if (!includes(TARGET_CONSTRAINTS, d.targets)) problems.push("targets is invalid");
  if (!includes(OVERLAP_POLICIES, d.overlap)) problems.push("overlap is invalid");
  if (!includes(SECRECY_POLICIES, d.secrecy)) problems.push("secrecy is invalid");
  if (!includes(AUTOMATION_LEVELS, d.automation)) problems.push("automation is invalid");
  if (!includes(RESOLUTION_VARIANTS, d.resolution)) problems.push("resolution is invalid");
  if (typeof d.houseRule !== "boolean") problems.push("houseRule must be a boolean");
  if (d.origin !== "builtin" && d.origin !== "external") problems.push("origin is invalid");
  if (!isStringArray(d.statistics, /^[a-z0-9-]{1,60}$/)) problems.push("statistics must be an array of slugs");
  if (!isStringArray(d.prerequisiteKeys, KEY_PATTERN)) problems.push("prerequisiteKeys must be localization keys");

  const duration = d.duration;
  if (!isPlainObject(duration)) {
    problems.push("duration is required");
  } else if (duration.type === "fixed") {
    const seconds = duration.seconds;
    if (typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds <= 0) {
      problems.push("fixed duration must be a positive whole number of seconds");
    }
  } else if (duration.type !== "continuous" && duration.type !== "gm-set") {
    problems.push("duration type is invalid");
  }
  if (isPlainObject(duration) && d.kind === "continuous" && duration.type !== "continuous") {
    problems.push("continuous activities must use a continuous duration");
  }

  const rules = d.rules;
  if (
    !isPlainObject(rules) ||
    typeof rules.publication !== "string" ||
    typeof rules.remaster !== "boolean" ||
    !(rules.compendiumUuid === null || typeof rules.compendiumUuid === "string")
  ) {
    problems.push("rules reference is invalid");
  }

  if (
    !Array.isArray(d.feats) ||
    !d.feats.every((f) => isPlainObject(f) && typeof f.name === "string" && includes(FEAT_SUPPORT, f.support))
  ) {
    problems.push("feats must be a list of { name, support }");
  }

  for (const hook of ["validate", "prepareRoll", "planOutcome"] as const) {
    if (d[hook] !== undefined && typeof d[hook] !== "function") problems.push(`${hook} must be a function`);
  }
  return problems;
}

export function toDescriptor(def: ActivityDefinition): ActivityDescriptor {
  const descriptor: Partial<ActivityDefinition> = { ...def };
  delete descriptor.validate;
  delete descriptor.prepareRoll;
  delete descriptor.planOutcome;
  return structuredClone(descriptor) as ActivityDescriptor;
}

export class ActivityRegistry {
  readonly #definitions = new Map<string, ActivityDefinition>();
  #locked = false;

  /**
   * Adds a definition. Throws a DomainError when it is invalid, duplicated, or the registry is locked.
   *
   * External definitions are held to what the module can actually do today: they are stored as
   * track-only, whatever they declare, because no automation engine exists to honour more.
   */
  register(def: ActivityDefinition): void {
    if (this.#locked) throw new DomainError("registry-locked", "Activities can only be registered during startup.");
    const problems = validateDefinition(def);
    if (problems.length > 0) {
      throw new DomainError("invalid-definition", `Invalid activity definition: ${problems.join("; ")}`);
    }
    if (this.#definitions.has(def.id)) {
      throw new DomainError("duplicate-definition", `Activity "${def.id}" is already registered.`);
    }
    const stored: ActivityDefinition =
      def.origin === "external" ? { ...def, automation: "track-only", resolution: "manual" } : { ...def };
    this.#definitions.set(def.id, Object.freeze(stored));
  }

  /** Prevents further registration. Called once the game is ready. */
  lock(): void {
    this.#locked = true;
  }

  get locked(): boolean {
    return this.#locked;
  }

  get(id: string): ActivityDefinition | undefined {
    return this.#definitions.get(id);
  }

  has(id: string): boolean {
    return this.#definitions.has(id);
  }

  all(): ActivityDefinition[] {
    return [...this.#definitions.values()];
  }

  byMode(mode: ActivityMode): ActivityDefinition[] {
    return this.all().filter((d) => d.mode === mode);
  }

  descriptors(): ActivityDescriptor[] {
    return this.all().map(toDescriptor);
  }
}
