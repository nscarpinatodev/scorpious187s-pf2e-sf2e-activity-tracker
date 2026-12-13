import { localize, logError, notify, userName } from "../../adapters/foundry.ts";
import { detectCapabilities, listRosterCandidates } from "../../adapters/pf2e.ts";
import { formatWorldClock, mayShowClock, worldTime } from "../../adapters/time.ts";
import type { ActivityController } from "../../app/controller.ts";
import { MODULE_ID, TEMPLATES } from "../../constants.ts";
import type { ActivityMode, AssignmentStatus } from "../../domain/types.ts";
import { ACTIVITY_MODES, DomainError } from "../../domain/types.ts";
import { eventsEvery, eventsTable, playerVisibility, setEventsTable } from "../../settings.ts";
import { listRollTables } from "../../adapters/events.ts";
import { isStandard } from "../../domain/living.ts";
import { createLaunchMacro } from "../launcher.ts";
import {
  acceptProposalFlow,
  assignFlow,
  clockFlow,
  depositFlow,
  addCrewFlow,
  crewCheckFlow,
  grantFlow,
  handoffFlow,
  projectWorkFlow,
  resolveFlow,
  startProjectFlow,
  templateImportFlow,
  workFlow,
} from "./flows.ts";
import { isHistoryCategory, type HistoryCategory } from "./project-view.ts";
import { buildManagerView, visibleHistory, type ManagerView, type ViewInput } from "./view-model.ts";
import type { PlannerAction } from "../../rules/planners.ts";
import type { ReconcileAction } from "../../domain/resolution.ts";
import { isOccupying } from "../../domain/transitions.ts";
import { CalendarApp } from "../calendar/calendar-app.ts";
import { TemplateEditorApp } from "../projects/template-editor.ts";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

const TAB_GROUP = "primary";
const MODE_PARTS: readonly string[] = ACTIVITY_MODES;

function isMode(value: unknown): value is ActivityMode {
  return typeof value === "string" && MODE_PARTS.includes(value);
}

/**
 * The manager window. An independent ApplicationV2: it does not replace or patch any system sheet
 * and works whether or not the party-sheet button could be added.
 *
 * This class only gathers snapshots, renders them and forwards clicks to the controller.
 * It contains no rules and never writes a document itself.
 */
