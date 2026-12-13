import { PROPOSAL_SCHEMA_VERSION, SECONDS_PER_DAY } from "../constants.ts";
import { assertAdvance, previewAdvance, syncClock, type ClockEvent } from "../domain/clock.ts";
import { assertDays, grantDowntime, spendDowntime, type WorkedDays } from "../domain/downtime.ts";
import type { LoadResult } from "../domain/migrations.ts";
import {
  acceptProposal,
  assignActivity,
  createRoster,
  currentAssignment,
  deleteRoster,
  evaluateProposal,
  laneOf,
  rejectProposal,
  transitionAssignment,
  updateRoster,
  type AssignmentBase,
  type OperationResult,
  type Placement,
} from "../domain/operations.ts";
import type { ActivityRegistry } from "../domain/registry.ts";
import { planHandoff, type HandoffPlan } from "../rules/encounter.ts";
import {
  activeCooldown,
  completeOperation,
  openOperation,
  recordStep,
  reconcileStep,
  resolveAssignment,
  type ReconcileAction,
} from "../domain/resolution.ts";
import type { SecretRecord } from "../domain/secrets.ts";
import type {
  ActivityMode,
  Assignment,
  AssignmentStatus,
  Degree,
  Operation,
  OperationContext,
  OperationStep,
  ProposalPayload,
  WorldState,
} from "../domain/types.ts";
import { DomainError } from "../domain/types.ts";
import {
  cancelProjectInState,
  deleteTemplate,
  openDepositInState,
  saveTemplates,
  settleDepositsInState,
  startPhaseInState,
  startProject,
  type ProjectRecord,
  type StartProjectCommand,
} from "../domain/project-state.ts";
import { exportTemplates, importTemplates } from "../domain/project-io.ts";
import { exampleTemplatesFor } from "../rules/project-templates.ts";
import { chargeDays, livingCost, SUBSIST_ACTIVITIES } from "../rules/cost-of-living.ts";
import { recordDaysLived, setStandard, type DaysLived, type Standard } from "../domain/living.ts";
import { addCrew, advanceCrews, crewCheck, crewOnPhase, removeCrew, resumeCrew, haltText, type CrewChange, type HaltReason } from "../domain/crews.ts";
import { phaseDc } from "../rules/project-planner.ts";
import { formatMoney, smallestUnit } from "../domain/money.ts";
import { CUSTOM_PROJECT_ID } from "../rules/project-planner.ts";
import { DEGREE_LABELS, NO_COMPANIONS, type Companions } from "../rules/planners.ts";
import { isDegree } from "../domain/validation.ts";
import { isOccupying } from "../domain/transitions.ts";
import { keepRoll, matchCheckResult, matchReroll, REQUEST_OPTION_PREFIX, REROLL_OPTION, requestOption, type CheckMessageReading, type RerollKeep } from "../rules/check-request.ts";
import {
  addPlanChecks,
  addPlanTask,
  beginPlanChecks,
  cancelPlan,
  completePlanRun,
  createPlan,
  editPlanCheck,
  recordPlanCheck,
  removePlanTask,
  reopenPlan,
  replacePlanRow,
  setPlanDays,
  type CheckSpec,
  type DowntimePlan,
  type PlanCheck,
  type PlanCheckResult,
  type PlanRunActor,
} from "../domain/plans.ts";
import { CALENDAR_PROPOSAL_SCHEMA, parseCalendarProposal, type CalendarProposal, type CalendarProposalParse } from "../domain/plan-proposals.ts";
import { CALENDAR_BEHAVIORS, checksNeeded, firstDayNeedingCheck, runPlan, type CheckNeed, type RunnerInput } from "../rules/plan-runner.ts";
import { soundsBySkill, workKindOf, type WorkKind } from "../rules/work-sounds.ts";
import type { RosterSnapshot } from "../domain/visibility.ts";
import {
  PlannerRegistry,
  type ActorReading,
  type CheckResult,
  type CheckSuggestion,
  type DiceRequest,
  type ItemReading,
  type ParsedInputs,
  type PlanInput,
  type PlannedOutcome,
  type PlannerAction,
} from "../rules/planners.ts";
import type { SlotProposal } from "../ui/manager/view-model.ts";
import type { PrivateNotesStore, WorldStateStore } from "../adapters/storage.ts";

/**
 * Orchestrates every user-initiated change. Depends only on injected ports, so the complete
 * request → validate → write → clean-up flow is unit-tested with fakes.
 *
 * Rules enforced here, in addition to what the platform enforces:
 *  - Privileged changes run only on a client whose user may write world state.
 *  - Roster membership and actor ownership are re-read at execution time, never taken from a request.
 *  - Checks are rolled with the system's roller: on the GM's own client, or by a player from the
 *    system's own check request, whose chat card is then checked (actor, roller, statistic, DC).
 *  - Before any document changes, the operation and all its steps are written to state. Steps are
 *    then performed one at a time and each result recorded, so an interruption can be reconciled.
 *  - State is written before the proposal that triggered it is cleared, so an interrupted
 *    operation can only leave a stale proposal behind (which is recognised and tidied up), never
 *    apply twice.
 */

export interface CheckRequest {
  actorUuid: string;
  statistic: string;
  dc: number | null;
  secret: boolean;
  /** Public label for the chat card (only posted for public checks, or when the GM opted in). */
  label: string;
  /** Extra roll options for the system's predicate engine (e.g. "action:treat-wounds"). */
  rollOptions: string[];
}

export interface StepOutcome {
  status: "done" | "failed" | "uncertain";
  error?: string;
}

export interface ControllerPorts {
  store: WorldStateStore;
  notes: PrivateNotesStore;
  registry: ActivityRegistry;
  planners?: PlannerRegistry;
  /** Current user. */
  user: () => { id: string; isGM: boolean; isActiveGM: boolean };
  worldTime: () => number;
  newId: () => string;
  /** Rosters as resolvable by this client right now. */
  rosters: (load: LoadResult) => RosterSnapshot[];
  /** Raw pending proposals on the given actors. */
  proposals: (actorUuids: readonly string[]) => SlotProposal[];
  writeProposal: (actorUuid: string, payload: ProposalPayload) => Promise<void>;
  clearProposal: (actorUuid: string, mode: ActivityMode) => Promise<void>;
  /** True when the user currently owns the actor, per live document permissions. */
  userOwnsActor: (userId: string, actorUuid: string) => boolean;
  autoAccept: () => boolean;
  /** Other modules that handle part of an activity (src/adapters/companions.ts). */
  companions?: () => Companions;
  /** Snapshots of live documents for planners. */
  readings?: {
    actor(uuid: string): ActorReading | null;
    item(uuid: string): ItemReading | null;
    /** Also resolves compendium items (e.g. the item to craft). */
    itemAsync?(uuid: string): Promise<ItemReading | null>;
  };
  /** The system's check roller, on this (GM) client. */
  checks?: { roll(request: CheckRequest): Promise<CheckResult> };
  /** A character's Hero Points and similar, read and spent with the system's own helpers. */
  resources?: { value(actorUuid: string, resource: string): number | null; spend(actorUuid: string, resource: string): Promise<void> };
  /** The system's dice roller for healing and damage. Returns the total. */
  dice?: { roll(request: DiceRequest, options: { secret: boolean; actorUuid: string | null }): Promise<number> };
  /**
   * The world clock. `nextDawn` is the seconds to dawn of the next day when the world's calendar
   * knows its sunrise (Calendaria), else null; downtime days then end at dawn.
   */
  clock?: { advance(seconds: number): Promise<void>; nextDawn?(): number | null };
  /** Plays a day's work sounds for everyone (src/adapters/work-sounds.ts). */
  sounds?: { cue(kinds: readonly (WorkKind | null)[], seconds: number): Promise<void> };
  /** When a downtime calendar's checks are made: all before running, or as their days come. */
  checkTiming?: () => "upfront" | "as-needed";
  /** Performs one operation step on documents, idempotently. */
  executor?: { execute(operation: Operation, step: OperationStep, worldTime: number): Promise<StepOutcome> };
  /** GM-only store for secret check details. */
  secrets?: { save(record: SecretRecord): Promise<void> };
  /** Posts a result to chat for a character's owners and the GMs. */
  cards?: { post(card: ResultCard): Promise<void> };
  /** Localized activity name ("calendar" names the downtime calendar). */
  activityLabel?: (activityId: string) => string;
  logError?: (message: string, error: unknown) => void;
  /** The world's game system ("pf2e" or "sf2e"). Defaults to "pf2e". */
  systemId?: () => string;
  /**
   * Downtime events: the GM's roll table and how many downtime days per event (0 for none), and a
   * draw from it whispered to the GMs (src/adapters/events.ts).
   */
  events?: { settings(): { tableUuid: string | null; every: number }; draw(actorUuid: string, tableUuid: string, label: string): Promise<boolean> };
  /** Players' proposed calendar days, written onto actors they own. */
  calendarProposals?: {
    read(actorUuids: readonly string[]): { actorUuid: string; raw: unknown; attestedUserId: string | null }[];
    write(actorUuid: string, payload: CalendarProposal): Promise<void>;
    clear(actorUuid: string): Promise<void>;
  };
}

export interface ResultCard {
  actorUuid: string;
  /** The activity the card reports, or null for a downtime calendar run. */
  activityId: string | null;
  title: string;
  lines: string[];
}

export interface PlanRunPreview {
  rosterKey: string;
  planId: string;
  /** Days this run covers: from `fromDay` (the days already run) up to, not including, `toDay`. */
  days: number;
  fromDay: number;
  toDay: number;
  /** True when this run reaches the calendar's last day. */
  finishes: boolean;
  /** World time the run was worked out at. Applying at a different time is refused. */
  worldTime: number;
  actors: PlanRunActor[];
  gmDecisions: Record<string, string[]>;
}

export type CalendarProposalView = { actorUuid: string; attestedUserId: string | null } & CalendarProposalParse;

export interface Snapshot {
  load: LoadResult;
  rosters: RosterSnapshot[];
  proposals: SlotProposal[];
}

export interface AssignOptions {
  placement?: Placement;
  overrideReason?: string | null;
  durationSeconds?: number | null;
  inputs?: Record<string, unknown>;
  targetUuids?: readonly string[];
}

export type DecisionMethod = "no-check" | "manual" | "rolled";

export interface Decision {
  method: DecisionMethod;
  /** A planner action (e.g. "pay-remainder") rather than resolving the activity. */
  actionId?: string;
  /** For "manual": the statistic the check used, when the rules need it (e.g. Earn Income's rank). */
  statistic?: string;
  /** For "manual": the DC the GM used. */
  dc?: number | null;
  /** For "manual": the degree the GM decided. */
  degree?: Degree | null;
  /** For "rolled": the result of rollCheck. */
  check?: CheckResult | null;
  /** True when this outcome must stay hidden from players. */
  secret: boolean;
  /** Parts another module already handled during the roll (see Companions). */
  handledElsewhere?: string[];
  /** The player who rolled the check, when it was requested from them. */
  rolledBy?: string;
}

