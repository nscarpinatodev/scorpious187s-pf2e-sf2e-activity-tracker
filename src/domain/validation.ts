import { LIMITS, PROPOSAL_SCHEMA_VERSION } from "../constants.ts";
import { parseProjectRecords, parseProjectTemplates } from "./project-state.ts";
import { parsePlans } from "./plans.ts";
import { isStandard, type LivingRecord } from "./living.ts";
import { parseCrews } from "./crews.ts";
import type {
  Assignment,
  AssignmentStatus,
  Cooldown,
  CustomRoster,
  Degree,
  DowntimeBudget,
  HistoryEntry,
  HistoryKind,
  Operation,
  OperationStep,
  ProposalPayload,
  PublicOutcome,
  ResolutionVariant,
  RosterState,
  RuleReference,
  WorldState,
} from "./types.ts";
import {
  ACTIVITY_MODES,
  ASSIGNMENT_STATUSES,
  DomainError,
  HISTORY_KINDS,
  LANES,
  OPERATION_STATUSES,
  RESOLUTION_VARIANTS,
  STEP_KINDS,
  STEP_STATUSES,
} from "./types.ts";

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Foundry document IDs are 16 alphanumeric characters; `foundry.utils.randomID` produces the same shape. */
const ID_PATTERN = /^[A-Za-z0-9]{16}$/;
/** Conservative UUID shape: dot-separated segments of safe characters. */
const UUID_PATTERN = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/;
const ACTIVITY_ID_PATTERN = /^[a-z0-9-]+\.[a-z0-9-]+$/;
const ROSTER_KEY_PATTERN = /^(?:roster:[A-Za-z0-9]{16}|Actor\.[A-Za-z0-9]{16})$/;

export function isId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length <= 200 && UUID_PATTERN.test(value);
}

export function isRosterKey(value: unknown): value is string {
  return typeof value === "string" && ROSTER_KEY_PATTERN.test(value);
}

export function isWorldTime(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

export function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isDegree(value: unknown): value is Degree {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

/**
 * True for JSON-compatible data of bounded depth and size: plain objects, arrays, finite numbers,
 * strings, booleans and null. Used for stored activity-specific data, which is never executed.
 */
/**
 * The full form of a compendium document UUID. Foundry also accepts the short form without the
 * document type ("Compendium.pf2e.feat-effects.<id>"), which other modules write; compare UUIDs in
 * this form so both match.
 */
export function normalizeCompendiumUuid(uuid: string): string {
  const short = /^Compendium\.([^.]+)\.([^.]+)\.([A-Za-z0-9]{16})$/.exec(uuid);
  return short ? `Compendium.${short[1]}.${short[2]}.Item.${short[3]}` : uuid;
}

export function isJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 6) return false;
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "string") return value.length <= 2000;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.length <= 200 && value.every((v) => isJsonValue(v, depth + 1));
  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    return entries.length <= 100 && entries.every(([k, v]) => k.length <= 100 && k !== "__proto__" && isJsonValue(v, depth + 1));
  }
  return false;
}

function oneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (list as readonly string[]).includes(value);
}

/** Trims, strips control characters and clamps a free-text note. Rendering always escapes it. */
export function sanitizeNote(value: unknown, maxLength: number = LIMITS.noteLength): string {
  if (typeof value !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, maxLength);
}

function fail(path: string, problem: string): never {
  throw new DomainError("corrupt-state", `Stored state is invalid at ${path}: ${problem}`);
}

function parseRuleReference(raw: unknown, path: string): RuleReference {
  if (!isPlainObject(raw)) fail(path, "expected an object");
  if (typeof raw.publication !== "string") fail(`${path}.publication`, "expected a string");
  if (typeof raw.remaster !== "boolean") fail(`${path}.remaster`, "expected a boolean");
  if (!(raw.compendiumUuid === null || isUuid(raw.compendiumUuid))) fail(`${path}.compendiumUuid`, "expected a UUID or null");
  return { publication: raw.publication, remaster: raw.remaster, compendiumUuid: raw.compendiumUuid };
}

function parseNullableTime(raw: unknown, path: string): number | null {
  if (raw === null) return null;
  if (!isWorldTime(raw)) fail(path, "expected whole seconds or null");
  return raw;
}

