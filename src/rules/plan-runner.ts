import type { CheckSpec, DowntimePlan, PlanCheck, PlanRunActor, PlanTask } from "../domain/plans.ts";
import { purse } from "../domain/money.ts";
import type { StepPlan } from "../domain/resolution.ts";
import type { ActivityDefinition, Assignment, Degree } from "../domain/types.ts";
import { retrainingChecklist, type RetrainingKind } from "./downtime-misc.ts";
import { formatCopper } from "./tables.ts";
import { DEGREE_LABELS, NO_COMPANIONS, type ActorReading, type Companions, type ItemReading, type PlanInput, type PlannerRegistry } from "./planners.ts";

/**
 * Works out a downtime calendar: which checks it needs, then what every planned day does.
 *
 * Each calendar activity is run with its own rules module (the same planners the single-activity
 * flow uses), day by day, on a stand-in assignment that carries the task's days and job data. The
 * result is the tasks' new state, the changes to make to documents in the order they happen, and
 * a public summary. Pure: readings of actors and items are handed in.
 *
 * Which activities the calendar can run, and how each uses its days:
 *  - earn-income: one check when the job starts; every day earns the rate; what was earned is added
 *    to the character's coins at the end of the run and the job ends.
 *  - craft: materials are paid on the first day; after the setup days the check is applied; extra
 *    days lower the remaining cost; a finished item is handed over at once. Unfinished work is
 *    carried to the next calendar.
 *  - daily (Long-Term Rest): each day is resolved on its own, with no check.
 *  - daily-check (Subsist, Treat Disease): each day has its own check and outcome.
 *  - retraining: days add up; when the activity's time is reached, its checklist is opened.
 *  - one-off (Learn a Spell): takes less than a day; resolved once, on its first planned day.
 * Create Forgery (always secret) and custom projects are not run by the calendar.
 */

export type CalendarBehavior = "earn-income" | "craft" | "daily" | "daily-check" | "retraining" | "one-off";

export const CALENDAR_BEHAVIORS: Readonly<Record<string, CalendarBehavior>> = {
  "pf2e.earn-income": "earn-income",
  "pf2e.craft": "craft",
  "pf2e.long-term-rest": "daily",
  "pf2e.subsist": "daily-check",
  "pf2e.treat-disease": "daily-check",
  "pf2e.retraining": "retraining",
  "pf2e.learn-a-spell": "one-off",
  // SF2e: Earn Income only (credits). Its other downtime activities are track-only.
  "sf2e.earn-income": "earn-income",
};

export interface RunnerInput {
  plan: DowntimePlan;
  definitions: (activityId: string) => ActivityDefinition | undefined;
  planners: PlannerRegistry;
  /** Actor readings by UUID. */
  actors: Readonly<Record<string, ActorReading | null>>;
  /** Readings of each task's targets, keyed `<actorUuid>|<taskId>`. */
  targets: Readonly<Record<string, (ActorReading | ItemReading | null)[]>>;
  worldTime: number;
  companions?: Companions;
  /** Activity labels for the summary. */
  label: (activityId: string) => string;
}

/** A stand-in assignment so an activity's rules can work on a calendar task. */
export function taskAssignment(task: Pick<PlanTask, "id" | "activityId" | "inputs" | "targetUuids" | "overrideReason" | "daysWorked" | "job">, actorUuid: string, definition: ActivityDefinition, worldTime: number): Assignment {
  return {
    id: task.id,
    actorUuid,
    activityId: task.activityId,
    mode: "downtime",
    lane: "downtime",
    inputs: structuredClone(task.inputs),
    targetUuids: [...task.targetUuids],
    plannedStart: null,
    start: null,
    due: null,
    status: "active",
    revision: 0,
    originUserId: null,
    sourceRule: { ...definition.rules },
    visibility: "public",
    operationId: null,
    note: "",
    createdWorldTime: worldTime,
    updatedWorldTime: worldTime,
    durationSeconds: null,
    remainingSeconds: null,
    suspendedBy: null,
    overrideReason: task.overrideReason,
    daysWorked: task.daysWorked,
    job: structuredClone(task.job),
    outcome: null,
  };
}