export class ManagerApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static #instance: ManagerApp | null = null;

  static override DEFAULT_OPTIONS = {
    id: MODULE_ID,
    classes: [MODULE_ID],
    tag: "div",
    window: { title: "PF2EAM.Title", icon: "fa-solid fa-person-hiking", resizable: true },
    position: { width: 880, height: 680 },
    actions: {
      assignOrPropose: ManagerApp.#onAssignOrPropose,
      pause: ManagerApp.#onPause,
      resume: ManagerApp.#onResume,
      complete: ManagerApp.#onComplete,
      cancel: ManagerApp.#onCancel,
      acceptProposal: ManagerApp.#onAcceptProposal,
      rejectProposal: ManagerApp.#onRejectProposal,
      withdrawProposal: ManagerApp.#onWithdrawProposal,
      privateNote: ManagerApp.#onPrivateNote,
      newRoster: ManagerApp.#onNewRoster,
      editRoster: ManagerApp.#onEditRoster,
      deleteRoster: ManagerApp.#onDeleteRoster,
      exportHistory: ManagerApp.#onExportHistory,
      createMacro: ManagerApp.#onCreateMacro,
      recoverState: ManagerApp.#onRecoverState,
      refresh: ManagerApp.#onRefresh,
      resolve: ManagerApp.#onResolve,
      plannerAction: ManagerApp.#onPlannerAction,
      advanceClock: ManagerApp.#onAdvanceClock,
      grantDays: ManagerApp.#onGrantDays,
      workDays: ManagerApp.#onWorkDays,
      handoff: ManagerApp.#onHandoff,
      reconcile: ManagerApp.#onReconcile,
      continueOperation: ManagerApp.#onContinueOperation,
      startProject: ManagerApp.#onStartProject,
      projectWork: ManagerApp.#onProjectWork,
      cancelProject: ManagerApp.#onCancelProject,
      editTemplate: ManagerApp.#onEditTemplate,
      deleteTemplate: ManagerApp.#onDeleteTemplate,
      importTemplates: ManagerApp.#onImportTemplates,
      exportTemplates: ManagerApp.#onExportTemplates,
      addExampleTemplates: ManagerApp.#onAddExampleTemplates,
      openCalendar: ManagerApp.#onOpenCalendar,
      startPhase: ManagerApp.#onStartPhase,
      depositStockpile: ManagerApp.#onDepositStockpile,
      showRequest: ManagerApp.#onShowRequest,
      addCrew: ManagerApp.#onAddCrew,
      crewCheck: ManagerApp.#onCrewCheck,
      crewResume: ManagerApp.#onCrewResume,
      crewRemove: ManagerApp.#onCrewRemove,
    },
  };

  static override PARTS = {
    header: { template: TEMPLATES.header },
    tabs: { template: TEMPLATES.tabs },
    exploration: { template: TEMPLATES.modeTab, scrollable: [""] },
    downtime: { template: TEMPLATES.modeTab, scrollable: [""] },
    history: { template: TEMPLATES.history, scrollable: [""] },
    library: { template: TEMPLATES.library, scrollable: [""] },
  };

  static override TABS = {
    [TAB_GROUP]: {
      tabs: [
        { id: "exploration", icon: "fa-solid fa-compass", label: "PF2EAM.Tab.exploration" },
        { id: "downtime", icon: "fa-solid fa-hourglass-half", label: "PF2EAM.Tab.downtime" },
        { id: "history", icon: "fa-solid fa-clock-rotate-left", label: "PF2EAM.Tab.history" },
        { id: "library", icon: "fa-solid fa-book", label: "PF2EAM.Tab.library" },
      ],
      initial: "exploration",
    },
  };

  readonly #controller: ActivityController;
  #selectedRosterKey: string | null = null;
  #historyFilter: HistoryCategory | null = null;
  #view: ManagerView | null = null;
  #input: ViewInput | null = null;
  #busy = false;

  constructor(controller: ActivityController) {
    super();
    this.#controller = controller;
  }

  /** Opens the single manager window, optionally on a given roster or tab. */
  static async open(controller: ActivityController, options: { rosterKey?: string; tab?: string } = {}): Promise<ManagerApp> {
    const app = (ManagerApp.#instance ??= new ManagerApp(controller));
    if (options.rosterKey) app.#selectedRosterKey = options.rosterKey;
    await app.render({ force: true });
    if (options.tab && ManagerApp.TABS[TAB_GROUP]?.tabs.some((t) => t.id === options.tab)) {
      if (options.tab !== "library" || game.user.isGM) app.changeTab(options.tab, TAB_GROUP);
    }
    app.bringToFront();
    return app;
  }

  /** Re-renders the window if it is open. Called when state, actors or world time change. */
  static refresh(): void {
    const app = ManagerApp.#instance;
    if (app?.rendered) void app.render();
  }

  /* ---------------------------------------- Rendering ---------------------------------------- */

  /** The Library tab is for GMs only. */
  protected override _getTabsConfig(group: string): FoundryTabsConfiguration | null {
    const config = super._getTabsConfig(group);
    if (!config || game.user.isGM) return config;
    return { ...config, tabs: config.tabs.filter((tab) => tab.id !== "library") };
  }

  protected override _configureRenderParts(options: object): Record<string, foundry.applications.api.HandlebarsTemplatePart> {
    const parts = super._configureRenderParts(options);
    if (!game.user.isGM) delete parts.library;
    return parts;
  }

  protected override async _prepareContext(_options: object): Promise<object> {
    const { load, rosters, proposals } = this.#controller.snapshot();
    const plannerActions: Record<string, PlannerAction[]> = {};
    if (game.user.isGM) {
      for (const [rosterKey, roster] of Object.entries(load.state.rosterStates)) {
        for (const assignment of Object.values(roster.assignments)) {
          if (!isOccupying(assignment.status) || !this.#controller.planners.has(assignment.activityId)) continue;
          try {
            plannerActions[assignment.id] = await this.#controller.actions(rosterKey, assignment.id);
          } catch (error) {
            logError("Could not list an activity's steps.", error);
          }
        }
      }
    }
    const input: ViewInput = {
      plannerActions,
      state: load.state,
      storeStatus: load.status,
      storeProblem: load.problem,
      canWrite: this.#controller.canWrite,
      rosters,
      selectedRosterKey: this.#selectedRosterKey,
      historyFilter: this.#historyFilter,
      // The handoff applies pf2e compendium effects; sf2e has not been audited for it.
      handoffSupported: game.system.id === "pf2e",
      calendarAvailable: this.#controller.calendarActivities().length > 0,
      calendarPlans: game.user.isGM
        ? rosters.flatMap((roster) => this.#controller.planProposals(roster.key).map((p) => ({ rosterKey: roster.key, actorUuid: p.actorUuid, attestedUserId: p.attestedUserId })))
        : [],
      systemId: game.system.id,
      events: game.user.isGM ? { tables: listRollTables(), tableUuid: eventsTable(), every: eventsEvery() } : undefined,
      viewer: { userId: game.user.id, isGM: game.user.isGM },
      policy: playerVisibility(),
      registry: this.#controller.registry,
      proposals,
      worldTime: worldTime(),
      capabilities: game.user.isGM ? detectCapabilities() : [],
      privateNotes: this.#controller.privateNotes(),
      localize,
      userName,
      formatTimestamp: (iso) => {
        const date = new Date(iso);
        return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
      },
      showWorldClock: mayShowClock(),
      itemName: (uuid) => {
        try {
          return (fromUuidSync(uuid, { strict: false }) as { name?: string } | null)?.name ?? "";
        } catch {
          return "";
        }
      },
      formatWorldClock,
    };
    const view = buildManagerView(input);
    this.#input = input;
    this.#view = view;
    this.#selectedRosterKey = view.selectedRosterKey;
    return { view, tabs: this._prepareTabs(TAB_GROUP), clock: view.showClock ? formatWorldClock(input.worldTime) : null };
  }

  protected override async _preparePartContext(partId: string, context: object, options: object): Promise<object> {
    const base = (await super._preparePartContext(partId, context, options)) as {
      view: ManagerView;
      tabs: Record<string, FoundryApplicationTab>;
    };
    const tab = base.tabs[partId];
    if (isMode(partId)) return { ...base, tab, mode: base.view.modes[partId] };
    return { ...base, tab };
  }

  protected override async _onRender(context: object, options: object): Promise<void> {
    await super._onRender(context, options);
    const select = this.element.querySelector<HTMLSelectElement>("select[data-roster-select]");
    select?.addEventListener("change", () => {
      this.#selectedRosterKey = select.value || null;
      void this.render();
    });
    const filter = this.element.querySelector<HTMLSelectElement>("select[data-history-filter]");
    filter?.addEventListener("change", () => {
      this.#historyFilter = isHistoryCategory(filter.value) ? filter.value : null;
      void this.render();
    });
    // Standard of living per character (GM), and the downtime events table.
    for (const living of this.element.querySelectorAll<HTMLSelectElement>("select[data-living-select]")) {
      living.addEventListener("change", () => {
        const actorUuid = living.closest<HTMLElement>("[data-actor-uuid]")?.dataset.actorUuid;
        if (!actorUuid) return;
        const value = living.value;
        void this.#run(() => this.#controller.setLivingStandard(actorUuid, isStandard(value) ? value : null));
      });
    }
    const table = this.element.querySelector<HTMLSelectElement>("select[data-events-table]");
    table?.addEventListener("change", () => {
      void this.#run(() => setEventsTable(table.value || null));
    });
  }

  protected override _onClose(options: object): void {
    super._onClose(options);
    if (ManagerApp.#instance === this) ManagerApp.#instance = null;
  }

  /* ---------------------------------------- Helpers ---------------------------------------- */

  /**
   * Runs a controller call, reporting failures to the user instead of failing silently.
   * A click that arrives while another change is still being written is ignored, so a double
   * click acts once and does not produce a "this changed" warning about its own first click.
   */
  async #run(action: () => Promise<unknown>, successKey?: string): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      await action();
      if (successKey) notify("info", successKey);
    } catch (error) {
      if (error instanceof DomainError) {
        const key = `PF2EAM.Error.${error.code}`;
        // Rules problems carry their own specific text (which requirement failed); show it.
        const specific = ["invalid-inputs", "not-eligible", "invalid-import", "template-version", "not-due"].includes(error.code) && error.message && error.message !== error.code;
        if (specific) ui.notifications.warn(`${localize(key)} ${error.message}`);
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

  #rosterKey(): string {
    const key = this.#view?.selectedRosterKey;
    if (!key) throw new DomainError("unknown-roster");
    return key;
  }

  static #actorUuid(target: HTMLElement): string {
    const uuid = target.closest<HTMLElement>("[data-actor-uuid]")?.dataset.actorUuid;
    if (!uuid) throw new DomainError("missing-actor");
    return uuid;
  }

  static #mode(target: HTMLElement): ActivityMode {
    const mode = target.closest<HTMLElement>("[data-mode]")?.dataset.mode;
    if (!isMode(mode)) throw new DomainError("invalid-operation");
    return mode;
  }

  static #assignment(target: HTMLElement): { id: string; revision: number } {
    const element = target.closest<HTMLElement>("[data-assignment-id]");
    const id = element?.dataset.assignmentId;
    const revision = Number(element?.dataset.revision);
    if (!id || !Number.isSafeInteger(revision)) throw new DomainError("unknown-assignment");
    return { id, revision };
  }

  #transition(target: HTMLElement, to: AssignmentStatus): Promise<void> {
    return this.#run(async () => {
      const { id, revision } = ManagerApp.#assignment(target);
      await this.#controller.transition(this.#rosterKey(), id, to, revision);
    });
  }

  /* ---------------------------------------- Actions ---------------------------------------- */

  static #onAssignOrPropose(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#run(
      async () => {
        const row = target.closest<HTMLElement>("[data-actor-uuid]");
        const activityId = row?.querySelector<HTMLSelectElement>("select[data-activity-select]")?.value;
        if (!activityId) throw new DomainError("unknown-activity");
        const actorUuid = ManagerApp.#actorUuid(target);
        if (game.user.isGM) {
          const rosterKey = this.#rosterKey();
          const roster = this.#input?.rosters.find((r) => r.key === rosterKey);
          await assignFlow(this.#controller, {
            rosterKey,
            actorUuid,
            actorName: roster?.members.find((m) => m.uuid === actorUuid)?.name ?? "",
            activityId,
            bases: { travel: target.dataset.baseTravel, task: target.dataset.baseTask, downtime: target.dataset.baseDowntime },
            members: (roster?.members ?? []).map((m) => ({ uuid: m.uuid, name: m.name })),
          });
        } else {
          await this.#controller.propose(this.#rosterKey(), actorUuid, activityId);
        }
      },
      game.user.isGM ? undefined : "PF2EAM.Notify.proposed",
    );
  }

  static #onPause(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#transition(target, "paused");
  }

  static #onResume(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#transition(target, "active");
  }

  static #onComplete(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#transition(target, "resolved");
  }

  static #onCancel(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#transition(target, "cancelled");
  }

  static #onAcceptProposal(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#run(() =>
      acceptProposalFlow(
        this.#controller,
        this.#rosterKey(),
        ManagerApp.#actorUuid(target),
        ManagerApp.#mode(target),
        target.dataset.replaces === "true",
      ),
    );
  }

  static #onRejectProposal(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#run(() =>
      this.#controller.rejectProposal(this.#rosterKey(), ManagerApp.#actorUuid(target), ManagerApp.#mode(target)),
    );
  }

  static #onWithdrawProposal(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#run(() => this.#controller.withdraw(ManagerApp.#actorUuid(target), ManagerApp.#mode(target)));
  }

  static async #onPrivateNote(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    if (!game.user.isGM) return;
    let id: string;
    try {
      id = ManagerApp.#assignment(target).id;
    } catch {
      return;
    }
    const content = await foundry.applications.handlebars.renderTemplate(TEMPLATES.noteDialog, {
      note: this.#controller.privateNotes()[id] ?? "",
    });
    const result = await DialogV2.prompt({
      window: { title: localize("PF2EAM.PrivateNote.title") },
      content,
      rejectClose: false,
      ok: {
        label: localize("PF2EAM.Action.save"),
        callback: (_e, button) => button.form?.querySelector<HTMLTextAreaElement>("textarea[name=note]")?.value ?? "",
      },
    });
    if (typeof result !== "string") return;
    await this.#run(() => this.#controller.setPrivateNote(id, result));
  }

  async #rosterDialog(
    titleKey: string,
    name: string,
    selected: ReadonlySet<string>,
  ): Promise<{ name: string; actorUuids: string[] } | null> {
    const candidates = listRosterCandidates().map((c) => ({ ...c, checked: selected.has(c.uuid) }));
    const content = await foundry.applications.handlebars.renderTemplate(TEMPLATES.rosterDialog, { name, candidates });
    const result = await DialogV2.prompt({
      window: { title: localize(titleKey) },
      content,
      rejectClose: false,
      position: { width: 420 },
      ok: {
        label: localize("PF2EAM.Action.save"),
        callback: (_e, button) => ({
          name: button.form?.querySelector<HTMLInputElement>("input[name=name]")?.value ?? "",
          actorUuids: [...(button.form?.querySelectorAll<HTMLInputElement>("input[name=actor]:checked") ?? [])].map(
            (input) => input.value,
          ),
        }),
      },
    });
    if (typeof result !== "object" || result === null) return null;
    return result as { name: string; actorUuids: string[] };
  }

  static async #onNewRoster(this: ManagerApp): Promise<void> {
    const result = await this.#rosterDialog("PF2EAM.Roster.new", "", new Set());
    if (!result) return;
    await this.#run(async () => {
      const key = await this.#controller.createRoster(result.name, result.actorUuids);
      if (key) this.#selectedRosterKey = key;
    });
  }

  #selectedCustomRoster(): { id: string; name: string; actorUuids: string[] } | null {
    const key = this.#view?.selectedRosterKey;
    if (!key?.startsWith("roster:")) return null;
    return this.#input?.state.rosters[key.slice("roster:".length)] ?? null;
  }

  static async #onEditRoster(this: ManagerApp): Promise<void> {
    const roster = this.#selectedCustomRoster();
    if (!roster) return;
    const result = await this.#rosterDialog("PF2EAM.Roster.edit", roster.name, new Set(roster.actorUuids));
    if (!result) return;
    await this.#run(() => this.#controller.updateRoster(roster.id, result.name, result.actorUuids));
  }

  static async #onDeleteRoster(this: ManagerApp): Promise<void> {
    const roster = this.#selectedCustomRoster();
    if (!roster) return;
    const confirmed = await DialogV2.confirm({
      window: { title: localize("PF2EAM.Roster.delete") },
      content: `<p>${foundry.utils.escapeHTML(localize("PF2EAM.Roster.deleteConfirm", { name: roster.name }))}</p>`,
      rejectClose: false,
    });
    if (confirmed !== true) return;
    await this.#run(() => this.#controller.deleteRoster(roster.id));
  }

  static #onExportHistory(this: ManagerApp): void {
    if (!this.#input) return;
    // Exports exactly what this user can already see: the full log for a GM, the player-safe one otherwise.
    const entries = visibleHistory(this.#input);
    const payload = {
      module: MODULE_ID,
      exportedAt: new Date().toISOString(),
      audience: game.user.isGM ? "gm" : "player",
      entries,
    };
    const suffix = game.user.isGM ? "gm" : "player";
    foundry.utils.saveDataToFile(JSON.stringify(payload, null, 2), "application/json", `${MODULE_ID}-history-${suffix}.json`);
  }

  static async #onCreateMacro(this: ManagerApp): Promise<void> {
    await this.#run(() => createLaunchMacro(), "PF2EAM.Notify.macroCreated");
  }

  static async #onRecoverState(this: ManagerApp): Promise<void> {
    if (!game.user.isGM) return;
    const confirmed = await DialogV2.confirm({
      window: { title: localize("PF2EAM.Recovery.title") },
      content: `<p>${foundry.utils.escapeHTML(localize("PF2EAM.Recovery.confirm"))}</p>`,
      rejectClose: false,
    });
    if (confirmed !== true) return;
    await this.#run(() => this.#controller.backUpAndReset(), "PF2EAM.Notify.recovered");
  }

  static #onRefresh(this: ManagerApp): void {
    void this.render();
  }

  #actorName(uuid: string): string {
    for (const roster of this.#input?.rosters ?? []) {
      const member = roster.members.find((m) => m.uuid === uuid);
      if (member) return member.name;
    }
    return "";
  }

  #assignmentActor(assignmentId: string): string {
    const rosterKey = this.#view?.selectedRosterKey;
    const assignment = rosterKey ? this.#input?.state.rosterStates[rosterKey]?.assignments[assignmentId] : undefined;
    return assignment ? this.#actorName(assignment.actorUuid) : "";
  }

  static #onResolve(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#run(async () => {
      const { id } = ManagerApp.#assignment(target);
      await resolveFlow(this.#controller, { rosterKey: this.#rosterKey(), assignmentId: id, actorName: this.#assignmentActor(id) });
    });
  }

  static #onPlannerAction(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#run(async () => {
      const { id } = ManagerApp.#assignment(target);
      const actionId = target.dataset.actionId;
      if (!actionId) throw new DomainError("unknown-action");
      await resolveFlow(this.#controller, {
        rosterKey: this.#rosterKey(),
        assignmentId: id,
        actorName: this.#assignmentActor(id),
        actionId,
        actionLabel: target.textContent?.trim() ?? "",
        needsCheck: target.dataset.needsCheck === "true",
      });
    });
  }

  static #onAdvanceClock(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    return this.#run(async () => {
      const names = new Map<string, string>();
      for (const roster of this.#input?.rosters ?? []) for (const m of roster.members) names.set(m.uuid, m.name);
      await clockFlow(this.#controller, target.dataset.seconds ?? "", names);
    });
  }

  #selectedMembers(): { uuid: string; name: string }[] {
    const rosterKey = this.#view?.selectedRosterKey;
    return (this.#input?.rosters.find((r) => r.key === rosterKey)?.members ?? []).map((m) => ({ uuid: m.uuid, name: m.name }));
  }

  static #onGrantDays(this: ManagerApp): Promise<void> {
    return this.#run(() => grantFlow(this.#controller, this.#rosterKey(), this.#selectedMembers()));
  }

  static #onWorkDays(this: ManagerApp): Promise<void> {
    return this.#run(() => workFlow(this.#controller, this.#rosterKey(), this.#selectedMembers().map((m) => ({ ...m, detail: "" }))));
  }

  static #onHandoff(this: ManagerApp): Promise<void> {
    return this.#run(() => handoffFlow(this.#controller, this.#rosterKey()));
  }

  static async #onReconcile(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    const operationId = target.closest<HTMLElement>("[data-operation-id]")?.dataset.operationId;
    const stepId = target.closest<HTMLElement>("[data-step-id]")?.dataset.stepId;
    const action = target.dataset.reconcile as ReconcileAction | undefined;
    if (!operationId || !stepId || !action) return;
    if (action !== "retry") {
      // Marking a step done or skipped is the GM vouching for the document's state: ask first.
      const key = action === "mark-done" ? "PF2EAM.Operation.confirmDone" : "PF2EAM.Operation.confirmSkip";
      const confirmed = await DialogV2.confirm({
        window: { title: localize("PF2EAM.Operation.attention") },
        content: `<p>${foundry.utils.escapeHTML(localize(key))}</p>`,
        rejectClose: false,
      });
      if (confirmed !== true) return;
    }
    await this.#run(() => this.#controller.reconcile(operationId, stepId, action));
  }

  static #onStartProject(this: ManagerApp): Promise<void> {
    return this.#run(() => startProjectFlow(this.#controller, this.#rosterKey()));
  }

  static #onProjectWork(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    const projectId = target.closest<HTMLElement>("[data-project-id]")?.dataset.projectId;
    const phaseId = target.closest<HTMLElement>("[data-phase-id]")?.dataset.phaseId;
    if (!projectId || !phaseId) return Promise.resolve();
    return this.#run(() => {
      const rows = this.#view?.modes.downtime.members ?? [];
      return projectWorkFlow(this.#controller, {
        rosterKey: this.#rosterKey(),
        projectId,
        phaseId,
        members: rows.map((m) => ({ uuid: m.actorUuid, name: m.name, base: m.bases.downtime, busyWith: m.lanes.find((l) => l.lane === "downtime")?.activityLabel ?? "" })),
      });
    });
  }

  static async #onCancelProject(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    const projectId = target.closest<HTMLElement>("[data-project-id]")?.dataset.projectId;
    if (!projectId) return;
    const confirmed = await DialogV2.confirm({
      window: { title: localize("PF2EAM.Project.cancel") },
      content: `<p>${foundry.utils.escapeHTML(localize("PF2EAM.Project.confirmCancel"))}</p>`,
      rejectClose: false,
    });
    if (confirmed !== true) return;
    await this.#run(() => this.#controller.cancelProject(projectId));
  }

  static #onEditTemplate(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    const templateId = target.closest<HTMLElement>("[data-template-id]")?.dataset.templateId ?? null;
    return this.#run(() => TemplateEditorApp.open(this.#controller, templateId));
  }

  static async #onDeleteTemplate(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    const templateId = target.closest<HTMLElement>("[data-template-id]")?.dataset.templateId;
    if (!templateId) return;
    const confirmed = await DialogV2.confirm({
      window: { title: localize("PF2EAM.Template.delete") },
      content: `<p>${foundry.utils.escapeHTML(localize("PF2EAM.Template.confirmDelete"))}</p>`,
      rejectClose: false,
    });
    if (confirmed !== true) return;
    await this.#run(() => this.#controller.deleteTemplate(templateId));
  }

  static #onImportTemplates(this: ManagerApp): Promise<void> {
    return this.#run(async () => {
      const count = await templateImportFlow(this.#controller);
      if (count > 0) ui.notifications.info(localize("PF2EAM.Template.imported", { count }));
    });
  }

  static #onExportTemplates(this: ManagerApp): void {
    if (!game.user.isGM) return;
    const json = this.#controller.exportTemplates();
    foundry.utils.saveDataToFile(json, "application/json", `${MODULE_ID}-project-templates.json`);
  }

  static #onAddExampleTemplates(this: ManagerApp): Promise<void> {
    return this.#run(async () => {
      const count = await this.#controller.addExampleTemplates();
      ui.notifications.info(localize("PF2EAM.Template.examplesAdded", { count }));
    });
  }

  static #onStartPhase(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    const projectId = target.closest<HTMLElement>("[data-project-id]")?.dataset.projectId;
    const phaseId = target.closest<HTMLElement>("[data-phase-id]")?.dataset.phaseId;
    if (!projectId || !phaseId) return Promise.resolve();
    return this.#run(() => this.#controller.startProjectPhase(projectId, phaseId));
  }

  static #onDepositStockpile(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    const projectId = target.closest<HTMLElement>("[data-project-id]")?.dataset.projectId;
    if (!projectId) return Promise.resolve();
    return this.#run(() => depositFlow(this.#controller, projectId, this.#selectedMembers()));
  }

  static #onAddCrew(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    const projectId = target.closest<HTMLElement>("[data-project-id]")?.dataset.projectId;
    if (!projectId) return Promise.resolve();
    const members = this.#selectedMembers();
    const inParty = new Set(members.map((m) => m.uuid));
    // NPCs first, then other characters outside the party.
    const candidates = listRosterCandidates()
      .filter((c) => !inParty.has(c.uuid))
      .sort((a, b) => Number(b.type === "npc") - Number(a.type === "npc") || a.name.localeCompare(b.name));
    return this.#run(() => addCrewFlow(this.#controller, projectId, candidates, members));
  }

  static #crewId(target: HTMLElement): string | null {
    return target.closest<HTMLElement>("[data-crew-id]")?.dataset.crewId ?? null;
  }

  static #onCrewCheck(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    const crewId = ManagerApp.#crewId(target);
    if (!crewId) return Promise.resolve();
    return this.#run(() => crewCheckFlow(this.#controller, crewId));
  }

  static #onCrewResume(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    const crewId = ManagerApp.#crewId(target);
    if (!crewId) return Promise.resolve();
    return this.#run(async () => {
      const still = await this.#controller.resumeCrew(crewId);
      if (still) ui.notifications.warn(localize("PF2EAM.Crew.stillHalted", { reason: still }));
    });
  }

  static #onCrewRemove(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    const crewId = ManagerApp.#crewId(target);
    if (!crewId) return Promise.resolve();
    return this.#run(async () => {
      const ok = await foundry.applications.api.DialogV2.confirm({ window: { title: localize("PF2EAM.Crew.remove") }, content: `<p>${foundry.utils.escapeHTML(localize("PF2EAM.Crew.removeConfirm"))}</p>` });
      if (ok) await this.#controller.removeCrew(crewId);
    });
  }

  /** Goes to where a waiting request can be answered: its party and tab, or the downtime calendar. */
  static async #onShowRequest(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    const { rosterKey, target: to, actorUuid } = target.dataset;
    if (!rosterKey || !to) return;
    if (to === "calendar") {
      await CalendarApp.open(this.#controller, { rosterKey, view: actorUuid });
      return;
    }
    if (!isMode(to)) return;
    this.#selectedRosterKey = rosterKey;
    await this.render();
    this.changeTab(to, TAB_GROUP);
    const row = actorUuid ? [...this.element.querySelectorAll<HTMLElement>(`section[data-tab="${to}"] [data-actor-uuid]`)].find((el) => el.dataset.actorUuid === actorUuid) : undefined;
    // Focus the first answer button without letting focus pick the scroll position, then centre the request.
    row?.querySelector<HTMLElement>(".pf2eam-proposal button")?.focus({ preventScroll: true });
    (row?.querySelector<HTMLElement>(".pf2eam-proposal") ?? row)?.scrollIntoView({ block: "center" });
  }

  static #onOpenCalendar(this: ManagerApp): void {
    void CalendarApp.open(this.#controller, { rosterKey: this.#view?.selectedRosterKey ?? undefined });
  }

  static #onContinueOperation(this: ManagerApp, _event: PointerEvent, target: HTMLElement): Promise<void> {
    const operationId = target.closest<HTMLElement>("[data-operation-id]")?.dataset.operationId;
    if (!operationId) return Promise.resolve();
    return this.#run(() => this.#controller.continueOperation(operationId));
  }
}
