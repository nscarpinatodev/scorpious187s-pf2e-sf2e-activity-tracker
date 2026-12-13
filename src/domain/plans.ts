import { LIMITS } from "../constants.ts";
import { assertDays } from "./downtime.ts";
import { appendHistory } from "./ledger.ts";
import {
  begin,
  finish,
  rosterStateFor,
  unchanged,
  type OperationResult,
} from "./operations.ts";
import { validateSteps, type StepPlan } from "./resolution.ts";
import type {
  Degree,
  Operation,
  OperationContext,
  WorldState,
} from "./types.ts";
import { DomainError } from "./types.ts";
import {
  isCount,
  isDegree,
  isId,
  isJsonValue,
  isPlainObject,
  isRosterKey,
  isUuid,
  isWorldTime,
  sanitizeNote,
} from "./validation.ts";

/**
 * Downtime calendars ("plans"). The GM sets how many days of downtime the party has; each member
 * gets that many dates to fill with downtime activities, one activity per day. A run of the same
 * activity on consecutive (or separate) days is one TASK: two days of Earn Income is one job with
 * one check. Every check the plan needs is gathered first (players roll their own); then all the
 * days run at once and the changes go through the same operation ledger as everything else.
 *
 * Pure: like every domain module, nothing here touches Foundry. A plan is public state: it never
 * holds secret check details (the calendar only offers activities whose checks are public).
 */

export const PLAN_STATUSES = ["planning", "checks", "done"] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export interface PlanTask {
  id: string;
  activityId: string;
  /** Validated by the activity's rules module when the task was added. */
  inputs: Record<string, unknown>;
  targetUuids: string[];
  /** Reason the GM gave to plan it despite a requirement problem. Public. */
  overrideReason: string | null;
  /** Days worked on the task by earlier runs (a Craft project can span several calendars). */
  daysWorked: number;
  /** The activity's job data, as for an assignment (see Assignment.job). */
  job: Record<string, unknown>;
  /** True once nothing is left to do: a finished job, a delivered item. */
  finished: boolean;
}

export interface PlanCheckResult {
  total: number | null;
  natural: number | null;
  degree: Degree;
  /** Who rolled (a player's name, a GM's name), or "GM" for a result entered by hand. */
  rolledBy: string;
  method: "rolled" | "manual";
  /** The character's Hero Points and Mythic Points when the roll was taken, to check a reroll was paid for. */
  resources: Record<string, number>;
  /** What paid for a reroll ("hero-points", "mythic-points"), "plain" for a free reroll, or null. */
  reroll: string | null;
}

export interface PlanCheck {
  /** Also the marker in the roll's options (`pf2eam:request:<id>`): 16 lowercase letters or digits. */
  id: string;
  actorUuid: string;
  taskId: string;
  /** For an activity with a check every day (Subsist, Treat Disease): the plan day, from 0. */
  day: number | null;
  statistic: string;
  dc: number | null;
  result: PlanCheckResult | null;
}

export interface PlanRow {
  /** One entry per plan day: the task worked that day, or null for a free day. */
  days: (string | null)[];
  tasks: Record<string, PlanTask>;
}

export interface DowntimePlan {
  id: string;
  rosterKey: string;
  /** How many days the plan covers. They were granted to each member when it was created. */
  days: number;
  status: PlanStatus;
  /** Keyed by actor UUID. */
  rows: Record<string, PlanRow>;
  checks: Record<string, PlanCheck>;
  createdWorldTime: number;
  ranWorldTime: number | null;
  /**
   * Days already run, from the start. A calendar can run in parts (when its checks are made as the
   * days come); it is done when every day has run.
   */
  ranDays: number;
  /** What happened, per actor, once the plan ran. Public text. */
  results: Record<string, string[]>;
}

export const CHECK_ID = /^[a-z0-9]{16}$/;
const STATISTIC = /^[a-z0-9-]{1,60}$/;

/* ---------------------------------------- Validation ---------------------------------------- */

function fail(path: string, problem: string): never {
  throw new DomainError(
    "corrupt-state",
    `Stored state is invalid at ${path}: ${problem}`,
  );
}