/** The days (from 0) a task is planned on. */
export function taskDays(plan: DowntimePlan, actorUuid: string, taskId: string): number[] {
  const row = plan.rows[actorUuid];
  if (!row) return [];
  return row.days.flatMap((d, i) => (d === taskId ? [i] : []));
}

function baseInput(input: RunnerInput, actorUuid: string, task: PlanTask, definition: ActivityDefinition): Omit<PlanInput, "method" | "degree" | "check" | "secret" | "dice"> {
  return {
    definition,
    assignment: taskAssignment(task, actorUuid, definition, input.worldTime),
    worldTime: input.worldTime,
    actor: input.actors[actorUuid] ?? null,
    targets: input.targets[`${actorUuid}|${task.id}`] ?? [],
    project: null,
    companions: input.companions ?? NO_COMPANIONS,
    handledElsewhere: [],
  };
}

function craftJob(job: Record<string, unknown>): { stage?: string; setupDays?: number; deliveredAt?: unknown } {
  return job as { stage?: string; setupDays?: number; deliveredAt?: unknown };
}

/** A check the calendar needs, and the day (from 0) its result is first used. */
export interface CheckNeed extends CheckSpec {
  neededOn: number;
}

/**
 * The checks the calendar's days from `fromDay` on need, with the statistic and DC the activity's
 * rules suggest, and the day each is needed on. A Craft check is asked for only when the planned
 * days reach the end of its setup.
 */
export function checksNeeded(input: RunnerInput, fromDay = 0): CheckNeed[] {
  const checks: CheckNeed[] = [];
  for (const [actorUuid, row] of Object.entries(input.plan.rows)) {
    for (const task of Object.values(row.tasks)) {
      if (task.finished) continue;
      const days = taskDays(input.plan, actorUuid, task.id).filter((d) => d >= fromDay);
      if (days.length === 0) continue;
      const behavior = CALENDAR_BEHAVIORS[task.activityId];
      const definition = input.definitions(task.activityId);
      if (!behavior || !definition) continue;
      const planner = input.planners.for(task.activityId);
      const base = baseInput(input, actorUuid, task, definition);
      const suggestion = planner.suggest?.({ ...base }) ?? { statistics: [...definition.statistics], dc: null, dcNote: "", secret: false };
      const actor = input.actors[actorUuid];
      // With nothing suggested (no trained skill for Earn Income, say), start from one of the
      // character's skills; the GM can change it before the check is rolled.
      const statistic = suggestion.statistics.find((s) => actor?.skills[s]) ?? suggestion.statistics[0] ?? Object.keys(actor?.skills ?? {})[0] ?? "perception";
      const spec = (day: number | null, neededOn: number): CheckNeed => ({ actorUuid, taskId: task.id, day, statistic, dc: suggestion.dc, neededOn });
      if (behavior === "earn-income" && Object.keys(task.job).length === 0) checks.push(spec(null, days[0]!));
      else if (behavior === "one-off") checks.push(spec(null, days[0]!));
      else if (behavior === "daily-check") for (const day of days) checks.push(spec(day, day));
      else if (behavior === "craft") {
        let job = craftJob(task.job);
        if (!job.stage) {
          // Not started yet: the setup length comes from starting it.
          try {
            job = craftJob(planner.planAction?.({ ...base, method: "no-check", degree: null, check: null, secret: false, dice: {} }, "start").job ?? {});
          } catch {
            continue;
          }
        }
        if (job.stage === "setup" && typeof job.setupDays === "number") {
          // The check comes on the day the setup is finished.
          const left = Math.max(1, job.setupDays - task.daysWorked);
          if (days.length >= left) checks.push(spec(null, days[left - 1]!));
        }
      }
    }
  }
  return checks;
}

interface TaskRun {
  task: PlanTask;
  definition: ActivityDefinition;
  behavior: CalendarBehavior;
  /** Days worked in this run. */
  worked: number;
  notes: string[];
  stopped: boolean;
  /** This task's changes, in order. Each task is applied on its own (see runPlan). */
  steps: StepPlan[];
}

function prefixed(steps: readonly StepPlan[], counter: { n: number }): StepPlan[] {
  return steps.map((step) => ({ ...structuredClone(step), id: `s${counter.n++}-${step.id}`.slice(0, 40) }));
}

