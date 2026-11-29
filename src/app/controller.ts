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
import { cancelProjectInState, deleteTemplate, saveTemplates, startProject, type ProjectRecord, type StartProjectCommand } from "../domain/project-state.ts";
import { exportTemplates, importTemplates } from "../domain/project-io.ts";
import { EXAMPLE_PROJECT_TEMPLATES } from "../rules/project-templates.ts";
import { CUSTOM_PROJECT_ID } from "../rules/project-planner.ts";
import { NO_COMPANIONS, type Companions } from "../rules/planners.ts";
import { isDegree } from "../domain/validation.ts";
import { keepRoll, REROLL_OPTION, type RerollKeep } from "../rules/check-request.ts";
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
 *  - Checks are rolled on the GM's own client with the system's roller. A player's client never
 *    reports a roll result to the module.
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
  /** The core world clock. */
  clock?: { advance(seconds: number): Promise<void> };
  /** Performs one operation step on documents, idempotently. */
  executor?: { execute(operation: Operation, step: OperationStep, worldTime: number): Promise<StepOutcome> };
  /** GM-only store for secret check details. */
  secrets?: { save(record: SecretRecord): Promise<void> };
}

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
    const missing = EXAMPLE_PROJECT_TEMPLATES.filter((t) => !Object.hasOwn(existing, t.id)).map((t) => structuredClone(t));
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
    const rec = Object.hasOwn(this.#ports.store.load().state.projects, work.projectId) ? this.#ports.store.load().state.projects[work.projectId] : undefined;
    if (!rec) throw new DomainError("unknown-project", "That project no longer exists.");
    if (rec.project.rosterKey !== rosterKey) throw new DomainError("not-eligible", "That project belongs to another party.");
    return this.assign(rosterKey, actorUuid, CUSTOM_PROJECT_ID, base, { ...options, inputs: { ...work } });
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
    return { rewoundBy };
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
    if (advanceClock) await this.advanceClock(from, days * SECONDS_PER_DAY);
    return worked;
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
          projectCosts: plan.projectCosts,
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

  async acceptProposal(rosterKey: string, actorUuid: string, mode: ActivityMode): Promise<OperationResult> {
    this.#requireGM();
    const proposal = this.#findProposal(actorUuid, mode);
    const memberUuids = this.#members(rosterKey);
    const ctx = this.#context();
    const result = await this.#ports.store.apply((state) =>
      acceptProposal(
        state,
        { rosterKey, actorUuid, slot: mode, raw: proposal.raw, memberUuids, attestedUserId: this.#attested(proposal) },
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
        } else if (evaluation.status === "valid" && this.#ports.autoAccept()) {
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