function parseNullableString(raw: unknown, path: string): string | null {
  if (raw === null) return null;
  if (typeof raw !== "string" || raw.length > 200) fail(path, "expected a string or null");
  return raw;
}

function parseAssignment(raw: unknown, path: string): Assignment {
  if (!isPlainObject(raw)) fail(path, "expected an object");
  if (!isId(raw.id)) fail(`${path}.id`, "expected an ID");
  if (!isUuid(raw.actorUuid)) fail(`${path}.actorUuid`, "expected a UUID");
  if (typeof raw.activityId !== "string" || !ACTIVITY_ID_PATTERN.test(raw.activityId)) {
    fail(`${path}.activityId`, "expected an activity ID");
  }
  if (!oneOf(ACTIVITY_MODES, raw.mode)) fail(`${path}.mode`, "unknown mode");
  if (!isPlainObject(raw.inputs)) fail(`${path}.inputs`, "expected an object");
  if (!Array.isArray(raw.targetUuids) || !raw.targetUuids.every(isUuid)) fail(`${path}.targetUuids`, "expected UUIDs");
  if (!oneOf(ASSIGNMENT_STATUSES, raw.status)) fail(`${path}.status`, "unknown status");
  if (!isCount(raw.revision)) fail(`${path}.revision`, "expected a non-negative whole number");
  if (raw.visibility !== "public") fail(`${path}.visibility`, "only public assignments may be stored");
  if (typeof raw.note !== "string") fail(`${path}.note`, "expected a string");
  if (!isWorldTime(raw.createdWorldTime)) fail(`${path}.createdWorldTime`, "expected whole seconds");
  if (!isWorldTime(raw.updatedWorldTime)) fail(`${path}.updatedWorldTime`, "expected whole seconds");
  if (!oneOf(LANES, raw.lane)) fail(`${path}.lane`, "unknown lane");
  if (!(raw.durationSeconds === null || (isCount(raw.durationSeconds) && raw.durationSeconds > 0))) {
    fail(`${path}.durationSeconds`, "expected positive whole seconds or null");
  }
  if (!(raw.remainingSeconds === null || isCount(raw.remainingSeconds))) fail(`${path}.remainingSeconds`, "expected whole seconds or null");
  if (!(raw.suspendedBy === null || isId(raw.suspendedBy))) fail(`${path}.suspendedBy`, "expected an ID or null");
  if (!(raw.overrideReason === null || typeof raw.overrideReason === "string")) fail(`${path}.overrideReason`, "expected text or null");
  if (!isCount(raw.daysWorked)) fail(`${path}.daysWorked`, "expected whole days");
  if (!isPlainObject(raw.job) || !isJsonValue(raw.job)) fail(`${path}.job`, "expected plain data");
  return {
    id: raw.id,
    actorUuid: raw.actorUuid,
    activityId: raw.activityId,
    mode: raw.mode,
    inputs: structuredClone(raw.inputs),
    targetUuids: [...raw.targetUuids],
    plannedStart: parseNullableTime(raw.plannedStart, `${path}.plannedStart`),
    start: parseNullableTime(raw.start, `${path}.start`),
    due: parseNullableTime(raw.due, `${path}.due`),
    status: raw.status,
    revision: raw.revision,
    originUserId: parseNullableString(raw.originUserId, `${path}.originUserId`),
    sourceRule: parseRuleReference(raw.sourceRule, `${path}.sourceRule`),
    visibility: "public",
    operationId: parseNullableString(raw.operationId, `${path}.operationId`),
    note: sanitizeNote(raw.note),
    createdWorldTime: raw.createdWorldTime,
    updatedWorldTime: raw.updatedWorldTime,
    lane: raw.lane,
    durationSeconds: raw.durationSeconds,
    remainingSeconds: raw.remainingSeconds,
    suspendedBy: raw.suspendedBy,
    overrideReason: raw.overrideReason === null ? null : sanitizeNote(raw.overrideReason),
    daysWorked: raw.daysWorked,
    job: structuredClone(raw.job),
    outcome: parseOutcome(raw.outcome, `${path}.outcome`),
  };
}