/** The kept result of a check, as the rules modules read it. */
function asCheck(check: PlanCheck | undefined): { degree: Degree; check: PlanInput["check"] } | null {
  if (!check?.result) return null;
  return {
    degree: check.result.degree,
    check: { statistic: check.statistic, dc: check.dc, total: check.result.total, natural: check.result.natural, degree: check.result.degree, secret: false },
  };
}

/** True when a check for this character, task and day is on the calendar with a result. */
function hasResult(checks: readonly PlanCheck[], need: CheckSpec): boolean {
  return checks.some((c) => c.actorUuid === need.actorUuid && c.taskId === need.taskId && c.day === need.day && c.result !== null);
}

/**
 * The first day, from `fromDay`, that needs a check the calendar has no result for, or null. The
 * days before it can run without anyone deciding anything.
 */
export function firstDayNeedingCheck(needs: readonly CheckNeed[], checks: readonly PlanCheck[]): number | null {
  const open = needs.filter((n) => !hasResult(checks, n)).map((n) => n.neededOn);
  return open.length > 0 ? Math.min(...open) : null;
}

/**
 * Runs the calendar's planned days from `fromDay` up to (not including) `toDay`; by default all of
 * them. The checks those days use must have results (see checksNeeded). Days are taken in order
 * for each character, so a task resumed after another one picks up where it left off. A task with
 * planned days after `toDay` is not wrapped up: its income is paid so far and it carries on.
 */