function parseTask(raw: unknown, key: string, path: string): PlanTask {
  if (!isPlainObject(raw)) fail(path, "expected an object");
  if (raw.id !== key || !isId(raw.id))
    fail(`${path}.id`, "ID does not match its key");
  if (
    typeof raw.activityId !== "string" ||
    !/^[a-z0-9-]+\.[a-z0-9-]+$/.test(raw.activityId)
  )
    fail(`${path}.activityId`, "expected an activity ID");
  if (!isPlainObject(raw.inputs) || !isJsonValue(raw.inputs))
    fail(`${path}.inputs`, "expected plain data");
  if (
    !Array.isArray(raw.targetUuids) ||
    !raw.targetUuids.every(isUuid) ||
    raw.targetUuids.length > 20
  )
    fail(`${path}.targetUuids`, "expected UUIDs");
  if (!(raw.overrideReason === null || typeof raw.overrideReason === "string"))
    fail(`${path}.overrideReason`, "expected text or null");
  if (!isCount(raw.daysWorked))
    fail(`${path}.daysWorked`, "expected whole days");
  if (!isPlainObject(raw.job) || !isJsonValue(raw.job))
    fail(`${path}.job`, "expected plain data");
  if (typeof raw.finished !== "boolean")
    fail(`${path}.finished`, "expected a boolean");
  return {
    id: raw.id,
    activityId: raw.activityId,
    inputs: structuredClone(raw.inputs),
    targetUuids: [...raw.targetUuids],
    overrideReason:
      raw.overrideReason === null ? null : sanitizeNote(raw.overrideReason),
    daysWorked: raw.daysWorked,
    job: structuredClone(raw.job),
    finished: raw.finished,
  };
}

function parseResult(raw: unknown, path: string): PlanCheckResult | null {
  if (raw === null) return null;
  if (!isPlainObject(raw)) fail(path, "expected an object or null");
  const numberOrNull = (v: unknown) =>
    v === null || (typeof v === "number" && Number.isSafeInteger(v));
  if (!numberOrNull(raw.total) || !numberOrNull(raw.natural))
    fail(path, "expected whole numbers or null");
  if (!isDegree(raw.degree)) fail(`${path}.degree`, "expected a degree");
  if (typeof raw.rolledBy !== "string")
    fail(`${path}.rolledBy`, "expected text");
  if (raw.method !== "rolled" && raw.method !== "manual")
    fail(`${path}.method`, "unknown method");
  if (
    !isPlainObject(raw.resources) ||
    !Object.values(raw.resources).every(isCount)
  )
    fail(`${path}.resources`, "expected counts");
  if (!(raw.reroll === null || typeof raw.reroll === "string"))
    fail(`${path}.reroll`, "expected text or null");
  return {
    total: raw.total as number | null,
    natural: raw.natural as number | null,
    degree: raw.degree,
    rolledBy: sanitizeNote(raw.rolledBy, 80),
    method: raw.method,
    resources: { ...(raw.resources as Record<string, number>) },
    reroll: raw.reroll === null ? null : sanitizeNote(raw.reroll, 40),
  };
}

function parseCheck(raw: unknown, key: string, path: string): PlanCheck {
  if (!isPlainObject(raw)) fail(path, "expected an object");
  if (raw.id !== key || typeof raw.id !== "string" || !CHECK_ID.test(raw.id))
    fail(`${path}.id`, "ID does not match its key");
  if (!isUuid(raw.actorUuid)) fail(`${path}.actorUuid`, "expected a UUID");
  if (!isId(raw.taskId)) fail(`${path}.taskId`, "expected an ID");
  if (!(raw.day === null || isCount(raw.day)))
    fail(`${path}.day`, "expected a day or null");
  if (typeof raw.statistic !== "string" || !STATISTIC.test(raw.statistic))
    fail(`${path}.statistic`, "expected a statistic");
  if (!(raw.dc === null || (isCount(raw.dc) && raw.dc <= 200)))
    fail(`${path}.dc`, "expected a DC or null");
  return {
    id: raw.id,
    actorUuid: raw.actorUuid,
    taskId: raw.taskId,
    day: raw.day as number | null,
    statistic: raw.statistic,
    dc: raw.dc as number | null,
    result: parseResult(raw.result, `${path}.result`),
  };
}