function parseOutcome(raw: unknown, path: string): PublicOutcome | null {
  if (raw === null) return null;
  if (!isPlainObject(raw)) fail(path, "expected an object or null");
  if (!oneOf(RESOLUTION_VARIANTS, raw.resolution)) fail(`${path}.resolution`, "unknown resolution");
  if (!(raw.degree === null || isDegree(raw.degree))) fail(`${path}.degree`, "expected a degree or null");
  if (typeof raw.secret !== "boolean") fail(`${path}.secret`, "expected a boolean");
  // A secret outcome must never carry its degree in public state.
  if (raw.secret && raw.degree !== null) fail(`${path}.degree`, "a secret outcome cannot store its degree publicly");
  if (typeof raw.summary !== "string") fail(`${path}.summary`, "expected text");
  if (!(raw.operationId === null || isId(raw.operationId))) fail(`${path}.operationId`, "expected an ID or null");
  return {
    resolution: raw.resolution,
    degree: raw.degree,
    secret: raw.secret,
    summary: sanitizeNote(raw.summary, 500),
    operationId: raw.operationId,
  };
}

function parseBudget(raw: unknown, path: string): DowntimeBudget {
  if (!isPlainObject(raw)) fail(path, "expected an object");
  if (!isCount(raw.granted)) fail(`${path}.granted`, "expected whole days");
  if (!isCount(raw.spent)) fail(`${path}.spent`, "expected whole days");
  if (raw.spent > raw.granted) fail(path, "more days spent than granted");
  return { granted: raw.granted, spent: raw.spent };
}

function parseStep(raw: unknown, path: string): OperationStep {
  if (!isPlainObject(raw)) fail(path, "expected an object");
  if (typeof raw.id !== "string" || !/^[a-z0-9-]{1,40}$/.test(raw.id)) fail(`${path}.id`, "expected a step ID");
  if (!oneOf(STEP_KINDS, raw.kind)) fail(`${path}.kind`, "unknown step kind");
  if (!(raw.targetUuid === null || isUuid(raw.targetUuid))) fail(`${path}.targetUuid`, "expected a UUID or null");
  if (typeof raw.label !== "string") fail(`${path}.label`, "expected text");
  if (!isPlainObject(raw.params) || !isJsonValue(raw.params)) fail(`${path}.params`, "expected plain data");
  if (!oneOf(STEP_STATUSES, raw.status)) fail(`${path}.status`, "unknown step status");
  if (!(raw.error === null || typeof raw.error === "string")) fail(`${path}.error`, "expected text or null");
  if (!(raw.completedAt === null || isWorldTime(raw.completedAt))) fail(`${path}.completedAt`, "expected whole seconds or null");
  return {
    id: raw.id,
    kind: raw.kind,
    targetUuid: raw.targetUuid,
    label: sanitizeNote(raw.label, 300),
    params: structuredClone(raw.params),
    status: raw.status,
    error: raw.error === null ? null : raw.error.slice(0, 200),
    completedAt: raw.completedAt,
  };
}

function parseOperation(raw: unknown, key: string, path: string): Operation {
  if (!isPlainObject(raw)) fail(path, "expected an object");
  if (raw.id !== key || !isId(raw.id)) fail(`${path}.id`, "ID does not match its key");
  if (typeof raw.kind !== "string" || !/^[a-z0-9-]{1,60}$/.test(raw.kind)) fail(`${path}.kind`, "expected a kind");
  if (!(raw.rosterKey === null || isRosterKey(raw.rosterKey))) fail(`${path}.rosterKey`, "invalid roster key");
  if (!(raw.assignmentId === null || isId(raw.assignmentId))) fail(`${path}.assignmentId`, "expected an ID or null");
  if (!oneOf(OPERATION_STATUSES, raw.status)) fail(`${path}.status`, "unknown operation status");
  if (typeof raw.summary !== "string") fail(`${path}.summary`, "expected text");
  if (!Array.isArray(raw.steps) || raw.steps.length > 50) fail(`${path}.steps`, "expected at most 50 steps");
  if (!(raw.userId === null || typeof raw.userId === "string")) fail(`${path}.userId`, "expected an ID or null");
  if (typeof raw.closesAssignment !== "boolean") fail(`${path}.closesAssignment`, "expected a boolean");
  if (!isWorldTime(raw.createdWorldTime) || !isWorldTime(raw.updatedWorldTime)) fail(path, "expected whole seconds");
  const steps = raw.steps.map((step, index) => parseStep(step, `${path}.steps[${index}]`));
  if (new Set(steps.map((s) => s.id)).size !== steps.length) fail(`${path}.steps`, "duplicate step IDs");
  return {
    id: raw.id,
    kind: raw.kind,
    rosterKey: raw.rosterKey,
    assignmentId: raw.assignmentId,
    status: raw.status,
    summary: sanitizeNote(raw.summary, 500),
    steps,
    closesAssignment: raw.closesAssignment,
    userId: raw.userId,
    createdWorldTime: raw.createdWorldTime,
    updatedWorldTime: raw.updatedWorldTime,
  };
}