export interface Preview {
  rosterKey: string;
  assignmentId: string;
  expectedRevision: number;
  decision: Decision;
  plan: PlannedOutcome;
  /** Dice rolled for the plan, by key. */
  dice: Record<string, number>;
  /** Problems found re-checking eligibility right before resolution. */
  problems: string[];
  /** The check the plan was built from: rolled, or entered by the GM. */
  check: CheckResult | null;
  /** World time the plan was worked out at. Applying at a different time is refused. */
  worldTime: number;
  /** The formula behind each rolled die total, so a rebuilt preview can keep dice that did not change. */
  diceFormulas: Record<string, string>;
}

export class ActivityController {
  readonly #ports: ControllerPorts;
  readonly #planners: PlannerRegistry;
  #autoProcessing = false;
  #executing = new Set<string>();

  constructor(ports: ControllerPorts) {
    this.#ports = ports;
    this.#planners = ports.planners ?? new PlannerRegistry();
  }

  get registry(): ActivityRegistry {
    return this.#ports.registry;
  }

  get planners(): PlannerRegistry {
    return this.#planners;
  }

  /** Whether this client may make privileged changes right now. */
  get canWrite(): boolean {
    return this.#ports.user().isGM && this.#ports.store.canWrite;
  }

  snapshot(): Snapshot {
    const load = this.#ports.store.load();
    const rosters = this.#ports.rosters(load);
    const actorUuids = rosters.flatMap((roster) => roster.members.map((member) => member.uuid));
    return { load, rosters, proposals: this.#ports.proposals(actorUuids) };
  }

  #context(): OperationContext {
    return {
      operationId: this.#ports.newId(),
      worldTime: this.#ports.worldTime(),
      recordedAt: new Date().toISOString(),
      userId: this.#ports.user().id,
      newId: this.#ports.newId,
    };
  }

  #requireGM(): void {
    if (!this.#ports.user().isGM) throw new DomainError("not-permitted", "Only a GM can do that.");
  }