function parsePlan(raw: unknown, key: string, path: string): DowntimePlan {
  if (!isPlainObject(raw)) fail(path, "expected an object");
  if (raw.rosterKey !== key || !isRosterKey(raw.rosterKey))
    fail(`${path}.rosterKey`, "does not match its key");
  if (!isId(raw.id)) fail(`${path}.id`, "expected an ID");
  if (!isCount(raw.days) || raw.days < 1 || raw.days > LIMITS.maxDowntimeDays)
    fail(`${path}.days`, "expected 1 to 365 days");
  if (
    typeof raw.status !== "string" ||
    !(PLAN_STATUSES as readonly string[]).includes(raw.status)
  )
    fail(`${path}.status`, "unknown status");
  if (
    !isPlainObject(raw.rows) ||
    !isPlainObject(raw.checks) ||
    !isPlainObject(raw.results)
  )
    fail(path, "expected rows, checks and results");
  if (
    !isWorldTime(raw.createdWorldTime) ||
    !(raw.ranWorldTime === null || isWorldTime(raw.ranWorldTime))
  )
    fail(path, "expected whole seconds");
  const days = raw.days;
  if (!isCount(raw.ranDays) || raw.ranDays > days)
    fail(`${path}.ranDays`, "expected the days already run");
  if (raw.status !== "done" && raw.ranDays === days)
    fail(`${path}.ranDays`, "every day ran but the calendar is not done");
  const rows: Record<string, PlanRow> = {};
  for (const [actorUuid, value] of Object.entries(raw.rows)) {
    if (!isUuid(actorUuid) || !isPlainObject(value))
      fail(`${path}.rows`, "invalid row");
    if (!isPlainObject(value.tasks))
      fail(`${path}.rows.${actorUuid}.tasks`, "expected an object");
    const tasks: Record<string, PlanTask> = {};
    for (const [id, task] of Object.entries(value.tasks))
      tasks[id] = parseTask(task, id, `${path}.rows.${actorUuid}.tasks.${id}`);
    if (!Array.isArray(value.days) || value.days.length !== days)
      fail(`${path}.rows.${actorUuid}.days`, `expected ${days} days`);
    const dayList = value.days.map((d, i) => {
      if (d === null) return null;
      if (typeof d !== "string" || !Object.hasOwn(tasks, d))
        fail(`${path}.rows.${actorUuid}.days[${i}]`, "unknown task");
      return d;
    });
    rows[actorUuid] = { days: dayList, tasks };
  }
  const checks: Record<string, PlanCheck> = {};
  for (const [id, value] of Object.entries(raw.checks)) {
    const check = parseCheck(value, id, `${path}.checks.${id}`);
    if (!rows[check.actorUuid]?.tasks[check.taskId])
      fail(`${path}.checks.${id}`, "unknown task");
    if (check.day !== null && check.day >= days)
      fail(`${path}.checks.${id}.day`, "outside the plan");
    checks[id] = check;
  }
  const results: Record<string, string[]> = {};
  for (const [actorUuid, lines] of Object.entries(raw.results)) {
    if (
      !isUuid(actorUuid) ||
      !Array.isArray(lines) ||
      !lines.every((l) => typeof l === "string")
    )
      fail(`${path}.results`, "expected text lines");
    results[actorUuid] = lines.slice(0, 60).map((l) => sanitizeNote(l, 300));
  }
  return {
    id: raw.id,
    rosterKey: raw.rosterKey,
    days,
    status: raw.status as PlanStatus,
    rows,
    checks,
    createdWorldTime: raw.createdWorldTime,
    ranWorldTime: raw.ranWorldTime,
    ranDays: raw.ranDays,
    results,
  };
}

export function parsePlans(raw: unknown): Record<string, DowntimePlan> {
  if (!isPlainObject(raw)) fail("plans", "expected an object");
  const plans: Record<string, DowntimePlan> = {};
  for (const [key, value] of Object.entries(raw))
    plans[key] = parsePlan(value, key, `plans.${key}`);
  return plans;
}

/* ---------------------------------------- Operations ---------------------------------------- */

function planFor(draft: WorldState, rosterKey: string): DowntimePlan {
  const plan = Object.hasOwn(draft.plans, rosterKey)
    ? draft.plans[rosterKey]
    : undefined;
  if (!plan)
    throw new DomainError("no-plan", "This party has no downtime calendar.");
  return plan;
}

function rowFor(plan: DowntimePlan, actorUuid: string): PlanRow {
  const row = Object.hasOwn(plan.rows, actorUuid)
    ? plan.rows[actorUuid]
    : undefined;
  if (!row)
    throw new DomainError(
      "not-a-member",
      "That character is not on this calendar.",
    );
  return row;
}

function requireStatus(plan: DowntimePlan, status: PlanStatus): void {
  if (plan.status !== status) {
    throw new DomainError(
      "plan-status",
      status === "planning"
        ? "The calendar can only be changed while it is being planned."
        : "The calendar is not at that step.",
    );
  }
}

