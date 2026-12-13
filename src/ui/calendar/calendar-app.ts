import { localize, logError, notify, userName } from "../../adapters/foundry.ts";
import { readActor } from "../../adapters/runtime.ts";
import { rollersFor } from "../../adapters/check-requests.ts";
import { dateSource, type DateSource, type DayDate } from "../../adapters/dates.ts";
import { mayShowClock, worldTime } from "../../adapters/time.ts";
import { calendaria } from "../../adapters/time-skip.ts";
import type { ActivityController, CalendarProposalView } from "../../app/controller.ts";
import { MODULE_ID, TEMPLATES } from "../../constants.ts";
import type { DowntimePlan, PlanCheck, PlanTask } from "../../domain/plans.ts";
import { DomainError, type Degree } from "../../domain/types.ts";
import { describeTask, taskDays } from "../../rules/plan-runner.ts";
import { DEGREE_LABELS } from "../../rules/planners.ts";
import {
  acceptCalendarProposalFlow,
  askTaskValues,
  calendarTaskFlow,
  createCalendarFlow,
  requestCalendarCheck,
  runCalendarFlow,
} from "../manager/flows.ts";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

/**
 * The downtime calendar: a month-style calendar of each character's days (weekday columns, the
 * world's real dates), and a party view with one row per character.
 *
 * GM: starts a calendar (which grants its days), fills each character's days, gathers the checks
 * the days need (players roll their own from the system's check request), then runs every day at
 * once after a preview. Player: fills their own character's days as a draft and sends it to the GM
 * as a proposal; the GM accepts or rejects it.
 *
 * Like the manager window, this class only renders snapshots and forwards clicks; the rules are in
 * the controller and the pure plan modules.
 */

/** A player's unsent plan for one of their characters. */
interface Draft {
  days: (string | null)[];
  tasks: Record<string, { activityId: string; values: Record<string, unknown> }>;
  /** The character's accepted days and tasks when the draft was started (see `rowSignature`). */
  base: string;
}

/**
 * A character's accepted row, as text. A draft started from one row is dropped when the row
 * changes (the GM accepted the plan, or changed the days): the player then sees what is accepted
 * now, not a stale draft that would send the accepted activities again as new ones.
 */
function rowSignature(row: { days: readonly (string | null)[]; tasks: Readonly<Record<string, unknown>> } | undefined): string {
  return JSON.stringify([row?.days ?? [], Object.keys(row?.tasks ?? {}).sort()]);
}

type CellOption = { value: string; label: string; selected?: boolean };

function nameOf(uuid: string): string {
  try {
    const doc = fromUuidSync(uuid, { strict: false }) as { name?: string } | null;
    return doc?.name ?? "";
  } catch {
    return "";
  }
}