  #port<K extends keyof ControllerPorts>(key: K): NonNullable<ControllerPorts[K]> {
    const port = this.#ports[key];
    if (!port) throw new DomainError("unsupported", "That capability is not available in this world.");
    return port as NonNullable<ControllerPorts[K]>;
  }

  /** Resolvable members of a roster, read now. Throws when the roster is gone. */
  #members(rosterKey: string): string[] {
    const roster = this.#ports.rosters(this.#ports.store.load()).find((r) => r.key === rosterKey);
    if (!roster) throw new DomainError("unknown-roster", "That roster no longer exists.");
    return roster.members.map((member) => member.uuid);
  }

  #assignment(state: WorldState, rosterKey: string, assignmentId: string): Assignment {
    const assignment = state.rosterStates[rosterKey]?.assignments[assignmentId];
    if (!assignment) throw new DomainError("unknown-assignment", "That assignment no longer exists.");
    return assignment;
  }

  /* ---------------------------------------- GM: assignments ---------------------------------------- */

  /**
   * Problems that would block starting this activity for this actor right now, from the
   * activity's planner (tools, proficiency, cooldowns...). Empty when there is no planner.
   */
  async #targets(uuids: readonly string[]): Promise<(ActorReading | ItemReading | null)[]> {
    const readings = this.#ports.readings;
    if (!readings) return uuids.map(() => null);
    return Promise.all(uuids.map(async (uuid) => readings.actor(uuid) ?? readings.item(uuid) ?? (await readings.itemAsync?.(uuid)) ?? null));
  }

  /** Validates assign-form values with the activity's planner. */
  parseInputs(activityId: string, actorUuid: string, raw: Record<string, unknown>): ParsedInputs {
    const planner = this.#planners.for(activityId);
    if (!planner.parseInputs) return { inputs: {}, targetUuids: [], durationSeconds: null, problems: [] };
    return planner.parseInputs(raw, { actor: this.#ports.readings?.actor(actorUuid) ?? null });
  }

  async eligibility(
    activityId: string,
    actorUuid: string,
    targetUuids: readonly string[] = [],
    inputs: Record<string, unknown> = {},
  ): Promise<{ problems: string[]; warnings: string[]; gmDecisions: string[] }> {
    const definition = this.#ports.registry.get(activityId);
    const planner = this.#planners.for(activityId);
    if (!definition || !planner.eligibility || !this.#ports.readings) return { problems: [], warnings: [], gmDecisions: [] };
    const state = this.#ports.store.load().state;
    const now = this.#ports.worldTime();
    const placeholder = placeholderAssignment(definition.id, actorUuid, targetUuids);
    placeholder.inputs = structuredClone(inputs);
    const result = planner.eligibility({
      definition,
      assignment: placeholder,
      worldTime: now,
      actor: this.#ports.readings.actor(actorUuid),
      targets: await this.#targets(targetUuids),
      project: projectFor(state, placeholder),
      companions: this.companions(),
    });
    const problems = [...result.problems];
    for (const targetUuid of targetUuids) {
      const cooldown = activeCooldown(state, activityId, targetUuid, now);
      if (cooldown) problems.push(`cooldown:${cooldown.expires}`);
    }
    return { ...result, problems };
  }

  async assign(rosterKey: string, actorUuid: string, activityId: string, base: AssignmentBase, options: AssignOptions = {}): Promise<OperationResult> {
    this.#requireGM();
    const memberUuids = this.#members(rosterKey);
    const check = await this.eligibility(activityId, actorUuid, options.targetUuids ?? [], options.inputs ?? {});
    if (check.problems.length > 0 && !options.overrideReason) {
      throw new DomainError("not-eligible", check.problems.join("; "));
    }
    const ctx = this.#context();
    return this.#ports.store.apply((state) =>
      assignActivity(
        state,
        {
          rosterKey,
          actorUuid,
          activityId,
          memberUuids,
          expectedCurrent: base,
          placement: options.placement,
          overrideReason: options.overrideReason ?? null,
          durationSeconds: options.durationSeconds ?? null,
          inputs: options.inputs,
          targetUuids: options.targetUuids,
        },
        ctx,
        this.#ports.registry,
      ),
    );
  }

  async transition(rosterKey: string, assignmentId: string, to: AssignmentStatus, expectedRevision: number, note?: string): Promise<OperationResult> {
    this.#requireGM();
    const ctx = this.#context();
    return this.#ports.store.apply((state) =>
      transitionAssignment(state, { rosterKey, assignmentId, to, expectedRevision, note }, ctx, this.#ports.registry),
    );
  }

  /** Modules that already handle part of an activity. None when the port is missing. */
  companions(): Companions {
    return this.#ports.companions?.() ?? NO_COMPANIONS;
  }

  /* ------------------------------------ GM: custom projects ------------------------------------ */

  /** Saves one template (new, or a new version). Validated; nothing in it is ever executed. */
  async saveTemplate(raw: unknown): Promise<void> {
    this.#requireGM();
    const ctx = this.#context();
    await this.#ports.store.apply((state) => saveTemplates(state, [raw], ctx));
  }

  /** Imports an exported template file. All or nothing. Returns how many templates the file held. */
  async importTemplates(json: string): Promise<number> {
    this.#requireGM();
    // Same-ID templates are settled by saveTemplates: identical ones are skipped, a higher version
    // replaces the stored one, and anything else is refused, so an import never silently overwrites.
    const result = importTemplates(json, new Set());
    if (!result.ok) throw new DomainError("invalid-import", result.problems.slice(0, 10).join("; "));
    const ctx = this.#context();
    await this.#ports.store.apply((state) => saveTemplates(state, result.templates, ctx));
    return result.templates.length;
  }

  exportTemplates(templateIds?: readonly string[]): string {
    const all = Object.values(this.#ports.store.load().state.projectTemplates);
    return exportTemplates(templateIds ? all.filter((t) => templateIds.includes(t.id)) : all);
  }

  /** Adds the illustrative house-rule examples that are not already present. */
  async addExampleTemplates(): Promise<number> {
    this.#requireGM();
    const existing = this.#ports.store.load().state.projectTemplates;
    const missing = exampleTemplatesFor(this.#ports.systemId?.() ?? "pf2e").filter((t) => !Object.hasOwn(existing, t.id)).map((t) => structuredClone(t));
    if (missing.length === 0) return 0;
    const ctx = this.#context();
    await this.#ports.store.apply((state) => saveTemplates(state, missing, ctx));
    return missing.length;
  }

  async deleteTemplate(templateId: string): Promise<void> {
    this.#requireGM();
    const ctx = this.#context();
    await this.#ports.store.apply((state) => deleteTemplate(state, templateId, ctx));
  }

  async startProject(command: StartProjectCommand): Promise<string | null> {
    this.#requireGM();
    this.#members(command.rosterKey);
    const ctx = this.#context();
    let projectId: string | null = null;
    await this.#ports.store.apply((state) => {
      const result = startProject(state, command, ctx);
      projectId = result.projectId;
      return result;
    });
    return projectId;
  }

  async cancelProject(projectId: string): Promise<void> {
    this.#requireGM();
    const ctx = this.#context();
    await this.#ports.store.apply((state) => cancelProjectInState(state, projectId, ctx));
  }

  /** Puts a party member to work on one phase of one of that party's projects. */
  async assignProjectWork(
    rosterKey: string,
    actorUuid: string,
    work: { projectId: string; phaseId: string; statistic: string },
    base: AssignmentBase,
    options: Omit<AssignOptions, "inputs"> = {},
  ): Promise<OperationResult> {
    const state = this.#ports.store.load().state;
    const rec = Object.hasOwn(state.projects, work.projectId) ? state.projects[work.projectId] : undefined;
    if (!rec) throw new DomainError("unknown-project", "That project no longer exists.");
    if (rec.project.rosterKey !== rosterKey) throw new DomainError("not-eligible", "That project belongs to another party.");
    const phase = rec.template.phases.find((p) => p.id === work.phaseId);
    if (phase?.maxWorkers !== undefined) {
      const working = Object.values(state.rosterStates[rosterKey]?.assignments ?? {}).filter(
        (a) => a.activityId === CUSTOM_PROJECT_ID && isOccupying(a.status) && a.inputs.projectId === work.projectId && a.inputs.phaseId === work.phaseId && a.actorUuid !== actorUuid,
      ).length + crewOnPhase(state, work.projectId, work.phaseId);
      if (working >= phase.maxWorkers && !options.overrideReason) throw new DomainError("not-eligible", `At most ${phase.maxWorkers} characters can work on ${phase.name} at once.`);
    }
    return this.assign(rosterKey, actorUuid, CUSTOM_PROJECT_ID, base, { ...options, inputs: { ...work } });
  }

  /** Starts a project phase: its materials are taken from the project's stockpile. */
  async startProjectPhase(projectId: string, phaseId: string): Promise<void> {
    this.#requireGM();
    const ctx = this.#context();
    await this.#ports.store.apply((state) => startPhaseInState(state, { projectId, phaseId }, ctx));
  }

  /**
   * Puts coins and items from a party member into a project's stockpile. They are taken from the
   * sheet step by step; each counts once its step is done.
   */
  async depositToStockpile(projectId: string, actorUuid: string, deposit: { copper: number; items: { slug: string; name: string; quantity: number }[] }): Promise<string | null> {
    this.#requireGM();
    const rec = this.#ports.store.load().state.projects[projectId];
    if (!rec) throw new DomainError("unknown-project", "That project no longer exists.");
    if (!this.#members(rec.project.rosterKey).includes(actorUuid)) throw new DomainError("not-a-member", "That character is not in this project's party.");
    const ctx = this.#context();
    let operationId: string | null = null;
    await this.#ports.store.apply((state) => {
      const result = openDepositInState(state, { projectId, deposit: { actorUuid, ...deposit } }, ctx);
      operationId = result.operationId;
      return result;
    });
    if (operationId) await this.continueOperation(operationId);
    return operationId;
  }

  /* ---------------------------------------- GM: clock ---------------------------------------- */

  previewClock(seconds: number): { from: number; to: number; events: ClockEvent[] } {
    const from = this.#ports.worldTime();
    const span = assertAdvance(seconds);
    return { from, to: from + span, events: previewAdvance(this.#ports.store.load().state, from, span) };
  }

  /**
   * Advances the world clock exactly once. `from` is the world time the GM's preview was based on:
   * if the clock has moved since (another GM, another module), nothing happens and the GM is told.
   */
  async advanceClock(from: number, seconds: number): Promise<void> {
    this.#requireGM();
    const span = assertAdvance(seconds);
    if (this.#ports.worldTime() !== from) throw new DomainError("clock-moved", "The world clock changed after this preview.");
    await this.#port("clock").advance(span);
    await this.syncClock();
  }

  /** What a piece of work sounds like (see src/rules/work-sounds.ts). */
  async #workKind(activityId: string, targetUuids: readonly string[], statistic: string | null): Promise<WorkKind | null> {
    let item: { type?: string; traits?: string[] } | null = null;
    if ((activityId === "pf2e.craft" || activityId === "sf2e.craft") && targetUuids[0]) {
      const [reading] = await this.#targets([targetUuids[0]]);
      item = reading && "hardness" in reading ? { type: reading.type, traits: (reading as { traits?: string[] }).traits ?? [] } : null;
    }
    // Earn Income with no known skill is taken as ordinary work.
    if (soundsBySkill(activityId) && !statistic) return "workshop";
    return workKindOf({ activityId, statistic, item });
  }

  /**
   * Moves the clock on by `days` downtime days. When the world's calendar knows its dawn
   * (Calendaria), each day ends at dawn of the next and is its own advance (Calendaria's cinematic,
   * when enabled), with that day's work sounds. Otherwise the clock moves once by whole days, with
   * one burst of sounds. `from` is the world time the run was worked out at.
   */
  async #advanceDays(from: number, days: number, kindsByDay: readonly (readonly (WorkKind | null)[])[]): Promise<void> {
    const clock = this.#port("clock");
    if (this.#ports.worldTime() !== from) throw new DomainError("clock-moved", "The world clock changed after this preview.");
    // The sounds last as long as the clock move they go with (its cinematic, when one plays).
    const cue = async (kinds: readonly (WorkKind | null)[], seconds: number) => {
      try {
        await this.#ports.sounds?.cue(kinds, seconds);
      } catch (error) {
        this.#ports.logError?.("Could not play the work sounds.", error);
      }
    };
    if (!clock.nextDawn?.()) {
      const span = assertAdvance(days * SECONDS_PER_DAY);
      await cue(kindsByDay.flat(), span);
      await clock.advance(span);
      await this.syncClock();
      return;
    }
    for (let day = 0; day < days; day++) {
      const span = assertAdvance(clock.nextDawn() ?? SECONDS_PER_DAY);
      await cue(kindsByDay[day] ?? [], span);
      await clock.advance(span);
      await this.syncClock();
    }
  }

  /**
   * Marks queued work started and timed work due according to the clock. Run by the single active
   * GM after any clock change. Never resolves or applies anything.
   */
  async syncClock(): Promise<{ rewoundBy: number }> {
    const user = this.#ports.user();
    if (!user.isGM || !user.isActiveGM || !this.#ports.store.canWrite) return { rewoundBy: 0 };
    const ctx = this.#context();
    let rewoundBy = 0;
    await this.#ports.store.apply((state) => {
      const result = syncClock(state, ctx);
      rewoundBy = result.rewoundBy;
      return result;
    });
    await this.#advanceCrews();
    return { rewoundBy };
  }

  /* ---------------------------------------- GM: project crews ---------------------------------------- */

  /** Party characters on a phase now (custom-project assignments that occupy their lane). */
  #partyOnPhase(state: WorldState): (projectId: string, phaseId: string) => number {
    return (projectId, phaseId) => {
      const rosterKey = state.projects[projectId]?.project.rosterKey;
      if (!rosterKey) return 0;
      return Object.values(state.rosterStates[rosterKey]?.assignments ?? {}).filter(
        (a) => a.activityId === CUSTOM_PROJECT_ID && isOccupying(a.status) && a.inputs.projectId === projectId && a.inputs.phaseId === phaseId,
      ).length;
    };
  }

  /** Banks the world days that passed for every project crew; tells the GM what needs them. Active GM only. */
  async #advanceCrews(): Promise<void> {
    if (Object.keys(this.#ports.store.load().state.crews).length === 0) return;
    const readings = this.#ports.readings;
    const ctx = this.#context();
    let changes: CrewChange[] = [];
    await this.#ports.store.apply((state) => {
      const result = advanceCrews(state, { exists: (uuid) => (readings ? readings.actor(uuid) !== null : true), party: this.#partyOnPhase(state), money: formatMoney }, ctx);
      changes = result.changes;
      return result;
    });
    for (const change of changes) await this.#postCrewCard(change.crewId, change.kind === "check-due" ? this.#crewDueLine(change.crewId, change.checks) : this.#crewStatusLine(change.crewId));
  }

  #crewDueLine(crewId: string, checks: number): string {
    const state = this.#ports.store.load().state;
    const worker = state.crews[crewId];
    const rec = worker ? state.projects[worker.projectId] : undefined;
    const phase = rec?.template.phases.find((p) => p.id === worker?.phaseId);
    if (!worker || !rec || !phase) return "A check is due.";
    const dc = phaseDc(phase);
    const count = checks > 1 ? `${checks} checks are` : "A check is";
    return `${count} due on ${phase.name}: ${worker.statistic}${dc !== null ? `, DC ${dc}` : ""}. Roll it from the project on the Downtime tab.`;
  }

  #crewStatusLine(crewId: string): string {
    const worker = this.#ports.store.load().state.crews[crewId];
    if (!worker) return "";
    if (worker.status === "done") return "Finished: nothing more to do on this project.";
    if (worker.status !== "halted") return "Back at work.";
    return `Halted: ${haltText(worker.haltReason, worker.haltNote)}`;
  }

  async #postCrewCard(crewId: string, line: string): Promise<void> {
    const state = this.#ports.store.load().state;
    const worker = state.crews[crewId];
    const rec = worker ? state.projects[worker.projectId] : undefined;
    if (!worker || !rec) return;
    await this.#postCard(worker.actorUuid, null, `${rec.project.name}: ${worker.name}`, [line]);
  }

  /** Puts an NPC to work on a phase of a project, in the background as world days pass. */
  async addCrew(input: { projectId: string; actorUuid: string; phaseId: string; statistic: string; carryOn: boolean; rewardsTo: string }): Promise<string | null> {
    this.#requireGM();
    const state = this.#ports.store.load().state;
    const rec = state.projects[input.projectId];
    if (!rec) throw new DomainError("unknown-project", "That project no longer exists.");
    if (!this.#members(rec.project.rosterKey).includes(input.rewardsTo)) throw new DomainError("not-a-member", "Rewards go to a member of the project's party.");
    const name = this.#ports.readings?.actor(input.actorUuid)?.name;
    if (!name) throw new DomainError("missing-actor", "That NPC could not be found.");
    const ctx = this.#context();
    let crewId: string | null = null;
    await this.#ports.store.apply((s) => {
      const result = addCrew(s, { ...input, name, partyOnPhase: this.#partyOnPhase(s)(input.projectId, input.phaseId) }, ctx);
      crewId = result.crewId;
      return result;
    });
    return crewId;
  }

  async removeCrew(crewId: string): Promise<void> {
    this.#requireGM();
    const ctx = this.#context();
    await this.#ports.store.apply((state) => removeCrew(state, crewId, ctx));
  }

  /** Puts a halted worker back to work (starting its next phase if it can). Returns why it is still halted, if it is. */
  async resumeCrew(crewId: string): Promise<string | null> {
    this.#requireGM();
    const ctx = this.#context();
    let halted: { reason: HaltReason; note: string } | null = null;
    await this.#ports.store.apply((state) => {
      const result = resumeCrew(state, { crewId, party: this.#partyOnPhase(state), money: formatMoney }, ctx);
      halted = result.halted;
      return result;
    });
    const still = halted as { reason: HaltReason; note: string } | null;
    return still ? haltText(still.reason, still.note) : null;
  }

  /** The check a worker owes now: statistic and DC (null when the GM sets it). */
  crewCheckSpec(crewId: string): { actorUuid: string; statistic: string; dc: number | null; label: string; projectRevision: number; skills: string[] } {
    const state = this.#ports.store.load().state;
    const worker = state.crews[crewId];
    const rec = worker ? state.projects[worker.projectId] : undefined;
    const phase = rec?.template.phases.find((p) => p.id === worker?.phaseId);
    if (!worker || !rec || !phase) throw new DomainError("unknown-crew", "That worker is no longer on the project.");
    return { actorUuid: worker.actorUuid, statistic: worker.statistic, dc: phaseDc(phase), label: `${rec.project.name}: ${phase.name}`, projectRevision: rec.project.revision, skills: [...phase.skills] };
  }

  /** Rolls a worker's check with the system's roller, on this GM's client. Public: project progress is public. */
  async rollCrewCheck(crewId: string, statistic: string, dc: number | null): Promise<CheckResult> {
    this.#requireGM();
    const spec = this.crewCheckSpec(crewId);
    if (!/^[a-z0-9-]{1,60}$/.test(statistic)) throw new DomainError("invalid-statistic", "Choose a statistic.");
    return this.#port("checks").roll({ actorUuid: spec.actorUuid, statistic, dc, secret: false, label: spec.label, rollOptions: [] });
  }

  /** Records a worker's check (rolled or entered) and posts what it did. */
  async applyCrewCheck(crewId: string, input: { degree: Degree; statistic: string; projectRevision: number; check?: CheckResult | null }): Promise<string> {
    this.#requireGM();
    const ctx = this.#context();
    let summary = "";
    let operationId: string | null = null;
    let halted: { reason: HaltReason; note: string } | null = null;
    await this.#ports.store.apply((state) => {
      const result = crewCheck(state, { crewId, degree: input.degree, statistic: input.statistic, projectRevision: input.projectRevision, party: this.#partyOnPhase(state), money: formatMoney }, ctx);
      summary = result.result?.summary ?? "";
      operationId = result.result?.operationId ?? null;
      halted = result.result?.halted ?? null;
      return result;
    });
    const opId = operationId as string | null;
    if (opId) await this.continueOperation(opId);
    const check = input.check;
    const still = halted as { reason: HaltReason; note: string } | null;
    const degree = DEGREE_LABELS[input.degree].toLowerCase();
    const head = check ? `Check: ${check.total ?? "?"}${check.dc !== null ? ` against DC ${check.dc}` : ""}, ${degree}.` : `Result: ${degree} (entered by the GM).`;
    await this.#postCrewCard(crewId, [head, summary, ...(still ? [`Halted: ${haltText(still.reason, still.note)}`] : []), ...this.#stepLines(opId ? [opId] : [])].join(" "));
    return summary;
  }


  /* ---------------------------------------- GM: downtime ---------------------------------------- */

  async grantDowntime(rosterKey: string, actorUuids: readonly string[], days: number, note?: string): Promise<void> {
    this.#requireGM();
    const memberUuids = this.#members(rosterKey);
    const ctx = this.#context();
    await this.#ports.store.apply((state) => grantDowntime(state, { rosterKey, actorUuids, memberUuids, days, note }, ctx));
  }

  /**
   * Spends up to `days` of each member's downtime on their current downtime activity. When
   * `advanceClock` is set, the world clock then moves forward by `days` once — not once per actor.
   */
  async spendDowntime(rosterKey: string, days: number, advanceClock: boolean): Promise<WorkedDays[]> {
    this.#requireGM();
    // Refuse before spending anything if the clock cannot be moved afterwards.
    assertDays(days);
    if (advanceClock) {
      this.#port("clock");
      assertAdvance(days * SECONDS_PER_DAY);
    }
    const from = this.#ports.worldTime();
    const ctx = this.#context();
    let worked: WorkedDays[] = [];
    await this.#ports.store.apply((state) => {
      const result = spendDowntime(state, { rosterKey, days, accrue: (assignment, spent) => this.#planners.for(assignment.activityId).accrue?.(assignment, spent) }, ctx);
      worked = result.worked;
      return result;
    });
    await this.#settle(rosterKey, worked);
    // Every member lives through the days, working or not; days on Subsist cost nothing.
    const lived = this.#members(rosterKey).map((actorUuid) => ({
      actorUuid,
      days,
      freeDays: worked.filter((w) => w.actorUuid === actorUuid && SUBSIST_ACTIVITIES.has(w.activityId)).reduce((sum, w) => sum + w.days, 0),
    }));
    const events = await this.#liveDays(rosterKey, lived, "Work days");
    if (advanceClock) {
      const state = this.#ports.store.load().state;
      const kinds = await Promise.all(
        worked.map(async (w) => {
          const assignment = state.rosterStates[rosterKey]?.assignments[w.assignmentId];
          const statistic = typeof assignment?.job.statistic === "string" ? assignment.job.statistic : null;
          return { days: w.days, kind: assignment ? await this.#workKind(assignment.activityId, assignment.targetUuids, statistic) : null };
        }),
      );
      await this.#advanceDays(from, days, Array.from({ length: days }, (_, i) => kinds.filter((k) => k.days > i).map((k) => k.kind)));
    }
    await this.#drawEvents(events);
    return worked;
  }

  /* ---------------------------------------- GM: cost of living and downtime events ---------------------------------------- */

  /** Sets (or, with null, stops tracking) a character's standard of living. */
  async setLivingStandard(actorUuid: string, standard: Standard | null): Promise<void> {
    this.#requireGM();
    const ctx = this.#context();
    await this.#ports.store.apply((state) => setStandard(state, { actorUuid, standard }, ctx));
  }

  /**
   * Downtime days passed for these characters: their cost of living is charged (after the days'
   * income, as the books say) and reported on a card, and the downtime events that are now due are
   * returned to be drawn once the clock has moved.
   */
  async #liveDays(rosterKey: string, lived: readonly DaysLived[], label: string): Promise<{ actorUuid: string; count: number }[]> {
    const systemId = this.#ports.systemId?.() ?? "pf2e";
    const settings = this.#ports.events?.settings() ?? { tableUuid: null, every: 0 };
    const ctx = this.#context();
    let charges: { actorUuid: string; standard: Standard; days: number; copper: number; operationId: string }[] = [];
    let events: { actorUuid: string; count: number }[] = [];
    await this.#ports.store.apply((state) => {
      const result = recordDaysLived(
        state,
        {
          rosterKey,
          lived,
          weekly: (standard) => livingCost(systemId, standard).week,
          unit: smallestUnit(),
          chargeDays,
          eventsEvery: settings.tableUuid ? settings.every : 0,
          label,
        },
        ctx,
      );
      charges = result.charges;
      events = result.events;
      return result;
    });
    for (const charge of charges) {
      await this.continueOperation(charge.operationId);
      const label = this.#ports.activityLabel?.(`living:${charge.standard}`) ?? charge.standard;
      await this.#postCard(charge.actorUuid, null, this.#ports.activityLabel?.("living") ?? "Cost of living", [
        `${label}: ${formatMoney(charge.copper)} for ${charge.days} day${charge.days === 1 ? "" : "s"}.`,
        ...this.#stepLines([charge.operationId]),
      ]);
    }
    return events;
  }

  /** Draws the downtime events that are due, one card each, whispered to the GMs. */
  async #drawEvents(events: readonly { actorUuid: string; count: number }[]): Promise<void> {
    const port = this.#ports.events;
    const tableUuid = port?.settings().tableUuid ?? null;
    if (!port || !tableUuid) return;
    for (const event of events) {
      for (let i = 0; i < event.count; i++) {
        try {
          await port.draw(event.actorUuid, tableUuid, event.count > 1 ? `${i + 1} of ${event.count}` : "");
        } catch (error) {
          this.#ports.logError?.("Could not draw a downtime event.", error);
        }
      }
    }
  }

  /**
   * After days are worked: what follows from them without a decision (income goes onto the sheet,
   * a finished item into the inventory) is recorded and applied, and reported in chat.
   */
  async #settle(rosterKey: string, worked: readonly WorkedDays[]): Promise<void> {
    for (const entry of worked) {
      const planner = this.#planners.for(entry.activityId);
      if (!planner.settle) continue;
      const state = this.#ports.store.load().state;
      const assignment = state.rosterStates[rosterKey]?.assignments[entry.assignmentId];
      const definition = this.#ports.registry.get(entry.activityId);
      if (!assignment || !definition || assignment.status !== "active") continue;
      const settled = planner.settle({ ...this.#planInputBase(state, assignment), targets: await this.#targets(assignment.targetUuids), handledElsewhere: [] });
      if (!settled) continue;
      const ctx = this.#context();
      let operationId: string | null = null;
      await this.#ports.store.apply((s) => {
        const result = resolveAssignment(
          s,
          {
            rosterKey,
            assignmentId: assignment.id,
            expectedRevision: assignment.revision,
            outcome: { resolution: "no-check", degree: null, secret: false, summary: settled.summary },
            steps: settled.steps,
            job: settled.job,
            keepOpen: !settled.closes,
          },
          ctx,
        );
        operationId = result.operationId;
        return result;
      });
      if (operationId) await this.continueOperation(operationId);
      await this.#postCard(assignment.actorUuid, definition.id, this.#ports.activityLabel?.(definition.id) ?? definition.id, [settled.summary, ...this.#stepLines(operationId ? [operationId] : [])]);
    }
  }

  /* ---------------------------------------- GM: checks and resolution ---------------------------------------- */

  /**
   * Rolls a check with the system's own roller on this GM's client. Secret checks post no chat card
   * unless the world opted in, and their details are kept in the GM-only store.
   */
  async rollCheck(rosterKey: string, assignmentId: string, request: { statistic: string; dc: number | null; secret: boolean; label: string; rollOptions?: string[] }): Promise<CheckResult> {
    this.#requireGM();
    const assignment = this.#assignment(this.#ports.store.load().state, rosterKey, assignmentId);
    if (!/^[a-z0-9-]{1,60}$/.test(request.statistic)) throw new DomainError("invalid-statistic", "Choose a statistic.");
    if (request.dc !== null && (!Number.isSafeInteger(request.dc) || request.dc < 0 || request.dc > 200)) {
      throw new DomainError("invalid-dc", "A DC must be a whole number from 0 to 200.");
    }
    const result = await this.#port("checks").roll({
      actorUuid: assignment.actorUuid,
      statistic: request.statistic,
      dc: request.dc,
      secret: request.secret,
      label: request.label,
      rollOptions: request.rollOptions ?? [],
    });
    if (request.secret) await this.#saveSecret(rosterKey, assignment, result, "");
    return result;
  }

  /**
   * Rerolls a check that has no chat card (a secret check rolled on this GM's client), with the
   * system's roller and its reroll options, then keeps a result by the system's rule. A Hero Point
   * is spent with the system's helper once the new roll is in, as the system's own reroll does; it
   * is spent then, not when the outcome is applied. A check is rerolled at most once.
   * Checks with a chat card are rerolled with the system's reroll on that card instead.
   */
  async rerollCheck(
    rosterKey: string,
    assignmentId: string,
    first: CheckResult,
    request: { label: string; rollOptions?: string[]; resource: string | null; keep: RerollKeep },
  ): Promise<CheckResult> {
    this.#requireGM();
    if (first.reroll) throw new DomainError("already-rerolled", "That check was already rerolled.");
    const assignment = this.#assignment(this.#ports.store.load().state, rosterKey, assignmentId);
    if (request.resource !== null) {
      if (request.resource !== "hero-points") throw new DomainError("unsupported", "Only a Hero Point can pay for this reroll.");
      if ((this.#port("resources").value(assignment.actorUuid, request.resource) ?? 0) < 1) throw new DomainError("no-resource", "The character has no Hero Points left.");
    }
    const resourceOptions = request.resource ? [`${REROLL_OPTION}:${request.resource}`] : [];
    const second = await this.rollCheck(rosterKey, assignmentId, {
      statistic: first.statistic,
      dc: first.dc,
      secret: first.secret,
      label: request.label,
      rollOptions: [...(request.rollOptions ?? []), REROLL_OPTION, ...resourceOptions],
    });
    if (request.resource !== null) await this.#port("resources").spend(assignment.actorUuid, request.resource);
    return keepRoll(first, second, request.resource !== null ? "new" : request.keep, request.resource);
  }

  async #saveSecret(rosterKey: string, assignment: Assignment, check: CheckResult | null, note: string, degree: Degree | null = null): Promise<void> {
    const secrets = this.#ports.secrets;
    if (!secrets) throw new DomainError("unsupported", "Secret checks need the GM-only store.");
    await secrets.save({
      id: this.#ports.newId(),
      rosterKey,
      assignmentId: assignment.id,
      actorUuid: assignment.actorUuid,
      activityId: assignment.activityId,
      statistic: check?.statistic ?? "",
      dc: check?.dc ?? null,
      total: check?.total ?? null,
      natural: check?.natural ?? null,
      degree: check?.degree ?? degree,
      note,
      worldTime: this.#ports.worldTime(),
    });
  }

  #planInputBase(state: WorldState, assignment: Assignment) {
    const definition = this.#ports.registry.get(assignment.activityId);
    if (!definition) throw new DomainError("unknown-activity", "That activity is not registered.");
    return {
      definition,
      assignment,
      worldTime: this.#ports.worldTime(),
      actor: this.#ports.readings?.actor(assignment.actorUuid) ?? null,
      project: projectFor(state, assignment),
      companions: this.companions(),
    };
  }

  /** Default statistic, DC and secrecy for the resolve form. */
  async suggest(rosterKey: string, assignmentId: string): Promise<CheckSuggestion> {
    const state = this.#ports.store.load().state;
    const assignment = this.#assignment(state, rosterKey, assignmentId);
    const base = { ...this.#planInputBase(state, assignment), targets: await this.#targets(assignment.targetUuids) };
    const planner = this.#planners.for(assignment.activityId);
    return (
      planner.suggest?.(base) ?? {
        statistics: base.definition.statistics as string[],
        dc: null,
        dcNote: "Set by the GM",
        secret: base.definition.secrecy === "secret",
      }
    );
  }

  /** Whether resolving this assignment needs a check (see ActivityPlanner.resolveNeedsCheck). */
  resolveNeedsCheck(rosterKey: string, assignmentId: string): boolean {
    const assignment = this.#assignment(this.#ports.store.load().state, rosterKey, assignmentId);
    return this.#planners.for(assignment.activityId).resolveNeedsCheck?.(assignment) ?? true;
  }

  /** Ongoing-work steps the activity offers right now. */
  async actions(rosterKey: string, assignmentId: string): Promise<PlannerAction[]> {
    const state = this.#ports.store.load().state;
    const assignment = this.#assignment(state, rosterKey, assignmentId);
    const planner = this.#planners.for(assignment.activityId);
    if (!planner.actions) return [];
    return planner.actions({ ...this.#planInputBase(state, assignment), targets: await this.#targets(assignment.targetUuids) });
  }

  /**
   * Works out what an outcome would change, without changing anything. Rolls any dice the
   * activity's rules need (healing, damage) with the system's roller.
   */
  async preview(rosterKey: string, assignmentId: string, decision: Decision, previous?: Preview): Promise<Preview> {
    this.#requireGM();
    const state = this.#ports.store.load().state;
    const assignment = this.#assignment(state, rosterKey, assignmentId);
    const definition = this.#ports.registry.get(assignment.activityId);
    if (!definition) throw new DomainError("unknown-activity", "That activity is not registered.");
    // A check the system rolled as secret, or an activity that is always secret, stays secret
    // whatever the form said, so no dice for it are rolled in public.
    if ((decision.check?.secret === true || definition.secrecy === "secret") && !decision.secret) decision = { ...decision, secret: true };
    let degree: Degree | null = null;
    let check: CheckResult | null = decision.check ?? null;
    if (decision.method === "manual") {
      if (!isDegree(decision.degree)) throw new DomainError("invalid-outcome", "Choose a degree of success.");
      degree = decision.degree;
      // A hand-decided result still records which statistic it was for, when the rules need it.
      check = { statistic: decision.statistic ?? "", dc: decision.dc ?? null, total: null, natural: null, degree, secret: decision.secret };
    } else if (decision.method === "rolled") {
      if (!decision.check) throw new DomainError("invalid-outcome", "Roll the check first.");
      degree = decision.check.degree;
    }
    const planner = this.#planners.for(definition.id);
    if (decision.actionId && !planner.planAction) throw new DomainError("unknown-action", "That step is not available.");
    const readings = this.#ports.readings;
    const base: PlanInput = {
      definition,
      assignment,
      worldTime: this.#ports.worldTime(),
      actor: readings?.actor(assignment.actorUuid) ?? null,
      targets: await this.#targets(assignment.targetUuids),
      method: decision.method,
      degree,
      check,
      secret: decision.secret,
      dice: {},
      project: projectFor(state, assignment),
      companions: this.companions(),
      handledElsewhere: decision.handledElsewhere ?? [],
    };
    const dice: Record<string, number> = {};
    const diceFormulas: Record<string, string> = {};
    for (const request of planner.dice?.(base) ?? []) {
      // Rebuilding a preview for the same assignment (after a reroll) keeps dice already rolled for
      // the same purpose and formula, so they are not rolled, or posted, twice.
      const kept = previous && previous.rosterKey === rosterKey && previous.assignmentId === assignmentId && previous.diceFormulas[request.key] === request.formula ? previous.dice[request.key] : undefined;
      dice[request.key] = kept ?? (await this.#port("dice").roll(request, { secret: decision.secret, actorUuid: assignment.actorUuid }));
      diceFormulas[request.key] = request.formula;
    }
    const plan = decision.actionId ? planner.planAction!({ ...base, dice }, decision.actionId) : planner.plan({ ...base, dice });
    // A check a player rolled is recorded as theirs (their name is not secret).
    if (decision.rolledBy) plan.outcome.summary = `${plan.outcome.summary} · ${decision.rolledBy}`;
    // Re-check eligibility right before resolving: tools can be dropped and patients can die.
    const problems = !decision.actionId && planner.eligibility ? planner.eligibility(base).problems : [];
    if (plan.outcome.secret && !decision.secret) decision = { ...decision, secret: true };
    return { rosterKey, assignmentId, expectedRevision: assignment.revision, decision, plan, dice, diceFormulas, problems, check, worldTime: base.worldTime };
  }

  /** Records the previewed outcome and applies its steps. `earlyReason` is needed for a task not yet due. */
  async apply(preview: Preview, options: { earlyReason?: string; overrideReason?: string } = {}): Promise<string | null> {
    this.#requireGM();
    const { plan } = preview;
    // Everything that can refuse is checked before anything is written.
    if (preview.problems.length > 0 && !options.overrideReason?.trim()) throw new DomainError("not-eligible", preview.problems.join("; "));
    if (preview.worldTime !== this.#ports.worldTime()) throw new DomainError("clock-moved", "The world clock changed since this was previewed.");
    if (preview.decision.secret && !this.#ports.secrets) throw new DomainError("unsupported", "Secret checks need the GM-only store.");
    const ctx = this.#context();
    let operationId: string | null = null;
    await this.#ports.store.apply((state) => {
      const result = resolveAssignment(
        state,
        {
          rosterKey: preview.rosterKey,
          assignmentId: preview.assignmentId,
          expectedRevision: preview.expectedRevision,
          outcome: plan.outcome,
          steps: plan.steps,
          cooldowns: plan.cooldowns,
          job: plan.job,
          keepOpen: plan.keepOpen,
          earlyReason: options.earlyReason,
          projectWork: plan.projectWork,
          overrideReason: options.overrideReason,
        },
        ctx,
      );
      operationId = result.operationId;
      return result;
    });
    if (preview.decision.secret) {
      const assignment = this.#assignment(this.#ports.store.load().state, preview.rosterKey, preview.assignmentId);
      await this.#saveSecret(preview.rosterKey, assignment, preview.check, plan.secretNote ?? "", preview.decision.degree ?? null);
    }
    if (operationId) await this.continueOperation(operationId);
    const definition = this.#ports.registry.get(this.#assignment(this.#ports.store.load().state, preview.rosterKey, preview.assignmentId).activityId);
    if (definition?.mode === "downtime") {
      const assignment = this.#assignment(this.#ports.store.load().state, preview.rosterKey, preview.assignmentId);
      // The roll is shown unless the check was secret (then the card says only what the players may know).
      const check = preview.check;
      const checkLine =
        !preview.decision.secret && check && check.total !== null && check.degree !== null
          ? `Check: ${check.total}${check.dc === null ? "" : ` against DC ${check.dc}`}, ${DEGREE_LABELS[check.degree].toLowerCase()}.`
          : "";
      await this.#postCard(assignment.actorUuid, definition.id, this.#ports.activityLabel?.(definition.id) ?? definition.id, [
        checkLine,
        plan.outcome.summary,
        ...this.#stepLines(operationId ? [operationId] : []),
      ]);
    }
    return operationId;
  }

  /**
   * Performs the pending steps of an operation, one at a time, recording each result before moving
   * on. Safe to call again after an interruption: every executor checks the receipt it leaves on
   * the document, so a step that already happened is not repeated. Stops at the first failure.
   */
  async continueOperation(operationId: string): Promise<void> {
    this.#requireGM();
    if (this.#executing.has(operationId)) return;
    this.#executing.add(operationId);
    try {
      const executor = this.#port("executor");
      for (;;) {
        const state = this.#ports.store.load().state;
        const operation = state.operations[operationId];
        if (!operation) throw new DomainError("unknown-operation", "That operation no longer exists.");
        // Steps run strictly in order: a failed, uncertain or manual step waits for a GM decision,
        // and nothing after it runs until then.
        const step = operation.steps.find((s) => s.status !== "done" && s.status !== "skipped");
        if (!step || step.status !== "pending" || step.kind === "manual") break;
        let outcome: StepOutcome;
        try {
          outcome = await executor.execute(operation, step, this.#ports.worldTime());
        } catch (error) {
          // The change may or may not have reached the server. Never guess: a GM decides.
          outcome = { status: "uncertain", error: error instanceof Error ? error.message : String(error) };
        }
        const ctx = this.#context();
        await this.#ports.store.apply((s) => recordStep(s, { operationId, stepId: step.id, status: outcome.status, error: outcome.error ?? null }, ctx));
        if (outcome.status !== "done") break;
      }
      const after = this.#ports.store.load().state.operations[operationId];
      const waiting = after?.steps.some((s) => s.status === "pending");
      if (after && !waiting) {
        const ctx = this.#context();
        await this.#ports.store.apply((s) => completeOperation(s, { operationId }, ctx));
      }
      // Stockpile deposits count once their steps are done (or are voided when skipped).
      if (after?.kind === "project-deposit") {
        const ctx = this.#context();
        await this.#ports.store.apply((s) => settleDepositsInState(s, { operationId }, ctx));
      }
    } finally {
      this.#executing.delete(operationId);
    }
  }

  /** GM decision on a failed, uncertain or manual step; continues the operation when nothing is left. */
  async reconcile(operationId: string, stepId: string, action: ReconcileAction, note?: string): Promise<void> {
    this.#requireGM();
    const ctx = this.#context();
    await this.#ports.store.apply((state) => reconcileStep(state, { operationId, stepId, action, note }, ctx));
    await this.continueOperation(operationId);
  }

  /* ---------------------------------------- GM: encounter handoff ---------------------------------------- */

  /** What each roster member's travel activity means as an encounter starts. Changes nothing. */
  previewHandoff(rosterKey: string): HandoffPlan {
    this.#requireGM();
    const load = this.#ports.store.load();
    const roster = this.#ports.rosters(load).find((r) => r.key === rosterKey);
    if (!roster) throw new DomainError("unknown-roster", "That roster no longer exists.");
    const readings = this.#port("readings");
    const members = roster.members
      .map((m) => ({ actor: readings.actor(m.uuid), travel: currentAssignment(load.state, rosterKey, m.uuid, "travel") }))
      .filter((m): m is { actor: ActorReading; travel: Assignment | null } => m.actor !== null);
    return planHandoff(members, this.companions());
  }

  async applyHandoff(rosterKey: string, plan: HandoffPlan): Promise<string | null> {
    this.#requireGM();
    if (plan.steps.length === 0) return null;
    const ctx = this.#context();
    let operationId: string | null = null;
    await this.#ports.store.apply((state) => {
      // One handoff per party per moment: a second click, or a second GM, must not apply it twice.
      const repeat = Object.values(state.operations).some(
        (op) => op.kind === "encounter-handoff" && op.rosterKey === rosterKey && op.createdWorldTime === ctx.worldTime && op.status !== "cancelled",
      );
      if (repeat) throw new DomainError("duplicate-handoff", "This party's encounter handoff was already applied at this time.");
      const result = openOperation(state, { kind: "encounter-handoff", rosterKey, summary: plan.summary, steps: plan.steps }, ctx);
      operationId = result.operationId;
      return result;
    });
    if (operationId) await this.continueOperation(operationId);
    return operationId;
  }

  /* ---------------------------------------- GM: proposals ---------------------------------------- */

  #findProposal(actorUuid: string, mode: ActivityMode): SlotProposal {
    const proposal = this.#ports.proposals([actorUuid]).find((p) => p.slot === mode);
    if (!proposal) throw new DomainError("missing-proposal", "That proposal is no longer pending.");
    return proposal;
  }

  /**
   * The attested author, kept only if that user still owns the actor. Ownership was enforced by the
   * server when the proposal was written; this re-check covers ownership having changed since.
   */
  #attested(proposal: SlotProposal): string | null {
    const userId = proposal.attestedUserId;
    return userId && this.#ports.userOwnsActor(userId, proposal.actorUuid) ? userId : null;
  }

  /** `overrideReason` is required when accepting replaces the character's current work. */
  async acceptProposal(rosterKey: string, actorUuid: string, mode: ActivityMode, overrideReason?: string): Promise<OperationResult> {
    this.#requireGM();
    const proposal = this.#findProposal(actorUuid, mode);
    const memberUuids = this.#members(rosterKey);
    const ctx = this.#context();
    const result = await this.#ports.store.apply((state) =>
      acceptProposal(
        state,
        {
          rosterKey,
          actorUuid,
          slot: mode,
          raw: proposal.raw,
          memberUuids,
          attestedUserId: this.#attested(proposal),
          ...(overrideReason === undefined ? {} : { overrideReason }),
        },
        ctx,
        this.#ports.registry,
      ),
    );
    // State is durable at this point. If clearing fails the proposal now evaluates as a duplicate
    // and processPending() removes it later; it can never be applied a second time.
    await this.#ports.clearProposal(actorUuid, mode);
    return result;
  }

  async rejectProposal(rosterKey: string, actorUuid: string, mode: ActivityMode, reason?: string): Promise<void> {
    this.#requireGM();
    const proposal = this.#findProposal(actorUuid, mode);
    const memberUuids = this.#ports.rosters(this.#ports.store.load()).find((r) => r.key === rosterKey)?.memberUuids ?? [];
    const evaluation = evaluateProposal(
      this.#ports.store.load().state,
      { rosterKey, actorUuid, slot: mode, raw: proposal.raw, memberUuids },
      this.#ports.registry,
    );
    const proposalId = evaluation.status === "valid" ? evaluation.proposal.id : evaluation.proposalId;
    const activityId = evaluation.status === "valid" ? evaluation.proposal.activityId : null;
    const reasonCode = reason ?? (evaluation.status === "valid" ? "declined" : evaluation.code);
    const ctx = this.#context();
    const record = (): Promise<OperationResult> =>
      this.#ports.store.apply((state) =>
        rejectProposal(state, { rosterKey, actorUuid, proposalId, activityId, reasonCode, attestedUserId: this.#attested(proposal) }, ctx),
      );

    if (proposalId === null) {
      // No usable ID to de-duplicate on: remove the junk first so a failure cannot log it repeatedly.
      await this.#ports.clearProposal(actorUuid, mode);
      await record();
    } else {
      await record();
      await this.#ports.clearProposal(actorUuid, mode);
    }
  }

  /**
   * Background upkeep, run only by the single active GM so two GM clients do not race:
   * removes proposals that were already processed, and accepts valid ones when the world is
   * configured to skip review for track-only choices. Invalid proposals are left for a GM to see.
   */
  async processPending(): Promise<void> {
    const user = this.#ports.user();
    if (!user.isGM || !user.isActiveGM || this.#autoProcessing || !this.#ports.store.canWrite) return;
    this.#autoProcessing = true;
    try {
      const { load, rosters, proposals } = this.snapshot();
      for (const proposal of proposals) {
        const roster = rosters.find((r) => r.members.some((m) => m.uuid === proposal.actorUuid));
        if (!roster) continue;
        const evaluation = evaluateProposal(
          load.state,
          { rosterKey: roster.key, actorUuid: proposal.actorUuid, slot: proposal.slot, raw: proposal.raw, memberUuids: roster.memberUuids },
          this.#ports.registry,
        );
        if (evaluation.status === "invalid" && evaluation.code === "duplicate") {
          await this.#ports.clearProposal(proposal.actorUuid, proposal.slot);
        } else if (evaluation.status === "valid" && !evaluation.replaces && this.#ports.autoAccept()) {
          const definition = this.#ports.registry.get(evaluation.proposal.activityId);
          if (definition?.automation !== "track-only" || this.#planners.has(definition.id)) continue;
          await this.acceptProposal(roster.key, proposal.actorUuid, proposal.slot);
        }
      }
    } finally {
      this.#autoProcessing = false;
    }
  }

  /* ---------------------------------------- Player: proposals ---------------------------------------- */

  /** Writes a proposal for an actor the current user owns. Returns the proposal ID. */
  async propose(rosterKey: string, actorUuid: string, activityId: string): Promise<string> {
    const user = this.#ports.user();
    const definition = this.#ports.registry.get(activityId);
    if (!definition) throw new DomainError("unknown-activity", "That activity is not registered.");
    if (!this.#ports.userOwnsActor(user.id, actorUuid)) throw new DomainError("not-permitted", "You do not own that actor.");
    if (!this.#members(rosterKey).includes(actorUuid)) {
      throw new DomainError("not-a-member", "That actor is not a member of this roster.");
    }
    const load = this.#ports.store.load();
    // With unreadable or newer stored state nobody can review a request, so do not create one.
    if (!load.writable) throw new DomainError(`store-${load.status}`, "Activity data cannot be read right now.");
    const current = currentAssignment(load.state, rosterKey, actorUuid, laneOf(definition));
    const payload: ProposalPayload = {
      schema: PROPOSAL_SCHEMA_VERSION,
      id: this.#ports.newId(),
      mode: definition.mode,
      activityId: definition.id,
      baseAssignmentId: current?.id ?? null,
      baseRevision: current?.revision ?? null,
      note: "",
      createdWorldTime: this.#ports.worldTime(),
    };
    await this.#ports.writeProposal(actorUuid, payload);
    return payload.id;
  }

  async withdraw(actorUuid: string, mode: ActivityMode): Promise<void> {
    const user = this.#ports.user();
    if (!user.isGM && !this.#ports.userOwnsActor(user.id, actorUuid)) {
      throw new DomainError("not-permitted", "You do not own that actor.");
    }
    await this.#ports.clearProposal(actorUuid, mode);
  }

  /* ---------------------------------------- Downtime calendar ---------------------------------------- */

  /** Activities the calendar can run in this world. */
  calendarActivities(): string[] {
    return Object.keys(CALENDAR_BEHAVIORS).filter((id) => this.#ports.registry.get(id) && this.#planners.has(id));
  }

  plan(rosterKey: string): DowntimePlan | null {
    const plans = this.#ports.store.load().state.plans;
    return Object.hasOwn(plans, rosterKey) ? (plans[rosterKey] ?? null) : null;
  }

  /** Starts a calendar of `days` days for a roster, granting the days to every member. */
  async createPlan(rosterKey: string, days: number): Promise<void> {
    this.#requireGM();
    const memberUuids = this.#members(rosterKey);
    const ctx = this.#context();
    await this.#ports.store.apply((state) => createPlan(state, { rosterKey, memberUuids, days }, ctx));
  }

  async cancelPlan(rosterKey: string): Promise<void> {
    this.#requireGM();
    const ctx = this.#context();
    await this.#ports.store.apply((state) => cancelPlan(state, { rosterKey }, ctx));
  }

  /**
   * Adds a task to a character's calendar. `inputs` and `targetUuids` come from the activity's
   * parseInputs. Requirement problems need a reason, as when assigning.
   */
  async addPlanTask(
    rosterKey: string,
    actorUuid: string,
    activityId: string,
    task: { inputs: Record<string, unknown>; targetUuids: readonly string[]; overrideReason?: string | null; days?: readonly number[] },
  ): Promise<string | null> {
    this.#requireGM();
    if (!this.#members(rosterKey).includes(actorUuid)) throw new DomainError("not-a-member", "That actor is not a member of this roster.");
    const check = await this.eligibility(activityId, actorUuid, task.targetUuids, task.inputs);
    if (check.problems.length > 0 && !task.overrideReason?.trim()) throw new DomainError("not-eligible", check.problems.join("; "));
    const ctx = this.#context();
    let taskId: string | null = null;
    await this.#ports.store.apply((state) => {
      const result = addPlanTask(
        state,
        { rosterKey, actorUuid, activityId, inputs: task.inputs, targetUuids: task.targetUuids, overrideReason: task.overrideReason ?? null, days: task.days, allowed: new Set(this.calendarActivities()) },
        ctx,
      );
      taskId = result.taskId;
      return result;
    });
    return taskId;
  }

  async setPlanDays(rosterKey: string, actorUuid: string, days: readonly number[], taskId: string | null): Promise<void> {
    this.#requireGM();
    const ctx = this.#context();
    await this.#ports.store.apply((state) => setPlanDays(state, { rosterKey, actorUuid, days, taskId }, ctx));
  }

  async removePlanTask(rosterKey: string, actorUuid: string, taskId: string): Promise<void> {
    this.#requireGM();
    const ctx = this.#context();
    await this.#ports.store.apply((state) => removePlanTask(state, { rosterKey, actorUuid, taskId }, ctx));
  }

  async #runnerInput(plan: DowntimePlan): Promise<RunnerInput> {
    const readings = this.#port("readings");
    const actors: Record<string, ActorReading | null> = {};
    const targets: Record<string, (ActorReading | ItemReading | null)[]> = {};
    for (const [actorUuid, row] of Object.entries(plan.rows)) {
      actors[actorUuid] = readings.actor(actorUuid);
      for (const task of Object.values(row.tasks)) targets[`${actorUuid}|${task.id}`] = await this.#targets(task.targetUuids);
    }
    return {
      plan,
      definitions: (id) => this.#ports.registry.get(id),
      planners: this.#planners,
      actors,
      targets,
      worldTime: this.#ports.worldTime(),
      companions: this.companions(),
      label: (id) => this.#ports.activityLabel?.(id) ?? id,
    };
  }

  /** Fixes the planned days and lists every check they need, with suggested statistics and DCs. */
  async beginPlanChecks(rosterKey: string): Promise<void> {
    this.#requireGM();
    const plan = this.plan(rosterKey);
    if (!plan) throw new DomainError("no-plan", "This party has no downtime calendar.");
    const needs = checksNeeded(await this.#runnerInput(plan), plan.ranDays);
    // Checks made as the days come: only those the first day needs now; the rest when their day comes.
    const asNeeded = this.#ports.checkTiming?.() === "as-needed";
    const checks = (asNeeded ? needs.filter((n) => n.neededOn === plan.ranDays) : needs).map(specOf);
    const ctx = this.#context();
    await this.#ports.store.apply((state) => beginPlanChecks(state, { rosterKey, checks }, ctx));
  }

  /**
   * Lists checks the calendar has come to need and does not have yet: those the next day to run
   * needs (checks made as the days come), or every missing one (all before the run). Returns how
   * many were added. Run after each part of a calendar runs, and before working out the next.
   */
  async gatherDueChecks(rosterKey: string): Promise<number> {
    this.#requireGM();
    const plan = this.plan(rosterKey);
    if (!plan || plan.status !== "checks") return 0;
    const listed = Object.values(plan.checks);
    const missing = checksNeeded(await this.#runnerInput(plan), plan.ranDays).filter(
      (n) => !listed.some((c) => c.actorUuid === n.actorUuid && c.taskId === n.taskId && c.day === n.day),
    );
    if (missing.length === 0) return 0;
    const first = Math.min(...missing.map((n) => n.neededOn));
    const asNeeded = this.#ports.checkTiming?.() === "as-needed";
    const due = asNeeded ? missing.filter((n) => n.neededOn === first) : missing;
    // Days that need nothing new can run first.
    if (asNeeded && first > plan.ranDays) return 0;
    const ctx = this.#context();
    await this.#ports.store.apply((state) => addPlanChecks(state, { rosterKey, checks: due.map(specOf) }, ctx));
    return due.length;
  }

  async reopenPlan(rosterKey: string): Promise<void> {
    this.#requireGM();
    const ctx = this.#context();
    await this.#ports.store.apply((state) => reopenPlan(state, { rosterKey }, ctx));
  }

  async editPlanCheck(rosterKey: string, checkId: string, statistic: string, dc: number | null): Promise<void> {
    this.#requireGM();
    const ctx = this.#context();
    await this.#ports.store.apply((state) => editPlanCheck(state, { rosterKey, checkId, statistic, dc }, ctx));
  }

  #planCheck(rosterKey: string, checkId: string): PlanCheck {
    const check = this.plan(rosterKey)?.checks[checkId];
    if (!check) throw new DomainError("unknown-check", "That check is not on the calendar.");
    return check;
  }

  #resources(actorUuid: string): Record<string, number> {
    const port = this.#ports.resources;
    const values: Record<string, number> = {};
    for (const resource of ["hero-points", "mythic-points"]) {
      const value = port?.value(actorUuid, resource);
      if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) values[resource] = value;
    }
    return values;
  }

  /** The GM enters a check's result by hand (a physical die, a ruling). */
  async enterPlanCheck(rosterKey: string, checkId: string, degree: Degree): Promise<void> {
    this.#requireGM();
    if (!isDegree(degree)) throw new DomainError("invalid-outcome", "Choose a degree of success.");
    const check = this.#planCheck(rosterKey, checkId);
    const ctx = this.#context();
    await this.#ports.store.apply((state) =>
      recordPlanCheck(
        state,
        { rosterKey, checkId, result: { total: null, natural: null, degree, rolledBy: "GM", method: "manual", resources: this.#resources(check.actorUuid), reroll: null } },
        ctx,
      ),
    );
  }

  /** Rolls a calendar check with the system's roller on this GM's client; the card is public. */
  async rollPlanCheck(rosterKey: string, checkId: string, label: string): Promise<void> {
    this.#requireGM();
    const check = this.#planCheck(rosterKey, checkId);
    if (check.result) return;
    if (check.dc === null) throw new DomainError("invalid-dc", "Set the DC first.");
    const task = this.plan(rosterKey)?.rows[check.actorUuid]?.tasks[check.taskId];
    const slug = task?.activityId.split(".")[1];
    const result = await this.#port("checks").roll({
      actorUuid: check.actorUuid,
      statistic: check.statistic,
      dc: check.dc,
      secret: false,
      label,
      rollOptions: [...(slug ? [`action:${slug}`] : []), requestOption(checkId)],
    });
    if (!isDegree(result.degree)) throw new DomainError("invalid-outcome", "The roll has no degree of success.");
    const ctx = this.#context();
    await this.#ports.store.apply((state) =>
      recordPlanCheck(
        state,
        {
          rosterKey,
          checkId,
          result: { total: result.total, natural: result.natural, degree: result.degree as Degree, rolledBy: "GM", method: "rolled", resources: this.#resources(check.actorUuid), reroll: null },
        },
        ctx,
      ),
    );
  }

  /**
   * Looks at a chat message for the answer to a calendar check: a player's roll from the check
   * request, or the system's reroll of a check's card (a Hero Point, say). Run by the single active
   * GM. The same checks as for any requested roll apply (see matchCheckResult, matchReroll).
   */
  async notePlanRoll(reading: CheckMessageReading): Promise<boolean> {
    const user = this.#ports.user();
    if (!user.isGM || !user.isActiveGM || !this.#ports.store.canWrite) return false;
    const marker = reading.options.find((o) => o.startsWith(REQUEST_OPTION_PREFIX));
    if (!marker) return false;
    const checkId = marker.slice(REQUEST_OPTION_PREFIX.length);
    const plans = this.#ports.store.load().state.plans;
    const plan = Object.values(plans).find((p) => p.status === "checks" && Object.hasOwn(p.checks, checkId));
    const check = plan?.checks[checkId];
    if (!plan || !check) return false;
    const expected = { requestId: checkId, actorUuid: check.actorUuid, statistic: check.statistic, dc: check.dc, secret: false };
    const previous = check.result;
    // Once a check has its result, only a reroll of its card can change it; anything else is the
    // same roll seen again (the GM's own card), not news.
    if (previous && !reading.options.includes(REROLL_OPTION)) return false;
    const match = previous
      ? previous.reroll === null
        ? matchReroll(reading, expected, (resource) => {
            const before = previous.resources[resource];
            const now = this.#ports.resources?.value(check.actorUuid, resource);
            return typeof before === "number" && typeof now === "number" && now < before;
          })
        : null
      : matchCheckResult(reading, expected);
    if (!match) return false;
    if (!match.ok) throw new DomainError("roll-refused", match.reason);
    if (!isDegree(match.check.degree)) throw new DomainError("roll-refused", "no-degree");
    const result: PlanCheckResult = {
      total: match.check.total,
      natural: match.check.natural,
      degree: match.check.degree,
      rolledBy: previous ? previous.rolledBy : match.rolledBy,
      method: "rolled",
      resources: previous ? previous.resources : this.#resources(check.actorUuid),
      reroll: match.check.reroll ? (match.check.reroll.resource ?? "plain") : null,
    };
    const ctx = this.#context();
    await this.#ports.store.apply((state) => recordPlanCheck(state, { rosterKey: plan.rosterKey, checkId, result, reroll: previous !== null }, ctx));
    return true;
  }

  /** Works out what running the calendar would change. Changes nothing. */
  async previewPlanRun(rosterKey: string): Promise<PlanRunPreview> {
    this.#requireGM();
    const plan = this.plan(rosterKey);
    if (!plan) throw new DomainError("no-plan", "This party has no downtime calendar.");
    if (plan.status !== "checks") throw new DomainError("plan-status", "Gather the checks first.");
    if (Object.values(plan.checks).some((c) => c.result === null)) throw new DomainError("checks-missing", "Some checks have no result yet.");
    const input = await this.#runnerInput(plan);
    // Run up to the first day that needs a check nobody has made yet; those days need no decision.
    const stop = firstDayNeedingCheck(checksNeeded(input, plan.ranDays), Object.values(plan.checks));
    const fromDay = plan.ranDays;
    const toDay = stop ?? plan.days;
    if (toDay <= fromDay) throw new DomainError("checks-missing", `Day ${fromDay + 1} needs its checks first.`);
    const result = runPlan(input, { fromDay, toDay });
    return { rosterKey, planId: plan.id, days: toDay - fromDay, fromDay, toDay, finishes: toDay === plan.days, worldTime: input.worldTime, ...result };
  }

  /** What each day from `fromDay` to `toDay` sounds like: one entry per character working that day. */
  async #planDayKinds(plan: DowntimePlan, fromDay: number, toDay: number): Promise<(WorkKind | null)[][]> {
    const byTask = new Map<string, WorkKind | null>();
    for (const [actorUuid, row] of Object.entries(plan.rows)) {
      for (const task of Object.values(row.tasks)) {
        const statistic = Object.values(plan.checks).find((c) => c.actorUuid === actorUuid && c.taskId === task.id)?.statistic ?? null;
        byTask.set(`${actorUuid}|${task.id}`, await this.#workKind(task.activityId, task.targetUuids, statistic));
      }
    }
    return Array.from({ length: toDay - fromDay }, (_, i) =>
      Object.entries(plan.rows).flatMap(([actorUuid, row]) => {
        const taskId = row.days[fromDay + i];
        return taskId ? [byTask.get(`${actorUuid}|${taskId}`) ?? null] : [];
      }),
    );
  }

  /**
   * Runs the previewed days of the calendar: records them, spends the days, makes the changes one
   * step at a time, optionally moves the world clock on day by day (with work sounds), then posts
   * each character's summary to chat. If the calendar is not finished, the checks its next day
   * needs are listed.
   */
  async applyPlanRun(preview: PlanRunPreview, options: { advanceClock: boolean }): Promise<string[]> {
    this.#requireGM();
    if (preview.worldTime !== this.#ports.worldTime()) throw new DomainError("clock-moved", "The world clock changed since this was previewed.");
    if (options.advanceClock) {
      this.#port("clock");
      assertAdvance(preview.days * SECONDS_PER_DAY);
    }
    const before = this.plan(preview.rosterKey);
    const kinds = options.advanceClock && before ? await this.#planDayKinds(before, preview.fromDay, preview.toDay) : [];
    const ctx = this.#context();
    let byActor: Record<string, string[]> = {};
    await this.#ports.store.apply((state) => {
      const result = completePlanRun(
        state,
        { rosterKey: preview.rosterKey, planId: preview.planId, actors: preview.actors, fromDay: preview.fromDay, toDay: preview.toDay },
        ctx,
      );
      byActor = result.operationIds;
      return result;
    });
    const all = Object.values(byActor).flat();
    for (const id of all) await this.continueOperation(id);
    // Cost of living after the run's income; Subsist days cost nothing.
    const lived = before
      ? Object.entries(before.rows).map(([actorUuid, row]) => ({
          actorUuid,
          days: preview.days,
          freeDays: row.days.slice(preview.fromDay, preview.toDay).filter((taskId) => taskId !== null && SUBSIST_ACTIVITIES.has(row.tasks[taskId]?.activityId ?? "")).length,
        }))
      : [];
    const events = await this.#liveDays(preview.rosterKey, lived, this.#ports.activityLabel?.("calendar") ?? "Downtime calendar");
    if (options.advanceClock) await this.#advanceDays(preview.worldTime, preview.days, kinds);
    for (const actor of preview.actors) {
      await this.#postCard(actor.actorUuid, null, this.#ports.activityLabel?.("calendar") ?? "Downtime", [...actor.lines, ...this.#stepLines(byActor[actor.actorUuid] ?? [])]);
    }
    await this.#drawEvents(events);
    if (!preview.finishes) await this.gatherDueChecks(preview.rosterKey);
    return all;
  }

  /* ---------------------------------------- Calendar: players ---------------------------------------- */

  /**
   * A player proposes their own character's days. Written onto the actor (ownership enforced by
   * the server); the GM accepts or rejects it. Task inputs are raw form values, validated by the
   * GM's client on acceptance.
   */
  async proposePlan(rosterKey: string, actorUuid: string, days: readonly (string | null)[], tasks: Record<string, { activityId: string; values: Record<string, unknown> }>): Promise<void> {
    const user = this.#ports.user();
    if (!this.#ports.userOwnsActor(user.id, actorUuid)) throw new DomainError("not-permitted", "You do not own that actor.");
    const plan = this.plan(rosterKey);
    if (!plan || plan.status !== "planning") throw new DomainError("plan-status", "The calendar is not open for planning.");
    if (!plan.rows[actorUuid]) throw new DomainError("not-a-member", "That character is not on this calendar.");
    const payload: CalendarProposal = {
      schema: CALENDAR_PROPOSAL_SCHEMA,
      id: this.#ports.newId(),
      planId: plan.id,
      days: [...days],
      tasks: structuredClone(tasks),
      createdWorldTime: this.#ports.worldTime(),
    };
    const port = this.#port("calendarProposals");
    await port.write(actorUuid, payload);
  }

  async withdrawPlanProposal(actorUuid: string): Promise<void> {
    const user = this.#ports.user();
    if (!user.isGM && !this.#ports.userOwnsActor(user.id, actorUuid)) throw new DomainError("not-permitted", "You do not own that actor.");
    await this.#port("calendarProposals").clear(actorUuid);
  }

  /** Pending calendar proposals for a roster's members, parsed (or with the reason they cannot be used). */
  planProposals(rosterKey: string): CalendarProposalView[] {
    const plan = this.plan(rosterKey);
    const port = this.#ports.calendarProposals;
    if (!plan || !port) return [];
    return port.read(Object.keys(plan.rows)).map((p) => {
      const parsed = parseCalendarProposal(p.raw, plan, new Set(this.calendarActivities()));
      return { actorUuid: p.actorUuid, attestedUserId: p.attestedUserId, ...parsed };
    });
  }

  /** Accepts a player's proposed days for their character. Requirement problems need a reason. */
  async acceptPlanProposal(rosterKey: string, actorUuid: string, overrideReason?: string): Promise<void> {
    this.#requireGM();
    const proposal = this.planProposals(rosterKey).find((p) => p.actorUuid === actorUuid);
    if (!proposal) throw new DomainError("missing-proposal", "That proposal is no longer pending.");
    if (!proposal.ok) throw new DomainError("invalid-proposal", proposal.problem);
    const userId = proposal.attestedUserId && this.#ports.userOwnsActor(proposal.attestedUserId, actorUuid) ? proposal.attestedUserId : null;
    const newTasks: Record<string, { activityId: string; inputs: Record<string, unknown>; targetUuids: string[]; overrideReason: string | null }> = {};
    const problems: string[] = [];
    for (const [key, task] of Object.entries(proposal.proposal.tasks)) {
      const parsed = this.parseInputs(task.activityId, actorUuid, task.values);
      if (parsed.problems.length > 0) throw new DomainError("invalid-inputs", parsed.problems.join(" "));
      const check = await this.eligibility(task.activityId, actorUuid, parsed.targetUuids, parsed.inputs);
      problems.push(...check.problems);
      newTasks[key] = { activityId: task.activityId, inputs: parsed.inputs, targetUuids: parsed.targetUuids, overrideReason: overrideReason?.trim() || null };
    }
    if (problems.length > 0 && !overrideReason?.trim()) throw new DomainError("not-eligible", problems.join("; "));
    const ctx = this.#context();
    await this.#ports.store.apply((state) =>
      replacePlanRow(state, { rosterKey, actorUuid, newTasks, days: proposal.proposal.days, allowed: new Set(this.calendarActivities()), originUserId: userId }, ctx),
    );
    await this.#port("calendarProposals").clear(actorUuid);
    // Tell the player: their window only says "waiting" until the GM acts.
    const row = this.plan(rosterKey)?.rows[actorUuid];
    const label = (taskId: string | null): string => {
      const task = taskId ? row?.tasks[taskId] : undefined;
      return task ? (this.#ports.activityLabel?.(task.activityId) ?? task.activityId) : "free";
    };
    const runs: string[] = [];
    (row?.days ?? []).forEach((taskId, day, days) => {
      if (day > 0 && days[day - 1] === taskId) return;
      let end = day;
      while (end + 1 < days.length && days[end + 1] === taskId) end += 1;
      runs.push(`${end > day ? `days ${day + 1}–${end + 1}` : `day ${day + 1}`} ${label(taskId)}`);
    });
    await this.#postCard(actorUuid, null, this.#ports.activityLabel?.("calendar") ?? "Downtime calendar", [`The GM accepted the plan: ${runs.join("; ")}.`]);
  }

  async rejectPlanProposal(rosterKey: string, actorUuid: string): Promise<void> {
    this.#requireGM();
    void rosterKey;
    const pending = this.#port("calendarProposals").read([actorUuid]).length > 0;
    await this.#port("calendarProposals").clear(actorUuid);
    if (pending) {
      await this.#postCard(actorUuid, null, this.#ports.activityLabel?.("calendar") ?? "Downtime calendar", ["The GM did not accept the plan. Change it and send it again, or talk to your GM."]);
    }
  }

  /* ---------------------------------------- Chat cards ---------------------------------------- */

  /** What each step of some operations came to, for a chat card. */
  #stepLines(operationIds: readonly string[]): string[] {
    const operations = this.#ports.store.load().state.operations;
    return operationIds.flatMap((id) =>
      (operations[id]?.steps ?? []).map((step) => {
        if (step.status === "done") return `✓ ${step.label}`;
        if (step.status === "skipped") return `Skipped: ${step.label}`;
        if (step.kind === "manual") return `GM to do: ${step.label}`;
        if (step.status === "pending") return `Waiting: ${step.label}`;
        return `Not done yet, the GM is checking: ${step.label}`;
      }),
    );
  }

  /** Posts a result card to the character's owners and the GMs. Never fails the change it reports. */
  async #postCard(actorUuid: string, activityId: string | null, title: string, lines: readonly string[]): Promise<void> {
    try {
      await this.#ports.cards?.post({ actorUuid, activityId, title, lines: lines.filter(Boolean) });
    } catch (error) {
      this.#ports.logError?.("Could not post the result to chat.", error);
    }
  }

  /* ---------------------------------------- GM: rosters ---------------------------------------- */

  async createRoster(name: string, actorUuids: readonly string[]): Promise<string | null> {
    this.#requireGM();
    const ctx = this.#context();
    const result = await this.#ports.store.apply((state) => createRoster(state, { name, actorUuids }, ctx));
    return result.rosterKey;
  }

  async updateRoster(rosterId: string, name: string, actorUuids: readonly string[]): Promise<void> {
    this.#requireGM();
    const ctx = this.#context();
    await this.#ports.store.apply((state) => updateRoster(state, { rosterId, name, actorUuids }, ctx));
  }

  async deleteRoster(rosterId: string): Promise<void> {
    this.#requireGM();
    const ctx = this.#context();
    await this.#ports.store.apply((state) => deleteRoster(state, { rosterId }, ctx));
  }

  /* ---------------------------------------- GM: recovery and notes ---------------------------------------- */

  async backUpAndReset(): Promise<void> {
    this.#requireGM();
    await this.#ports.store.backUpAndReset();
  }

  privateNotes(): Record<string, string> {
    return this.#ports.user().isGM ? this.#ports.notes.all() : {};
  }

  async setPrivateNote(assignmentId: string, note: string): Promise<void> {
    this.#requireGM();
    const keep = new Set<string>();
    for (const roster of Object.values(this.#ports.store.load().state.rosterStates)) {
      for (const id of Object.keys(roster.assignments)) keep.add(id);
    }
    await this.#ports.notes.set(assignmentId, note, keep);
  }
}