export function runPlan(input: RunnerInput, range: { fromDay?: number; toDay?: number } = {}): { actors: PlanRunActor[]; gmDecisions: Record<string, string[]> } {
  const fromDay = range.fromDay ?? 0;
  const toDay = range.toDay ?? input.plan.days;
  const actors: PlanRunActor[] = [];
  const gmDecisions: Record<string, string[]> = {};
  const checks = Object.values(input.plan.checks);
  for (const [actorUuid, row] of Object.entries(input.plan.rows)) {
    const later = (taskId: string) => row.days.some((t, d) => d >= toDay && t === taskId);
    const accruedAtStart = new Map<string, number>();
    const runs = new Map<string, TaskRun>();
    const counter = { n: 0 };
    const decisions: string[] = [];
    const runOf = (taskId: string): TaskRun | null => {
      const existing = runs.get(taskId);
      if (existing) return existing;
      const original = row.tasks[taskId];
      const definition = original ? input.definitions(original.activityId) : undefined;
      const behavior = original ? CALENDAR_BEHAVIORS[original.activityId] : undefined;
      if (!original || !definition || !behavior) return null;
      const run: TaskRun = { task: structuredClone(original), definition, behavior, worked: 0, notes: [], stopped: original.finished, steps: [] };
      runs.set(taskId, run);
      accruedAtStart.set(taskId, (original.job as { accruedCopper?: number }).accruedCopper ?? 0);
      return run;
    };
    const checkFor = (taskId: string, day: number | null) => checks.find((c) => c.actorUuid === actorUuid && c.taskId === taskId && c.day === day);
    const apply = (run: TaskRun, planned: { steps: StepPlan[]; job?: Record<string, unknown>; gmDecisions?: string[] }) => {
      run.steps.push(...prefixed(planned.steps, counter));
      if (planned.job !== undefined) run.task.job = structuredClone(planned.job);
      for (const d of planned.gmDecisions ?? []) if (!decisions.includes(d)) decisions.push(d);
    };

    row.days.forEach((taskId, day) => {
      if (taskId === null || day < fromDay || day >= toDay) return;
      const run = runOf(taskId);
      if (!run || run.stopped) return;
      const planner = input.planners.for(run.task.activityId);
      const base = () => baseInput(input, actorUuid, run.task, run.definition);
      const full = (check: { degree: Degree; check: PlanInput["check"] } | null): PlanInput => ({
        ...base(),
        method: check ? "rolled" : "no-check",
        degree: check?.degree ?? null,
        check: check?.check ?? null,
        secret: false,
        dice: {},
      });

      switch (run.behavior) {
        case "earn-income": {
          if (Object.keys(run.task.job).length === 0) {
            const result = asCheck(checkFor(run.task.id, null));
            if (!result) {
              run.notes.push("No check result; nothing was earned.");
              run.stopped = true;
              return;
            }
            const planned = planner.plan(full(result));
            // The check sets the rate; the payout is made once, at the end of the run.
            apply(run, { steps: [], job: planned.job, gmDecisions: planned.gmDecisions });
            run.notes.push(planned.outcome.summary);
            if (Object.keys(run.task.job).length === 0) {
              // No job (an untrained skill, say): nothing is earned on any of its days.
              run.stopped = true;
              return;
            }
            if ((run.task.job as { ended?: boolean }).ended) {
              run.task.finished = true;
              run.stopped = true;
              return;
            }
          }
          run.task.job = planner.accrue?.(taskAssignment(run.task, actorUuid, run.definition, input.worldTime), 1) ?? run.task.job;
          run.task.daysWorked += 1;
          run.worked += 1;
          return;
        }
        case "craft": {
          if (Object.keys(run.task.job).length === 0) {
            const started = planner.planAction?.(full(null), "start");
            if (!started || Object.keys(started.job ?? {}).length === 0) {
              run.notes.push(started?.outcome.summary ?? "The item could not be read.");
              for (const d of started?.gmDecisions ?? []) if (!decisions.includes(d)) decisions.push(d);
              run.stopped = true;
              return;
            }
            apply(run, started);
            run.notes.push(started.outcome.summary);
          }
          run.task.daysWorked += 1;
          run.worked += 1;
          const job = craftJob(run.task.job);
          if (job.stage === "setup" && typeof job.setupDays === "number" && run.task.daysWorked >= job.setupDays) {
            const result = asCheck(checkFor(run.task.id, null));
            if (!result) {
              run.notes.push("Setup done; the Craft check has no result yet.");
              return;
            }
            const checked = planner.planAction!(full(result), "check");
            apply(run, checked);
            run.notes.push(checked.outcome.summary);
            const after = craftJob(run.task.job);
            if (after.stage === "failed" || after.stage === "delivered") {
              run.task.finished = true;
              run.stopped = true;
            }
            return;
          }
          if (job.stage === "checked" || job.stage === "working") {
            run.task.job = planner.accrue?.(taskAssignment(run.task, actorUuid, run.definition, input.worldTime), 1) ?? run.task.job;
            const settled = planner.settle?.(base());
            if (settled) {
              apply(run, settled);
              run.notes.push(settled.summary);
              if (settled.closes) {
                run.task.finished = true;
                run.stopped = true;
              }
            }
          }
          return;
        }
        case "daily":
        case "daily-check": {
          const result = run.behavior === "daily-check" ? asCheck(checkFor(run.task.id, day)) : null;
          if (run.behavior === "daily-check" && !result) {
            run.notes.push(`Day ${day + 1}: no check result.`);
            return;
          }
          const planned = planner.plan(full(result));
          apply(run, planned);
          run.notes.push(`Day ${day + 1}: ${result ? `${DEGREE_LABELS[result.degree]}. ` : ""}${planned.outcome.summary}`);
          run.task.daysWorked += 1;
          run.worked += 1;
          return;
        }
        case "retraining": {
          run.task.daysWorked += 1;
          run.worked += 1;
          return;
        }
        case "one-off": {
          const result = asCheck(checkFor(run.task.id, null));
          if (!result) {
            run.notes.push("No check result.");
            run.stopped = true;
            return;
          }
          const planned = planner.plan(full(result));
          apply(run, planned);
          run.notes.push(`${DEGREE_LABELS[result.degree]}. ${planned.outcome.summary}`);
          run.task.daysWorked += 1;
          run.worked += 1;
          run.task.finished = true;
          run.stopped = true;
          return;
        }
      }
    });

    // End of the run: income earned is paid and the job ends; retraining that reached its time
    // opens its checklist.
    for (const run of runs.values()) {
      const planner = input.planners.for(run.task.activityId);
      if (run.behavior === "earn-income" && Object.keys(run.task.job).length > 0) {
        const settled = planner.settle?.(baseInput(input, actorUuid, run.task, run.definition));
        if (settled) apply(run, settled);
        const job = run.task.job as { accruedCopper?: number };
        const earned = (job.accruedCopper ?? 0) - (accruedAtStart.get(run.task.id) ?? 0);
        if (run.worked > 0) run.notes.push(`${run.worked} day${run.worked === 1 ? "" : "s"} worked: ${formatCopper(earned)} earned, added to the character's ${purse()}.`);
        if (!later(run.task.id)) {
          run.task.job = { ...run.task.job, ended: true };
          run.task.finished = true;
        }
      }
      if (run.behavior === "retraining" && run.worked > 0) {
        const planned = planner.plan({ ...baseInput(input, actorUuid, run.task, run.definition), method: "no-check", degree: null, check: null, secret: false, dice: {} });
        const kind = (typeof run.task.inputs.kind === "string" ? run.task.inputs.kind : "feat") as RetrainingKind;
        // A retraining with no fixed time (a class feature) is finished when its planned days end.
        const required = retrainingChecklist(kind).days;
        if (required === null || run.task.daysWorked >= required) {
          apply(run, planned);
          run.notes.push(planned.outcome.summary);
          run.task.finished = true;
        } else {
          run.notes.push(later(run.task.id) ? `${run.task.daysWorked} of ${required} days done.` : `${run.task.daysWorked} of ${required} days done; it continues on the next calendar.`);
        }
      }
      // Each day of a daily activity stands alone: nothing carries over to the next calendar.
      if ((run.behavior === "daily" || run.behavior === "daily-check") && run.worked > 0 && !later(run.task.id)) run.task.finished = true;
      if (run.behavior === "craft" && !run.task.finished && run.worked > 0 && !later(run.task.id)) {
        run.notes.push("Not finished; it continues on the next calendar.");
      }
    }

    const lines = [...runs.values()]
      .filter((run) => run.notes.length > 0 || run.worked > 0)
      .map((run) => `${input.label(run.task.activityId)} (${run.worked} day${run.worked === 1 ? "" : "s"}): ${run.notes.join(" ")}`.trim());
    const free = row.days.filter((d, i) => d === null && i >= fromDay && i < toDay).length;
    if (free > 0) lines.push(`${free} free day${free === 1 ? "" : "s"}.`);
    // A calendar run in parts says which days each line is about.
    if (fromDay > 0 || toDay < input.plan.days) {
      const part = toDay - fromDay === 1 ? `Day ${fromDay + 1}` : `Days ${fromDay + 1}–${toDay}`;
      for (let i = 0; i < lines.length; i++) lines[i] = `${part}: ${lines[i]}`;
    }
    // Each task's changes are applied as their own operation, so a change that has to wait for the
    // GM in one task (healing a dying character, say) does not hold back another (income earned).
    const groups = [...runs.values()]
      .filter((run) => run.steps.length > 0)
      .map((run) => ({ taskId: run.task.id, label: `${input.label(run.task.activityId)}: ${run.notes.join(" ")}`.trim(), steps: run.steps }));
    actors.push({
      actorUuid,
      tasks: Object.fromEntries([...runs.values()].map((run) => [run.task.id, { daysWorked: run.task.daysWorked, job: run.task.job, finished: run.task.finished }])),
      steps: groups.flatMap((g) => g.steps),
      groups,
      lines,
      days: toDay - fromDay,
    });
    if (decisions.length > 0) gmDecisions[actorUuid] = decisions;
  }
  return { actors, gmDecisions };
}

/** Short description of a task for the calendar, from its inputs and its targets' names. */
export function describeTask(task: PlanTask, label: string, targetNames: readonly string[]): string {
  const parts: string[] = [];
  const inputs = task.inputs;
  if (typeof inputs.taskLevel === "number") parts.push(`task level ${inputs.taskLevel}`);
  if (typeof inputs.spellRank === "number") parts.push(`rank ${inputs.spellRank}`);
  if (typeof inputs.kind === "string") parts.push(inputs.kind.replace(/-/g, " "));
  if (targetNames.length > 0) parts.push(targetNames.join(", ") + (typeof inputs.quantity === "number" && inputs.quantity > 1 ? ` ×${inputs.quantity}` : ""));
  return parts.length > 0 ? `${label}: ${parts.join(", ")}` : label;
}