export class CalendarApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static #instance: CalendarApp | null = null;

  static override DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-calendar`,
    classes: [MODULE_ID, "pf2eam-calendar"],
    tag: "div",
    window: { title: "PF2EAM.Calendar.title", icon: "fa-solid fa-calendar-days", resizable: true },
    position: { width: 1000, height: 640 },
    actions: {
      createPlan: CalendarApp.#onCreatePlan,
      cancelPlan: CalendarApp.#onCancelPlan,
      fillAll: CalendarApp.#onFillAll,
      removeTask: CalendarApp.#onRemoveTask,
      beginChecks: CalendarApp.#onBeginChecks,
      reopen: CalendarApp.#onReopen,
      requestCheck: CalendarApp.#onRequestCheck,
      requestAll: CalendarApp.#onRequestAll,
      rollCheck: CalendarApp.#onRollCheck,
      enterCheck: CalendarApp.#onEnterCheck,
      runPlan: CalendarApp.#onRunPlan,
      acceptProposal: CalendarApp.#onAcceptProposal,
      rejectProposal: CalendarApp.#onRejectProposal,
      sendProposal: CalendarApp.#onSendProposal,
      withdrawProposal: CalendarApp.#onWithdrawProposal,
      resetDraft: CalendarApp.#onResetDraft,
      viewTab: CalendarApp.#onViewTab,
    },
  };

  static override PARTS = {
    main: { template: TEMPLATES.calendar, scrollable: [".pf2eam-calendar-body"] },
  };

  readonly #controller: ActivityController;
  #rosterKey: string | null = null;
  #drafts = new Map<string, Draft>();
  #busy = false;
  /** The tab shown: a character's UUID, or "party" for everyone at once. */
  #view: string | null = null;

  constructor(controller: ActivityController) {
    super();
    this.#controller = controller;
  }

  static async open(controller: ActivityController, options: { rosterKey?: string; view?: string } = {}): Promise<CalendarApp> {
    const app = (CalendarApp.#instance ??= new CalendarApp(controller));
    if (options.rosterKey && options.rosterKey !== app.#rosterKey) {
      app.#rosterKey = options.rosterKey;
      app.#drafts.clear();
    }
    if (options.view) app.#view = options.view;
    await app.render({ force: true });
    app.bringToFront();
    return app;
  }

  static refresh(): void {
    const app = CalendarApp.#instance;
    if (app?.rendered && !app.#busy) void app.render();
  }

  protected override _onClose(options: object): void {
    super._onClose(options);
    if (CalendarApp.#instance === this) CalendarApp.#instance = null;
  }

  /* ---------------------------------------- Rendering ---------------------------------------- */

  #rosters() {
    const { rosters } = this.#controller.snapshot();
    // Players see the rosters their characters are in.
    return game.user.isGM ? rosters : rosters.filter((r) => r.members.some((m) => m.isOwner));
  }

  #activityLabel(activityId: string): string {
    return localize(this.#controller.registry.get(activityId)?.labelKey ?? activityId);
  }

  #taskLabel(task: Pick<PlanTask, "activityId" | "inputs" | "targetUuids">): string {
    return describeTask(task as PlanTask, this.#activityLabel(task.activityId), task.targetUuids.map(nameOf).filter(Boolean));
  }

  #taskProgress(task: PlanTask): string {
    if (task.finished) return localize("PF2EAM.Calendar.taskFinished");
    const job = task.job as { stage?: string; remainingCopper?: number };
    if (task.daysWorked === 0) return "";
    if (job.stage) return localize("PF2EAM.Calendar.taskCarried", { days: task.daysWorked });
    return localize("PF2EAM.Calendar.taskDays", { days: task.daysWorked });
  }

  #newOptions(): CellOption[] {
    return this.#controller.calendarActivities().map((id) => ({ value: `new:${id}`, label: localize("PF2EAM.Calendar.newTask", { activity: this.#activityLabel(id) }) }));
  }

  #draftFor(plan: DowntimePlan, actorUuid: string, proposal: CalendarProposalView | undefined): Draft {
    let draft = this.#drafts.get(actorUuid);
    const base = rowSignature(plan.rows[actorUuid]);
    if (!draft || draft.days.length !== plan.days || draft.base !== base) {
      draft =
        proposal?.ok && proposal.proposal.planId === plan.id
          ? { days: [...proposal.proposal.days], tasks: structuredClone(proposal.proposal.tasks), base }
          : { days: [...(plan.rows[actorUuid]?.days ?? [])], tasks: {}, base };
      this.#drafts.set(actorUuid, draft);
    }
    return draft;
  }

  /**
   * The date of each of the calendar's days. Days not yet run start today (the world's current
   * date) and follow one a day; days already run are counted back from today.
   */
  #dates(plan: DowntimePlan, source: DateSource): DayDate[] {
    const now = worldTime();
    return Array.from({ length: plan.days }, (_, day) => source.dateOf(now, day - plan.ranDays));
  }

  /**
   * The calendar to show dates from, or null when this user may not see the date: a player, when the
   * system hides its world clock from players and Calendaria (which shows players its own calendar)
   * is not active.
   */
  #source(): DateSource | null {
    return calendaria() !== null || mayShowClock() ? dateSource() : null;
  }

  #dateLabel(date: DayDate | undefined, source: DateSource | null, day: number): string {
    if (!date || !source) return localize("PF2EAM.Calendar.day", { day: day + 1 });
    return localize("PF2EAM.Calendar.dateLabel", { weekday: source.weekdays[date.weekday] ?? "", day: date.day, month: date.monthName, year: date.year }).trim();
  }

  #checkView(plan: DowntimePlan, check: PlanCheck, names: Map<string, string>, dayLabel: (day: number) => string) {
    const task = plan.rows[check.actorUuid]?.tasks[check.taskId];
    const actor = readActor(check.actorUuid);
    const statistics = Object.entries(actor?.skills ?? {})
      .sort(([, a], [, b]) => a.label.localeCompare(b.label))
      .map(([slug, s]) => ({ value: slug, label: s.label, selected: slug === check.statistic }));
    const rollers = rollersFor(check.actorUuid);
    const result = check.result;
    const resultLabel = result
      ? [
          result.total !== null ? localize("PF2EAM.Preview.checkLine", { total: result.total, dc: check.dc ?? "—", degree: DEGREE_LABELS[result.degree] }) : DEGREE_LABELS[result.degree],
          result.rolledBy,
          result.reroll ? localize(result.reroll === "hero-points" ? "PF2EAM.Reroll.noteHeroPoint" : result.reroll === "mythic-points" ? "PF2EAM.Reroll.noteMythicPoint" : "PF2EAM.Reroll.note") : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
    return {
      id: check.id,
      actorName: names.get(check.actorUuid) ?? "",
      taskLabel: task ? this.#taskLabel(task) : "",
      dayLabel: check.day === null ? "" : dayLabel(check.day),
      statistics,
      dc: check.dc ?? "",
      done: result !== null,
      resultLabel,
      canRequest: result === null && rollers.length > 0 && check.dc !== null,
      requestLabel: localize("PF2EAM.Request.option", { names: rollers.map((r) => r.name).join(", ") }),
      canRoll: result === null && check.dc !== null,
      degrees: ([3, 2, 1, 0] as Degree[]).map((d) => ({ value: d, label: DEGREE_LABELS[d] })),
    };
  }

  protected override async _prepareContext(_options: object): Promise<object> {
    const isGM = game.user.isGM;
    const rosters = this.#rosters();
    if (!rosters.some((r) => r.key === this.#rosterKey)) this.#rosterKey = rosters[0]?.key ?? null;
    const roster = rosters.find((r) => r.key === this.#rosterKey) ?? null;
    const plan = roster ? this.#controller.plan(roster.key) : null;
    const names = new Map((roster?.members ?? []).map((m) => [m.uuid, m.name]));
    const base = {
      isGM,
      rosters: rosters.map((r) => ({ key: r.key, name: r.name, selected: r.key === this.#rosterKey })),
      hasRoster: roster !== null,
      canWrite: this.#controller.canWrite,
    };
    if (!roster || !plan) return { ...base, plan: null, canCreate: isGM && roster !== null };

    const proposals = this.#controller.planProposals(roster.key);
    const planning = plan.status === "planning";
    const source = this.#source();
    const dates = source ? this.#dates(plan, source) : [];
    const dayLabel = (day: number) => this.#dateLabel(dates[day], source, day);
    const newOptions = this.#newOptions();
    const rows = roster.members
      .filter((m) => plan.rows[m.uuid])
      .map((member) => {
        const row = plan.rows[member.uuid]!;
        const proposal = proposals.find((p) => p.actorUuid === member.uuid);
        const playerEdits = !isGM && planning && member.isOwner;
        const draft = playerEdits ? this.#draftFor(plan, member.uuid, proposal) : null;
        const taskOptions: CellOption[] = Object.values(row.tasks)
          .filter((t) => !t.finished)
          .map((t) => ({ value: `task:${t.id}`, label: this.#taskLabel(t) }));
        const draftOptions: CellOption[] = Object.entries(draft?.tasks ?? {}).map(([key, t]) => ({ value: `draft:${key}`, label: this.#activityLabel(t.activityId) }));
        const valueOf = (entry: string | null): string => (entry === null ? "" : draft?.tasks[entry] ? `draft:${entry}` : `task:${entry}`);
        const days = draft ? draft.days : row.days;
        const editable = (isGM && planning && this.#controller.canWrite) || playerEdits;
        const options = [{ value: "", label: localize("PF2EAM.Calendar.free") }, ...taskOptions, ...draftOptions, ...(editable ? newOptions : [])];
        const label = (entry: string | null) => (entry === null ? "" : row.tasks[entry] ? this.#taskLabel(row.tasks[entry]!) : draft?.tasks[entry] ? this.#activityLabel(draft.tasks[entry]!.activityId) : "");
        return {
          actorUuid: member.uuid,
          name: member.name,
          img: member.img,
          editable,
          cells: days.map((entry, day) => ({
            day,
            dayLabel: dayLabel(day),
            label: label(entry),
            free: entry === null,
            done: day < plan.ranDays,
            options: options.map((o) => ({ ...o, selected: o.value === valueOf(entry) })),
          })),
          fillOptions: options,
          tasks: Object.values(row.tasks).map((t) => ({
            id: t.id,
            label: this.#taskLabel(t),
            days: taskDays(plan, member.uuid, t.id).length,
            progress: this.#taskProgress(t),
            canRemove: isGM && planning && (t.daysWorked === 0 || t.finished),
          })),
          isDraft: playerEdits,
          proposal:
            proposal && isGM
              ? {
                  from: proposal.attestedUserId ? userName(proposal.attestedUserId) : localize("PF2EAM.Calendar.aPlayer"),
                  ok: proposal.ok,
                  problem: proposal.ok ? "" : localize(`PF2EAM.Calendar.proposalProblem.${proposal.problem}`),
                  days: proposal.ok
                    ? proposal.proposal.days.map((d, i) => ({
                        day: dayLabel(i),
                        label: d === null ? "" : proposal.proposal.tasks[d] ? this.#activityLabel(proposal.proposal.tasks[d]!.activityId) : row.tasks[d] ? this.#taskLabel(row.tasks[d]!) : "?",
                      }))
                    : [],
                }
              : null,
          pendingMine: !isGM && proposal !== undefined,
          results: plan.results[member.uuid] ?? [],
        };
      });
    const checks = Object.values(plan.checks).map((c) => this.#checkView(plan, c, names, dayLabel));

    // Tabs: each character (players: their own first), then the whole party.
    const ordered = [...rows].sort((a, b) => Number(b.isDraft) - Number(a.isDraft));
    // A GM opening the calendar lands on a character whose plan is waiting for them.
    const waiting = isGM ? rows.filter((r) => r.proposal !== null) : [];
    if (this.#view === null && waiting.length > 0) this.#view = waiting[0]!.actorUuid;
    if (this.#view !== "party" && !rows.some((r) => r.actorUuid === this.#view)) this.#view = ordered[0]?.actorUuid ?? "party";
    const tabs = [
      ...ordered.map((r) => ({ key: r.actorUuid, label: r.name, img: r.img, active: this.#view === r.actorUuid, pending: isGM && r.proposal !== null })),
      { key: "party", label: localize("PF2EAM.Calendar.party"), img: null, active: this.#view === "party", pending: false },
    ];
    const selected = rows.find((r) => r.actorUuid === this.#view) ?? null;
    const weekdays = source?.weekdays ?? [];
    const columns = weekdays.length > 0 ? weekdays.length : 7;
    const lead = weekdays.length > 0 ? ((dates[0]?.weekday ?? 0) % columns) : 0;
    const month = selected
      ? {
          row: selected,
          columns,
          weekdays,
          range:
            dates.length > 0
              ? localize("PF2EAM.Calendar.range", { from: dayLabel(0), to: dayLabel(plan.days - 1) })
              : "",
          cells: [
            ...Array.from({ length: lead }, () => ({ blank: true })),
            ...selected.cells.map((cell, day) => {
              const date = dates[day];
              const newMonth = day === 0 || date?.day === 1;
              return {
                ...cell,
                blank: false,
                dayOfMonth: date?.day ?? day + 1,
                monthName: newMonth && date ? `${date.monthName}${day === 0 || date.month === 0 ? ` ${date.year}` : ""}` : "",
                newMonth,
                index: localize("PF2EAM.Calendar.day", { day: day + 1 }),
              };
            }),
          ],
        }
      : null;
    return {
      ...base,
      plan: {
        status: plan.status,
        statusLabel: localize(`PF2EAM.Calendar.status.${plan.status}`),
        days: plan.days,
        ranDays: plan.ranDays,
        columns: plan.days + 1,
        dayHeaders: Array.from({ length: plan.days }, (_, i) => {
          const date = dates[i];
          return { weekday: date ? (weekdays[date.weekday] ?? "") : "", date: date ? `${date.day} ${date.monthName}` : localize("PF2EAM.Calendar.day", { day: i + 1 }) };
        }),
        planning,
        gathering: plan.status === "checks",
        done: plan.status === "done",
        partlyRun: plan.ranDays > 0 && plan.status !== "done",
        progress: localize("PF2EAM.Calendar.progress", { ran: plan.ranDays, days: plan.days }),
      },
      tabs,
      waiting: waiting.length > 0 ? localize("PF2EAM.Calendar.plansWaiting", { names: waiting.map((r) => r.name).join(", ") }) : "",
      month,
      showParty: this.#view === "party",
      rows,
      checks,
      hasChecks: checks.length > 0,
      allChecksIn: checks.every((c) => c.done),
      canRequestAny: checks.some((c) => c.canRequest),
      canCreate: isGM && plan.status === "done",
    };
  }

  protected override async _onRender(context: object, options: object): Promise<void> {
    await super._onRender(context, options);
    const root = this.element;
    root.querySelector<HTMLSelectElement>("select[data-roster]")?.addEventListener("change", (event) => {
      this.#rosterKey = (event.currentTarget as HTMLSelectElement).value || null;
      this.#drafts.clear();
      void this.render();
    });
    for (const select of root.querySelectorAll<HTMLSelectElement>("select[data-day]")) {
      select.addEventListener("change", () => void this.#onCell(select, [Number(select.dataset.day)], select.value));
    }
    for (const input of root.querySelectorAll<HTMLElement>("[data-check-field]")) {
      input.addEventListener("change", () => void this.#onCheckField(input));
    }
  }

  /* ---------------------------------------- Helpers ---------------------------------------- */

  async #run(action: () => Promise<unknown>): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      await action();
    } catch (error) {
      if (error instanceof DomainError) {
        const key = `PF2EAM.Error.${error.code}`;
        const specific = ["invalid-inputs", "not-eligible", "plan-status", "plan-open", "checks-missing", "task-started", "not-on-calendar"].includes(error.code) && error.message && error.message !== error.code;
        if (specific) ui.notifications.warn(`${game.i18n.has(key) ? localize(key) : ""} ${error.message}`.trim());
        else notify("warn", game.i18n.has(key) ? key : "PF2EAM.Error.generic");
      } else {
        logError(error);
        notify("error", "PF2EAM.Error.unexpected");
      }
    } finally {
      this.#busy = false;
      if (this.rendered) void this.render();
    }
  }

  #key(): string {
    if (!this.#rosterKey) throw new DomainError("unknown-roster");
    return this.#rosterKey;
  }

  static #actorOf(target: HTMLElement): string {
    const uuid = target.closest<HTMLElement>("[data-actor-uuid]")?.dataset.actorUuid;
    if (!uuid) throw new DomainError("missing-actor");
    return uuid;
  }

  #members(): { uuid: string; name: string }[] {
    return (this.#rosters().find((r) => r.key === this.#rosterKey)?.members ?? []).map((m) => ({ uuid: m.uuid, name: m.name }));
  }

  /** A cell (or every cell, for Fill all) was set to a task, a free day or a new activity. */
  #onCell(element: HTMLElement, days: number[], value: string): Promise<void> {
    return this.#run(async () => {
      const actorUuid = CalendarApp.#actorOf(element);
      const rosterKey = this.#key();
      const actorName = this.#members().find((m) => m.uuid === actorUuid)?.name ?? "";
      if (game.user.isGM) {
        if (value.startsWith("new:")) {
          await calendarTaskFlow(this.#controller, { rosterKey, activityId: value.slice(4), actorUuid, actorName, members: this.#members(), days });
        } else {
          await this.#controller.setPlanDays(rosterKey, actorUuid, days, value.startsWith("task:") ? value.slice(5) : null);
        }
        return;
      }
      // Player: change the local draft only; it is sent with "Send to the GM".
      const plan = this.#controller.plan(rosterKey);
      if (!plan) return;
      const draft = this.#draftFor(plan, actorUuid, this.#controller.planProposals(rosterKey).find((p) => p.actorUuid === actorUuid));
      let entry: string | null = null;
      if (value.startsWith("new:")) {
        const activityId = value.slice(4);
        const values = await askTaskValues(this.#controller, { activityId, actorUuid, actorName, members: this.#members() });
        if (!values) return;
        const parsed = this.#controller.parseInputs(activityId, actorUuid, values);
        if (parsed.problems.length > 0) throw new DomainError("invalid-inputs", parsed.problems.join(" "));
        const used = new Set(Object.keys(draft.tasks));
        const key = Array.from({ length: 20 }, (_, i) => `n${i + 1}`).find((k) => !used.has(k));
        if (!key) throw new DomainError("too-many-tasks");
        draft.tasks[key] = { activityId, values: Object.fromEntries(Object.entries(values).filter(([, v]) => ["string", "number", "boolean"].includes(typeof v))) };
        entry = key;
      } else if (value.startsWith("draft:")) entry = value.slice(6);
      else if (value.startsWith("task:")) entry = value.slice(5);
      for (const day of days) draft.days[day] = entry;
      // Drop new tasks no longer on any day.
      for (const key of Object.keys(draft.tasks)) if (!draft.days.includes(key)) delete draft.tasks[key];
    });
  }

  async #onCheckField(element: HTMLElement): Promise<void> {
    const row = element.closest<HTMLElement>("[data-check-id]");
    const checkId = row?.dataset.checkId;
    if (!row || !checkId) return;
    const statistic = row.querySelector<HTMLSelectElement>("select[data-check-field=statistic]")?.value ?? "";
    const dcRaw = row.querySelector<HTMLInputElement>("input[data-check-field=dc]")?.value.trim() ?? "";
    const dc = dcRaw === "" ? null : Number(dcRaw);
    await this.#run(async () => {
      if (dc !== null && (!Number.isSafeInteger(dc) || dc < 0 || dc > 200)) throw new DomainError("invalid-dc");
      await this.#controller.editPlanCheck(this.#key(), checkId, statistic, dc);
    });
  }

  static #checkId(target: HTMLElement): string {
    const id = target.closest<HTMLElement>("[data-check-id]")?.dataset.checkId;
    if (!id) throw new DomainError("unknown-check");
    return id;
  }

  /* ---------------------------------------- Actions ---------------------------------------- */

  static #onCreatePlan(this: CalendarApp): Promise<void> {
    return this.#run(() => createCalendarFlow(this.#controller, this.#key()));
  }

  static async #onCancelPlan(this: CalendarApp): Promise<void> {
    const confirmed = await DialogV2.confirm({
      window: { title: localize("PF2EAM.Calendar.cancel") },
      content: `<p>${foundry.utils.escapeHTML(localize("PF2EAM.Calendar.cancelConfirm"))}</p>`,
      rejectClose: false,
    });
    if (confirmed !== true) return;
    await this.#run(() => this.#controller.cancelPlan(this.#key()));
  }

  static #onFillAll(this: CalendarApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    const row = target.closest<HTMLElement>("[data-actor-uuid]");
    const value = row?.querySelector<HTMLSelectElement>("select[data-fill]")?.value ?? "";
    const plan = this.#rosterKey ? this.#controller.plan(this.#rosterKey) : null;
    if (!plan) return Promise.resolve();
    return this.#onCell(target, Array.from({ length: plan.days }, (_, i) => i), value);
  }

  static #onRemoveTask(this: CalendarApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    const taskId = target.closest<HTMLElement>("[data-task-id]")?.dataset.taskId;
    if (!taskId) return Promise.resolve();
    return this.#run(() => this.#controller.removePlanTask(this.#key(), CalendarApp.#actorOf(target), taskId));
  }

  static #onBeginChecks(this: CalendarApp): Promise<void> {
    return this.#run(() => this.#controller.beginPlanChecks(this.#key()));
  }

  static async #onReopen(this: CalendarApp): Promise<void> {
    const confirmed = await DialogV2.confirm({
      window: { title: localize("PF2EAM.Calendar.reopen") },
      content: `<p>${foundry.utils.escapeHTML(localize("PF2EAM.Calendar.reopenConfirm"))}</p>`,
      rejectClose: false,
    });
    if (confirmed !== true) return;
    await this.#run(() => this.#controller.reopenPlan(this.#key()));
  }

  static #onRequestCheck(this: CalendarApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#run(async () => {
      const sent = await requestCalendarCheck(this.#controller, this.#key(), CalendarApp.#checkId(target));
      if (sent) notify("info", "PF2EAM.Calendar.requested");
    });
  }

  static #onRequestAll(this: CalendarApp): Promise<void> {
    return this.#run(async () => {
      const plan = this.#controller.plan(this.#key());
      let sent = 0;
      for (const check of Object.values(plan?.checks ?? {})) {
        if (await requestCalendarCheck(this.#controller, this.#key(), check.id)) sent += 1;
      }
      ui.notifications.info(localize("PF2EAM.Calendar.requestedAll", { count: sent }));
    });
  }

  static #onRollCheck(this: CalendarApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#run(async () => {
      const checkId = CalendarApp.#checkId(target);
      const plan = this.#controller.plan(this.#key());
      const check = plan?.checks[checkId];
      const task = check ? plan?.rows[check.actorUuid]?.tasks[check.taskId] : undefined;
      await this.#controller.rollPlanCheck(this.#key(), checkId, task ? this.#activityLabel(task.activityId) : localize("PF2EAM.Calendar.title"));
    });
  }

  static #onEnterCheck(this: CalendarApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#run(async () => {
      const checkId = CalendarApp.#checkId(target);
      const select = target.closest<HTMLElement>("[data-check-id]")?.querySelector<HTMLSelectElement>("select[data-degree]");
      const degree = Number(select?.value);
      await this.#controller.enterPlanCheck(this.#key(), checkId, degree as Degree);
    });
  }

  static #onRunPlan(this: CalendarApp): Promise<void> {
    return this.#run(async () => {
      const plan = this.#controller.plan(this.#key());
      const source = this.#source();
      const dates = plan && source ? this.#dates(plan, source) : [];
      await runCalendarFlow(this.#controller, this.#key(), new Map(this.#members().map((m) => [m.uuid, m.name])), (day) => this.#dateLabel(dates[day], source, day));
    });
  }

  static #onViewTab(this: CalendarApp, _event: PointerEvent, target: HTMLElement): void {
    this.#view = target.dataset.view ?? null;
    void this.render();
  }

  static #onAcceptProposal(this: CalendarApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#run(() => acceptCalendarProposalFlow(this.#controller, this.#key(), CalendarApp.#actorOf(target)));
  }

  static #onRejectProposal(this: CalendarApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#run(() => this.#controller.rejectPlanProposal(this.#key(), CalendarApp.#actorOf(target)));
  }

  static #onSendProposal(this: CalendarApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#run(async () => {
      const actorUuid = CalendarApp.#actorOf(target);
      const draft = this.#drafts.get(actorUuid);
      if (!draft) return;
      await this.#controller.proposePlan(this.#key(), actorUuid, draft.days, draft.tasks);
      notify("info", "PF2EAM.Calendar.sent");
    });
  }

  static #onWithdrawProposal(this: CalendarApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#run(async () => {
      const actorUuid = CalendarApp.#actorOf(target);
      await this.#controller.withdrawPlanProposal(actorUuid);
      this.#drafts.delete(actorUuid);
    });
  }

  static #onResetDraft(this: CalendarApp, _event: PointerEvent, target: HTMLElement): void {
    this.#drafts.delete(CalendarApp.#actorOf(target));
    void this.render();
  }
}