/** Unfinished tasks from a party's last calendar, carried into its next one (a Craft project, say). */
function carriedTasks(
  previous: DowntimePlan | undefined,
  actorUuid: string,
): Record<string, PlanTask> {
  const tasks: Record<string, PlanTask> = {};
  for (const task of Object.values(previous?.rows[actorUuid]?.tasks ?? {})) {
    if (!task.finished && task.daysWorked > 0)
      tasks[task.id] = structuredClone(task);
  }
  return tasks;
}

export interface CreatePlanCommand {
  rosterKey: string;
  /** Roster members as read by the GM's client. Each gets a row and the plan's days. */
  memberUuids: readonly string[];
  days: number;
}

/**
 * Starts a calendar of `days` downtime days and grants those days to every member, in one step.
 * A finished calendar is replaced; one still being planned or checked must be cancelled first.
 */
export function createPlan(
  state: WorldState,
  command: CreatePlanCommand,
  ctx: OperationContext,
): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const days = assertDays(command.days);
  const roster = rosterStateFor(draft, command.rosterKey);
  const previous = Object.hasOwn(draft.plans, command.rosterKey)
    ? draft.plans[command.rosterKey]
    : undefined;
  if (previous && previous.status !== "done")
    throw new DomainError(
      "plan-open",
      "Finish or cancel the current downtime calendar first.",
    );
  const members = [...new Set(command.memberUuids)].filter(isUuid);
  if (members.length === 0)
    throw new DomainError(
      "no-actors",
      "This party has no members to plan for.",
    );
  const rows: Record<string, PlanRow> = {};
  for (const actorUuid of members) {
    rows[actorUuid] = {
      days: Array.from({ length: days }, () => null),
      tasks: carriedTasks(previous, actorUuid),
    };
    const budget = (roster.downtime[actorUuid] ??= { granted: 0, spent: 0 });
    budget.granted += days;
    appendHistory(draft, ctx, ctx.newId(), "downtime-granted", {
      rosterKey: command.rosterKey,
      actorUuid,
      reasonCode: String(days),
      note: "calendar",
    });
  }
  draft.plans[command.rosterKey] = {
    id: ctx.newId(),
    rosterKey: command.rosterKey,
    days,
    status: "planning",
    rows,
    checks: {},
    createdWorldTime: ctx.worldTime,
    ranWorldTime: null,
    ranDays: 0,
    results: {},
  };
  roster.revision += 1;
  appendHistory(draft, ctx, ctx.operationId, "plan-created", {
    rosterKey: command.rosterKey,
    reasonCode: String(days),
  });
  return finish(draft);
}

/**
 * Cancels a calendar that has not finished. The days it granted and did not run are taken back
 * (never below what was already spent). Unfinished work that has days on it is kept for the next
 * calendar, and what the days already run did stays recorded.
 */
export function cancelPlan(
  state: WorldState,
  command: { rosterKey: string },
  ctx: OperationContext,
): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const plan = planFor(draft, command.rosterKey);
  if (plan.status === "done")
    throw new DomainError("plan-status", "That calendar already ran.");
  const roster = rosterStateFor(draft, command.rosterKey);
  for (const actorUuid of Object.keys(plan.rows)) {
    const budget = roster.downtime[actorUuid];
    if (budget)
      budget.granted = Math.max(budget.spent, budget.granted - (plan.days - plan.ranDays));
  }
  // Keep carried, unfinished work for the next calendar: the cancelled plan becomes a finished one
  // with no days worked and only those tasks.
  const kept: Record<string, PlanRow> = {};
  for (const [actorUuid, row] of Object.entries(plan.rows)) {
    const tasks = Object.fromEntries(
      Object.entries(row.tasks).filter(
        ([, t]) => !t.finished && t.daysWorked > 0,
      ),
    );
    kept[actorUuid] = {
      days: Array.from({ length: plan.days }, () => null),
      tasks,
    };
  }
  draft.plans[command.rosterKey] = {
    ...plan,
    status: "done",
    rows: kept,
    checks: {},
    ranDays: plan.days,
    ranWorldTime: plan.ranDays > 0 ? plan.ranWorldTime : null,
    results: plan.ranDays > 0 ? plan.results : {},
  };
  roster.revision += 1;
  appendHistory(draft, ctx, ctx.operationId, "plan-cancelled", {
    rosterKey: command.rosterKey,
    reasonCode: String(plan.days),
  });
  return finish(draft);
}