function parseCooldown(raw: unknown, key: string, path: string): Cooldown {
  if (!isPlainObject(raw)) fail(path, "expected an object");
  if (raw.key !== key) fail(`${path}.key`, "does not match its key");
  if (typeof raw.activityId !== "string" || !ACTIVITY_ID_PATTERN.test(raw.activityId)) fail(`${path}.activityId`, "expected an activity ID");
  if (!isUuid(raw.targetUuid)) fail(`${path}.targetUuid`, "expected a UUID");
  if (key !== `${raw.activityId}|${raw.targetUuid}`) fail(path, "key does not match its contents");
  if (!isWorldTime(raw.start) || !isWorldTime(raw.expires) || raw.expires < raw.start) fail(path, "invalid interval");
  if (!(raw.operationId === null || isId(raw.operationId))) fail(`${path}.operationId`, "expected an ID or null");
  return { key, activityId: raw.activityId, targetUuid: raw.targetUuid, start: raw.start, expires: raw.expires, operationId: raw.operationId };
}

function parseRoster(raw: unknown, path: string): CustomRoster {
  if (!isPlainObject(raw)) fail(path, "expected an object");
  if (!isId(raw.id)) fail(`${path}.id`, "expected an ID");
  if (typeof raw.name !== "string") fail(`${path}.name`, "expected a string");
  if (!Array.isArray(raw.actorUuids) || !raw.actorUuids.every(isUuid)) fail(`${path}.actorUuids`, "expected UUIDs");
  return {
    id: raw.id,
    name: sanitizeNote(raw.name, LIMITS.rosterNameLength),
    actorUuids: [...new Set(raw.actorUuids)],
  };
}

function parseRosterState(raw: unknown, key: string, path: string): RosterState {
  if (!isPlainObject(raw)) fail(path, "expected an object");
  if (raw.rosterKey !== key) fail(`${path}.rosterKey`, "does not match its key");
  if (!isCount(raw.revision)) fail(`${path}.revision`, "expected a non-negative whole number");
  if (!isPlainObject(raw.assignments)) fail(`${path}.assignments`, "expected an object");
  const assignments: Record<string, Assignment> = {};
  for (const [id, value] of Object.entries(raw.assignments)) {
    const assignment = parseAssignment(value, `${path}.assignments.${id}`);
    if (assignment.id !== id) fail(`${path}.assignments.${id}`, "ID does not match its key");
    assignments[id] = assignment;
  }
  if (!isPlainObject(raw.downtime)) fail(`${path}.downtime`, "expected an object");
  const downtime: Record<string, DowntimeBudget> = {};
  for (const [actorUuid, value] of Object.entries(raw.downtime)) {
    if (!isUuid(actorUuid)) fail(`${path}.downtime`, "invalid actor UUID");
    downtime[actorUuid] = parseBudget(value, `${path}.downtime.${actorUuid}`);
  }
  return { rosterKey: key, revision: raw.revision, assignments, downtime };
}