/** The custom project an assignment works on, if any. */
function projectFor(state: WorldState, assignment: Assignment): ProjectRecord | null {
  const id = assignment.inputs.projectId;
  return typeof id === "string" && Object.hasOwn(state.projects, id) ? state.projects[id]! : null;
}

/** A stand-in assignment for eligibility checks made before an activity is assigned. */
/** A check need without the day it is needed on, as the calendar stores it. */
function specOf({ neededOn: _neededOn, ...spec }: CheckNeed): CheckSpec {
  return spec;
}

function placeholderAssignment(activityId: string, actorUuid: string, targetUuids: readonly string[]): Assignment {
  return {
    id: "PLACEHOLDER00000",
    actorUuid,
    activityId,
    mode: "exploration",
    lane: "task",
    inputs: {},
    targetUuids: [...targetUuids],
    plannedStart: null,
    start: null,
    due: null,
    status: "proposed",
    revision: 0,
    originUserId: null,
    sourceRule: { publication: "", remaster: true, compendiumUuid: null },
    visibility: "public",
    operationId: null,
    note: "",
    createdWorldTime: 0,
    updatedWorldTime: 0,
    durationSeconds: null,
    remainingSeconds: null,
    suspendedBy: null,
    overrideReason: null,
    daysWorked: 0,
    job: {},
    outcome: null,
  };
}