export interface AddTaskCommand {
  rosterKey: string;
  actorUuid: string;
  activityId: string;
  /** Already validated by the activity's rules module. */
  inputs: Record<string, unknown>;
  targetUuids: readonly string[];
  overrideReason?: string | null;
  /** Days to put the new task on (indexes from 0). */
  days?: readonly number[];
  /** Activities the calendar can run (the caller's list); anything else is refused. */
  allowed: ReadonlySet<string>;
}

function assertDayIndexes(
  plan: DowntimePlan,
  days: readonly number[],
): number[] {
  const unique = [...new Set(days)];
  if (!unique.every((d) => Number.isSafeInteger(d) && d >= 0 && d < plan.days))
    throw new DomainError("invalid-days", "That day is not on this calendar.");
  return unique;
}

/** Adds a task to a character's calendar, optionally placing it on some days. Returns its ID. */
export function addPlanTask(
  state: WorldState,
  command: AddTaskCommand,
  ctx: OperationContext,
): OperationResult & { taskId: string | null } {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return { ...unchanged(state), taskId: null };
  const plan = planFor(draft, command.rosterKey);
  requireStatus(plan, "planning");
  const row = rowFor(plan, command.actorUuid);
  if (!command.allowed.has(command.activityId))
    throw new DomainError(
      "not-on-calendar",
      "That activity cannot be planned on the calendar.",
    );
  if (!isPlainObject(command.inputs) || !isJsonValue(command.inputs))
    throw new DomainError(
      "invalid-inputs",
      "Activity inputs must be plain data.",
    );
  const targetUuids = [...command.targetUuids];
  if (!targetUuids.every(isUuid) || targetUuids.length > 20)
    throw new DomainError("invalid-target", "A target UUID is malformed.");
  if (Object.keys(row.tasks).length >= 20)
    throw new DomainError(
      "too-many-tasks",
      "A character can have at most 20 tasks on one calendar.",
    );
  const id = ctx.newId();
  row.tasks[id] = {
    id,
    activityId: command.activityId,
    inputs: structuredClone(command.inputs),
    targetUuids,
    overrideReason: sanitizeNote(command.overrideReason ?? "") || null,
    daysWorked: 0,
    job: {},
    finished: false,
  };
  for (const day of assertDayIndexes(plan, command.days ?? []))
    row.days[day] = id;
  rosterStateFor(draft, command.rosterKey).revision += 1;
  return { ...finish(draft), taskId: id };
}

/** Puts a task (or a free day, with null) on some of a character's days. */
export function setPlanDays(
  state: WorldState,
  command: {
    rosterKey: string;
    actorUuid: string;
    days: readonly number[];
    taskId: string | null;
  },
  ctx: OperationContext,
): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const plan = planFor(draft, command.rosterKey);
  requireStatus(plan, "planning");
  const row = rowFor(plan, command.actorUuid);
  if (command.taskId !== null) {
    const task = row.tasks[command.taskId];
    if (!task)
      throw new DomainError(
        "unknown-task",
        "That task is not on this character's calendar.",
      );
    if (task.finished)
      throw new DomainError("task-finished", "That task is already finished.");
  }
  for (const day of assertDayIndexes(plan, command.days))
    row.days[day] = command.taskId;
  rosterStateFor(draft, command.rosterKey).revision += 1;
  return finish(draft);
}

/** Removes a task that has not been worked on yet; its days become free. */
export function removePlanTask(
  state: WorldState,
  command: { rosterKey: string; actorUuid: string; taskId: string },
  ctx: OperationContext,
): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const plan = planFor(draft, command.rosterKey);
  requireStatus(plan, "planning");
  const row = rowFor(plan, command.actorUuid);
  const task = row.tasks[command.taskId];
  if (!task)
    throw new DomainError(
      "unknown-task",
      "That task is not on this character's calendar.",
    );
  if (task.daysWorked > 0 && !task.finished)
    throw new DomainError(
      "task-started",
      "Work already done on this task is kept; leave its days free instead.",
    );
  delete row.tasks[command.taskId];
  row.days = row.days.map((d) => (d === command.taskId ? null : d));
  rosterStateFor(draft, command.rosterKey).revision += 1;
  return finish(draft);
}

/**
 * Replaces a character's days and new tasks with a plan their player proposed and the GM accepted.
 * Tasks the row already has (carried work) may be referenced; new ones are added.
 */