function parseHistoryEntry(raw: unknown, path: string): HistoryEntry {
  if (!isPlainObject(raw)) fail(path, "expected an object");
  if (!isId(raw.id)) fail(`${path}.id`, "expected an ID");
  if (!oneOf<HistoryKind>(HISTORY_KINDS, raw.kind)) fail(`${path}.kind`, "unknown kind");
  if (!isWorldTime(raw.worldTime)) fail(`${path}.worldTime`, "expected whole seconds");
  if (typeof raw.recordedAt !== "string") fail(`${path}.recordedAt`, "expected a string");
  if (typeof raw.note !== "string") fail(`${path}.note`, "expected a string");
  const status = (value: unknown, p: string): AssignmentStatus | null => {
    if (value === null) return null;
    if (!oneOf(ASSIGNMENT_STATUSES, value)) fail(p, "unknown status");
    return value;
  };
  // Entries written before schema 2 have no degree; treat a missing one as none.
  const degree = raw.degree === undefined || raw.degree === null ? null : raw.degree;
  if (!(degree === null || isDegree(degree))) fail(`${path}.degree`, "expected a degree or null");
  let resolution: ResolutionVariant | null = null;
  if (raw.resolution !== null) {
    if (!oneOf(RESOLUTION_VARIANTS, raw.resolution)) fail(`${path}.resolution`, "unknown resolution");
    resolution = raw.resolution;
  }
  return {
    id: raw.id,
    kind: raw.kind,
    worldTime: raw.worldTime,
    recordedAt: raw.recordedAt.slice(0, 40),
    rosterKey: parseNullableString(raw.rosterKey, `${path}.rosterKey`),
    actorUuid: parseNullableString(raw.actorUuid, `${path}.actorUuid`),
    activityId: parseNullableString(raw.activityId, `${path}.activityId`),
    assignmentId: parseNullableString(raw.assignmentId, `${path}.assignmentId`),
    userId: parseNullableString(raw.userId, `${path}.userId`),
    originUserId: parseNullableString(raw.originUserId, `${path}.originUserId`),
    fromStatus: status(raw.fromStatus, `${path}.fromStatus`),
    toStatus: status(raw.toStatus, `${path}.toStatus`),
    resolution,
    degree,
    reasonCode: parseNullableString(raw.reasonCode, `${path}.reasonCode`),
    note: sanitizeNote(raw.note),
  };
}

/**
 * Parses a value that claims to be current-schema world state into a fresh, fully validated copy.
 * Throws DomainError("corrupt-state") on any structural problem. Never mutates its input.
 */
export function parseWorldState(raw: unknown, expectedSchemaVersion: number): WorldState {
  if (!isPlainObject(raw)) fail("root", "expected an object");
  if (raw.schemaVersion !== expectedSchemaVersion) fail("schemaVersion", `expected ${expectedSchemaVersion}`);
  if (!isCount(raw.revision)) fail("revision", "expected a non-negative whole number");
  if (!isPlainObject(raw.rosters)) fail("rosters", "expected an object");
  if (!isPlainObject(raw.rosterStates)) fail("rosterStates", "expected an object");
  if (!Array.isArray(raw.history)) fail("history", "expected an array");
  if (!Array.isArray(raw.processedProposals) || !raw.processedProposals.every(isId)) {
    fail("processedProposals", "expected an array of IDs");
  }

  const rosters: Record<string, CustomRoster> = {};
  for (const [id, value] of Object.entries(raw.rosters)) {
    const roster = parseRoster(value, `rosters.${id}`);
    if (roster.id !== id) fail(`rosters.${id}`, "ID does not match its key");
    rosters[id] = roster;
  }

  const rosterStates: Record<string, RosterState> = {};
  for (const [key, value] of Object.entries(raw.rosterStates)) {
    if (!isRosterKey(key)) fail(`rosterStates.${key}`, "invalid roster key");
    rosterStates[key] = parseRosterState(value, key, `rosterStates.${key}`);
  }

  if (!isPlainObject(raw.operations)) fail("operations", "expected an object");
  const operations: Record<string, Operation> = {};
  for (const [id, value] of Object.entries(raw.operations)) operations[id] = parseOperation(value, id, `operations.${id}`);
  if (!isPlainObject(raw.cooldowns)) fail("cooldowns", "expected an object");
  const cooldowns: Record<string, Cooldown> = {};
  for (const [key, value] of Object.entries(raw.cooldowns)) cooldowns[key] = parseCooldown(value, key, `cooldowns.${key}`);
  if (!(raw.lastWorldTime === null || isWorldTime(raw.lastWorldTime))) fail("lastWorldTime", "expected whole seconds or null");
  // Project fields were added during schema 2 development; a value without them has none.
  const projectTemplates = parseProjectTemplates(raw.projectTemplates ?? {});
  const projects = parseProjectRecords(raw.projects ?? {});
  const plans = parsePlans(raw.plans);
  const living = parseLiving(raw.living);
  const crews = parseCrews(raw.crews);

  return {
    schemaVersion: expectedSchemaVersion,
    revision: raw.revision,
    rosters,
    rosterStates,
    history: raw.history.map((entry, index) => parseHistoryEntry(entry, `history[${index}]`)),
    processedProposals: [...raw.processedProposals],
    operations,
    cooldowns,
    lastWorldTime: raw.lastWorldTime,
    projectTemplates,
    projects,
    plans,
    living,
    crews,
  };
}

/** Standards of living and event counters, by actor UUID. */
function parseLiving(raw: unknown): WorldState["living"] {
  if (!isPlainObject(raw)) fail("living", "expected an object");
  const living: WorldState["living"] = {};
  for (const [uuid, value] of Object.entries(raw)) {
    const path = `living.${uuid}`;
    if (!isUuid(uuid)) fail(path, "invalid actor UUID");
    if (!isPlainObject(value)) fail(path, "expected an object");
    const keys = Object.keys(value);
    if (keys.some((k) => k !== "standard" && k !== "carry" && k !== "eventDays")) fail(path, "unexpected key");
    if (!(value.standard === null || isStandard(value.standard))) fail(`${path}.standard`, "expected a standard of living or null");
    if (!(Number.isSafeInteger(value.carry) && (value.carry as number) >= 0 && (value.carry as number) < 7)) fail(`${path}.carry`, "expected 0 to 6");
    if (!isCount(value.eventDays)) fail(`${path}.eventDays`, "expected a non-negative whole number");
    living[uuid] = { standard: value.standard as LivingRecord["standard"], carry: value.carry as number, eventDays: value.eventDays as number };
  }
  return living;
}

export type ProposalParseResult = { ok: true; proposal: ProposalPayload } | { ok: false; code: string };

const PROPOSAL_KEYS: ReadonlySet<string> = new Set([
  "schema",
  "id",
  "mode",
  "activityId",
  "baseAssignmentId",
  "baseRevision",
  "note",
  "createdWorldTime",
]);

/**
 * Validates the shape of an untrusted proposal. Strict: unknown keys are rejected, so a client
 * cannot smuggle in an actor UUID, a user ID, a status or anything else it has no say over.
 * The actor a proposal applies to is always the document it was written on.
 */
export function parseProposal(raw: unknown): ProposalParseResult {
  if (!isPlainObject(raw)) return { ok: false, code: "malformed" };
  for (const key of Object.keys(raw)) {
    if (!PROPOSAL_KEYS.has(key)) return { ok: false, code: "unexpected-field" };
  }
  if (raw.schema !== PROPOSAL_SCHEMA_VERSION) return { ok: false, code: "unsupported-schema" };
  if (!isId(raw.id)) return { ok: false, code: "malformed" };
  if (!oneOf(ACTIVITY_MODES, raw.mode)) return { ok: false, code: "malformed" };
  if (typeof raw.activityId !== "string" || !ACTIVITY_ID_PATTERN.test(raw.activityId)) {
    return { ok: false, code: "malformed" };
  }
  if (!(raw.baseRevision === null || isCount(raw.baseRevision))) return { ok: false, code: "malformed-number" };
  if (!(raw.baseAssignmentId === null || isId(raw.baseAssignmentId))) return { ok: false, code: "malformed" };
  // "No current assignment" must be stated consistently.
  if ((raw.baseAssignmentId === null) !== (raw.baseRevision === null)) return { ok: false, code: "malformed" };
  if (!isWorldTime(raw.createdWorldTime)) return { ok: false, code: "malformed-number" };
  if (typeof raw.note !== "string" || raw.note.length > LIMITS.noteLength) return { ok: false, code: "malformed" };
  return {
    ok: true,
    proposal: {
      schema: PROPOSAL_SCHEMA_VERSION,
      id: raw.id,
      mode: raw.mode,
      activityId: raw.activityId,
      baseAssignmentId: raw.baseAssignmentId,
      baseRevision: raw.baseRevision,
      note: sanitizeNote(raw.note),
      createdWorldTime: raw.createdWorldTime,
    },
  };
}