export function replacePlanRow(
  state: WorldState,
  command: {
    rosterKey: string;
    actorUuid: string;
    /** New tasks keyed by the proposal's own keys. */
    newTasks: Record<
      string,
      Omit<PlanTask, "id" | "daysWorked" | "job" | "finished">
    >;
    /** Per day: an existing task ID, a key of newTasks, or null. */
    days: readonly (string | null)[];
    allowed: ReadonlySet<string>;
    /** The player who proposed it, when the platform attested that and they still own the actor. */
    originUserId?: string | null;
  },
  ctx: OperationContext,
): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const plan = planFor(draft, command.rosterKey);
  requireStatus(plan, "planning");
  const row = rowFor(plan, command.actorUuid);
  if (command.days.length !== plan.days)
    throw new DomainError(
      "invalid-days",
      "The proposal does not match the calendar's length.",
    );
  if (Object.keys(command.newTasks).length > 20)
    throw new DomainError(
      "too-many-tasks",
      "A character can have at most 20 tasks on one calendar.",
    );
  // Tasks the proposal no longer uses are dropped, unless work was already done on them. Tasks its
  // days still name are kept: a player who adds a second activity keeps the first one as it is.
  const stillUsed = new Set(command.days.filter((d): d is string => d !== null));
  for (const [id, task] of Object.entries(row.tasks))
    if (task.daysWorked === 0 && !stillUsed.has(id)) delete row.tasks[id];
  const ids = new Map<string, string>();
  for (const [key, task] of Object.entries(command.newTasks)) {
    if (!command.allowed.has(task.activityId))
      throw new DomainError(
        "not-on-calendar",
        "That activity cannot be planned on the calendar.",
      );
    if (
      !isPlainObject(task.inputs) ||
      !isJsonValue(task.inputs) ||
      !task.targetUuids.every(isUuid)
    )
      throw new DomainError(
        "invalid-inputs",
        "Activity inputs must be plain data.",
      );
    const id = ctx.newId();
    ids.set(key, id);
    row.tasks[id] = {
      ...structuredClone(task),
      id,
      overrideReason: task.overrideReason ?? null,
      daysWorked: 0,
      job: {},
      finished: false,
    };
  }
  row.days = command.days.map((d) => {
    if (d === null) return null;
    const id =
      ids.get(d) ?? (row.tasks[d] && !row.tasks[d].finished ? d : undefined);
    if (!id)
      throw new DomainError(
        "unknown-task",
        "The proposal refers to a task that is not on the calendar.",
      );
    return id;
  });
  rosterStateFor(draft, command.rosterKey).revision += 1;
  appendHistory(draft, ctx, ctx.operationId, "proposal-accepted", {
    rosterKey: command.rosterKey,
    actorUuid: command.actorUuid,
    originUserId: command.originUserId ?? null,
    reasonCode: "calendar",
  });
  return finish(draft);
}

/** What a check the plan needs looks like before it has an ID. */
export type CheckSpec = Omit<PlanCheck, "id" | "result">;

/** Moves to gathering checks: the planned days are fixed and the checks given are listed. */
export function beginPlanChecks(
  state: WorldState,
  command: { rosterKey: string; checks: readonly CheckSpec[] },
  ctx: OperationContext,
): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const plan = planFor(draft, command.rosterKey);
  requireStatus(plan, "planning");
  plan.checks = {};
  addChecks(plan, command.checks, ctx);
  plan.status = "checks";
  rosterStateFor(draft, command.rosterKey).revision += 1;
  return finish(draft);
}

/**
 * Adds checks that have come due while the calendar runs (checks made as the days come). A check
 * already listed for the same character, task and day is not added twice.
 */
export function addPlanChecks(
  state: WorldState,
  command: { rosterKey: string; checks: readonly CheckSpec[] },
  ctx: OperationContext,
): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const plan = planFor(draft, command.rosterKey);
  requireStatus(plan, "checks");
  const fresh = command.checks.filter(
    (spec) =>
      !Object.values(plan.checks).some(
        (c) => c.actorUuid === spec.actorUuid && c.taskId === spec.taskId && c.day === spec.day,
      ),
  );
  if (fresh.length === 0) return unchanged(state);
  addChecks(plan, fresh, ctx);
  rosterStateFor(draft, command.rosterKey).revision += 1;
  return finish(draft);
}

function addChecks(plan: DowntimePlan, specs: readonly CheckSpec[], ctx: OperationContext): void {
  for (const spec of specs) {
    const row = rowFor(plan, spec.actorUuid);
    if (!row.tasks[spec.taskId])
      throw new DomainError(
        "unknown-task",
        "A check refers to a task that is not on the calendar.",
      );
    if (!STATISTIC.test(spec.statistic))
      throw new DomainError("invalid-statistic", "Choose a statistic.");
    if (spec.dc !== null && (!isCount(spec.dc) || spec.dc > 200))
      throw new DomainError(
        "invalid-dc",
        "A DC must be a whole number from 0 to 200.",
      );
    if (spec.day !== null && !(isCount(spec.day) && spec.day < plan.days))
      throw new DomainError(
        "invalid-days",
        "That day is not on this calendar.",
      );
    const id = ctx
      .newId()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "0")
      .slice(0, 16)
      .padEnd(16, "0");
    // Only the stored fields: a caller's extra data (the day a check is needed on) is not kept.
    plan.checks[id] = { id, actorUuid: spec.actorUuid, taskId: spec.taskId, day: spec.day, statistic: spec.statistic, dc: spec.dc, result: null };
  }
}

/** Back to planning; the checks gathered so far are discarded. Not once days have run. */
export function reopenPlan(
  state: WorldState,
  command: { rosterKey: string },
  ctx: OperationContext,
): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const plan = planFor(draft, command.rosterKey);
  requireStatus(plan, "checks");
  if (plan.ranDays > 0)
    throw new DomainError("plan-status", "Some days have already run, so the calendar can no longer be changed.");
  plan.status = "planning";
  plan.checks = {};
  rosterStateFor(draft, command.rosterKey).revision += 1;
  return finish(draft);
}

/** Changes a check's statistic or DC before it is rolled. */
export function editPlanCheck(
  state: WorldState,
  command: {
    rosterKey: string;
    checkId: string;
    statistic: string;
    dc: number | null;
  },
  ctx: OperationContext,
): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const plan = planFor(draft, command.rosterKey);
  requireStatus(plan, "checks");
  const check = plan.checks[command.checkId];
  if (!check)
    throw new DomainError(
      "unknown-check",
      "That check is not on the calendar.",
    );
  if (check.result)
    throw new DomainError("check-done", "That check was already rolled.");
  if (!STATISTIC.test(command.statistic))
    throw new DomainError("invalid-statistic", "Choose a statistic.");
  if (command.dc !== null && (!isCount(command.dc) || command.dc > 200))
    throw new DomainError(
      "invalid-dc",
      "A DC must be a whole number from 0 to 200.",
    );
  check.statistic = command.statistic;
  check.dc = command.dc;
  return finish(draft);
}

/**
 * Records a check's result. A second result is taken only as a reroll (once), and only when the
 * caller says it is one; otherwise the first result stands.
 */
export function recordPlanCheck(
  state: WorldState,
  command: {
    rosterKey: string;
    checkId: string;
    result: PlanCheckResult;
    reroll?: boolean;
  },
  ctx: OperationContext,
): OperationResult {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return unchanged(state);
  const plan = planFor(draft, command.rosterKey);
  requireStatus(plan, "checks");
  const check = plan.checks[command.checkId];
  if (!check)
    throw new DomainError(
      "unknown-check",
      "That check is not on the calendar.",
    );
  if (check.result) {
    if (!command.reroll) return unchanged(state);
    if (check.result.reroll !== null)
      throw new DomainError(
        "already-rerolled",
        "That check was already rerolled.",
      );
  } else if (command.reroll) {
    throw new DomainError("not-rolled", "That check has not been rolled yet.");
  }
  if (!isDegree(command.result.degree))
    throw new DomainError("invalid-outcome", "Choose a degree of success.");
  check.result = {
    ...structuredClone(command.result),
    rolledBy: sanitizeNote(command.result.rolledBy, 80),
    // A reroll keeps the resources read at the first roll.
    resources:
      check.result && command.reroll
        ? check.result.resources
        : { ...command.result.resources },
  };
  rosterStateFor(draft, command.rosterKey).revision += 1;
  appendHistory(draft, ctx, ctx.operationId, "check-recorded", {
    rosterKey: command.rosterKey,
    actorUuid: check.actorUuid,
    activityId:
      plan.rows[check.actorUuid]?.tasks[check.taskId]?.activityId ?? null,
    resolution: command.result.method === "manual" ? "manual" : "rolled",
    degree: command.result.degree,
    reasonCode: command.reroll ? "calendar-reroll" : "calendar",
  });
  return finish(draft);
}

export interface PlanRunActor {
  actorUuid: string;
  /** The tasks as they stand after the run. */
  tasks: Record<string, Pick<PlanTask, "daysWorked" | "job" | "finished">>;
  /** Changes to documents, in the order they happen. */
  steps: StepPlan[];
  /**
   * The same changes, by task. Each group is opened as its own operation, so one task waiting for
   * the GM does not hold back another. Without groups, all the steps form one.
   */
  groups?: { taskId: string; label: string; steps: StepPlan[] }[];
  /** Public summary lines. */
  lines: string[];
  /** Downtime days this character spends. */
  days: number;
}

/**
 * Records a run of the calendar's days from `fromDay` (the days already run) up to `toDay`
 * (default: the end): tasks move on, days are spent, and the changes to documents are opened as
 * operations (one per task, split when long) to be applied step by step. The calendar is done when
 * its last day has run. Returns each character's operation IDs, in order.
 */
export function completePlanRun(
  state: WorldState,
  command: {
    rosterKey: string;
    planId: string;
    actors: readonly PlanRunActor[];
    fromDay?: number;
    toDay?: number;
  },
  ctx: OperationContext,
): OperationResult & { operationIds: Record<string, string[]> } {
  const { draft, duplicate } = begin(state, ctx);
  if (duplicate) return { ...unchanged(state), operationIds: {} };
  const plan = planFor(draft, command.rosterKey);
  if (plan.id !== command.planId)
    throw new DomainError(
      "stale-revision",
      "The calendar changed since this run was worked out.",
    );
  requireStatus(plan, "checks");
  if (Object.values(plan.checks).some((c) => c.result === null))
    throw new DomainError("checks-missing", "Some checks have no result yet.");
  const fromDay = command.fromDay ?? plan.ranDays;
  const toDay = command.toDay ?? plan.days;
  if (fromDay !== plan.ranDays)
    throw new DomainError("stale-revision", "The calendar changed since this run was worked out.");
  if (!isCount(toDay) || toDay <= fromDay || toDay > plan.days)
    throw new DomainError("invalid-days", "Those days are not on this calendar.");
  const roster = rosterStateFor(draft, command.rosterKey);
  const operationIds: Record<string, string[]> = {};
  for (const actor of command.actors) {
    const ids: string[] = (operationIds[actor.actorUuid] = []);
    const row = rowFor(plan, actor.actorUuid);
    for (const [taskId, update] of Object.entries(actor.tasks)) {
      const task = row.tasks[taskId];
      if (!task)
        throw new DomainError(
          "unknown-task",
          "The run refers to a task that is not on the calendar.",
        );
      if (
        !isCount(update.daysWorked) ||
        !isPlainObject(update.job) ||
        !isJsonValue(update.job)
      )
        throw new DomainError("invalid-inputs", "Job data must be plain data.");
      task.daysWorked = update.daysWorked;
      task.job = structuredClone(update.job);
      task.finished = update.finished;
    }
    const budget = (roster.downtime[actor.actorUuid] ??= {
      granted: 0,
      spent: 0,
    });
    const spend = Math.min(actor.days, budget.granted - budget.spent);
    if (spend > 0) {
      budget.spent += spend;
      appendHistory(draft, ctx, ctx.newId(), "downtime-spent", {
        rosterKey: command.rosterKey,
        actorUuid: actor.actorUuid,
        reasonCode: String(spend),
        note: "calendar",
      });
    }
    plan.results[actor.actorUuid] = [...(plan.results[actor.actorUuid] ?? []), ...actor.lines.map((l) => sanitizeNote(l, 300))].slice(-60);
    const groups =
      actor.groups ??
      (actor.steps.length > 0
        ? [{ taskId: "", label: actor.lines.join(" · "), steps: actor.steps }]
        : []);
    for (const group of groups)
      for (let start = 0; start < group.steps.length; start += 50) {
        const steps = validateSteps(group.steps.slice(start, start + 50));
        const id = ctx.newId();
        const operation: Operation = {
          id,
          kind: "calendar-run",
          rosterKey: command.rosterKey,
          assignmentId: null,
          status: "applying",
          summary: sanitizeNote(group.label, 500),
          steps,
          closesAssignment: false,
          userId: ctx.userId,
          createdWorldTime: ctx.worldTime,
          updatedWorldTime: ctx.worldTime,
        };
        draft.operations[id] = operation;
        ids.push(id);
      }
  }
  plan.ranDays = toDay;
  if (toDay === plan.days) plan.status = "done";
  plan.ranWorldTime = ctx.worldTime;
  roster.revision += 1;
  appendHistory(draft, ctx, ctx.operationId, "plan-run", {
    rosterKey: command.rosterKey,
    reasonCode: String(toDay - fromDay),
  });
  return { ...finish(draft), operationIds };
}
