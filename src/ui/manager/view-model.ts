import { formatDuration, type Localize } from "../../domain/format.ts";
import { toPlayerHistory } from "../../domain/ledger.ts";
import type { LoadStatus } from "../../domain/migrations.ts";
import { nextClockEvent } from "../../domain/clock.ts";
import { budgetOf } from "../../domain/downtime.ts";
import { STANDARDS, type Standard } from "../../domain/living.ts";
import { formatMoney } from "../../domain/money.ts";
import { livingCost } from "../../rules/cost-of-living.ts";
import { currentAssignment, evaluateProposal, laneAssignments } from "../../domain/operations.ts";
import { operationsNeedingAttention } from "../../domain/resolution.ts";
import { isPlainObject } from "../../domain/validation.ts";
import type { PlannerAction } from "../../rules/planners.ts";
import { CUSTOM_PROJECT_ID } from "../../rules/project-planner.ts";
import { HISTORY_CATEGORIES, historyCategory, projectViews, templateRows, type HistoryCategory, type ProjectView, type TemplateRow } from "./project-view.ts";
import { formatCopper } from "../../rules/tables.ts";
import type { ActivityRegistry } from "../../domain/registry.ts";
import { allowedTransitions, isOccupying } from "../../domain/transitions.ts";
import type { ActivityDefinition, ActivityMode, Assignment, HistoryEntry, Lane, Operation, WorldState } from "../../domain/types.ts";
import { ACTIVITY_MODES } from "../../domain/types.ts";
import {
  canPropose,
  visibleMembers,
  visibleRosters,
  type ActorSnapshot,
  type PlayerVisibility,
  type RosterSnapshot,
  type Viewer,
} from "../../domain/visibility.ts";

/**
 * Builds everything the manager templates render. Pure: all live data arrives as snapshots and
 * all text through the injected `localize`, so the whole view can be unit-tested without Foundry.
 */

export interface SlotProposal {
  actorUuid: string;
  /** Flag slot the proposal was read from. */
  slot: ActivityMode;
  raw: unknown;
  attestedUserId: string | null;
}

export interface Capability {
  id: string;
  labelKey: string;
  available: boolean;
  detailKey: string;
  /** Values for the detail text's {placeholders}. */
  detailData?: Record<string, string>;
}

export interface ViewInput {
  /** Name of an item by UUID, for project rewards. */
  itemName?: (uuid: string) => string;
  state: WorldState;
  storeStatus: LoadStatus;
  storeProblem: string | null;
  /** True when this user is allowed to write world state and the store is in a writable condition. */
  canWrite: boolean;
  rosters: readonly RosterSnapshot[];
  selectedRosterKey: string | null;
  viewer: Viewer;
  policy: PlayerVisibility;
  registry: ActivityRegistry;
  proposals: readonly SlotProposal[];
  worldTime: number;
  capabilities: readonly Capability[];
  privateNotes: Readonly<Record<string, string>>;
  localize: Localize;
  userName: (userId: string) => string | null;
  /** Formats a wall-clock ISO timestamp for display. Display only; never game time. */
  formatTimestamp: (iso: string) => string;
  /** Whether this viewer may be shown the time of day. Follows the system's own setting for players. */
  showWorldClock: boolean;
  /** Time of day for a world time in seconds, as the system's own clock would show it. */
  formatWorldClock: (seconds: number) => string;
  /** Ongoing-work steps offered per assignment (GM only), already worked out by the planners. */
  plannerActions?: Readonly<Record<string, readonly PlannerAction[]>>;
  /** History category to show, or null for all. */
  historyFilter?: HistoryCategory | null;
  /** True where the encounter handoff's effects exist (pf2e only for now). */
  handoffSupported?: boolean;
  /** True when the downtime calendar can run at least one activity in this world. */
  calendarAvailable?: boolean;
  /** Players' downtime plans waiting for the GM, over all parties (GM only). */
  calendarPlans?: readonly { rosterKey: string; actorUuid: string; attestedUserId: string | null }[];
  /** The world's system, for its own cost-of-living table. Defaults to "pf2e". */
  systemId?: string;
  /** Downtime events: the world's roll tables, the chosen one, and days per event (GM only). */
  events?: { tables: readonly { uuid: string; name: string }[]; tableUuid: string | null; every: number };
}

/** A character's standard of living, on the downtime tab. */
export interface LivingView {
  canEdit: boolean;
  /** The current standard, or "Not tracked". */
  label: string;
  /** What it costs: "1 gp a week, 4 gp a month, 52 gp a year". Empty when not tracked. */
  cost: string;
  options: { value: string; label: string; selected: boolean }[];
}

/** The GM's downtime events controls. */
export interface EventsView {
  tables: { uuid: string; name: string; selected: boolean }[];
  hasTables: boolean;
  everyLabel: string;
  active: boolean;
}

export interface ActivityOption {
  id: string;
  label: string;
}

export interface ActivityOptionGroup {
  label: string;
  options: ActivityOption[];
}

export interface AssignmentView {
  id: string;
  revision: number;
  activityLabel: string;
  /** False when the activity is not registered (for example its providing module is disabled). */
  known: boolean;
  kindLabel: string;
  statusLabel: string;
  status: string;
  automationLabel: string;
  note: string;
  requestedByLabel: string | null;
  /** Fixed-duration activities only: time left by the world clock. Informational, never auto-resolves. */
  timeLabel: string | null;
  timeElapsed: boolean;
  prerequisites: string[];
  unsupportedFeats: string[];
  canPause: boolean;
  canResume: boolean;
  canComplete: boolean;
  canCancel: boolean;
  privateNote: string;
  lane: Lane;
  laneLabel: string;
  /** Public outcome text once resolved, or a check's public result. */
  outcomeLabel: string | null;
  /** True when the GM can resolve or roll for it now. */
  canResolve: boolean;
  resolveLabel: string;
  /** For a travel activity paused by a task. */
  suspendedLabel: string | null;
  overrideReason: string | null;
  /** For queued work: when it is planned to start. */
  startsLabel: string | null;
  /** True while changes for it are being applied or need reconciling. */
  operationPending: boolean;
  /** Planner steps offered as buttons. */
  actions: { id: string; label: string; needsCheck: boolean }[];
  /** Public summary of persisted job data (income per day, crafting progress). */
  jobLabel: string | null;
}

/** Public, human-readable summary of an assignment's job data. Never includes a DC. */
export function jobLabel(assignment: Assignment, localize: Localize): string | null {
  const job = assignment.job;
  if (!isPlainObject(job)) return null;
  const copper = (value: unknown): string => formatCopper(typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0);
  if (job.kind === "earn-income") {
    return localize(job.ended ? "PF2EAM.Job.incomeEnded" : "PF2EAM.Job.income", {
      daily: copper(job.dailyCopper),
      accrued: copper(job.accruedCopper),
      paid: copper(job.paidCopper),
    });
  }
  if (job.kind === "craft") {
    return localize("PF2EAM.Job.craft", {
      stage: localize(`PF2EAM.Job.craftStage.${String(job.stage)}`),
      remaining: copper(job.remainingCopper),
      days: String(assignment.daysWorked),
    });
  }
  return null;
}

export interface ProposalView {
  slot: ActivityMode;
  activityLabel: string;
  note: string;
  valid: boolean;
  problemLabel: string | null;
  /** Set when accepting replaces the character's current work (the GM is asked for a reason). */
  replacesLabel: string | null;
  replaces: boolean;
  proposedByLabel: string | null;
  canAccept: boolean;
  canReject: boolean;
  canWithdraw: boolean;
}

/**
 * "listed" is neutral: the sheet's activities are shown without a verdict, because the tracked
 * activity is not a travel activity and comparing the two would be meaningless.
 */
export type NativeSync = "in-sync" | "differs" | "native-only" | "none" | "unsupported" | "listed";

export interface NativeView {
  sync: NativeSync;
  syncLabel: string;
  activities: string[];
}

export interface MemberRow {
  actorUuid: string;
  name: string;
  img: string;
  current: AssignmentView | null;
  proposal: ProposalView | null;
  /** Only on the exploration tab. */
  native: NativeView | null;
  canAssign: boolean;
  canPropose: boolean;
  /** True when the row offers the activity picker (GM assigns, owner proposes). */
  canAct: boolean;
  selectLabel: string;
  /** The current assignment the next request must be based on; both "" when there is none. */
  baseAssignmentId: string;
  baseRevision: string;
  /** Current assignment per lane, as "id:revision" or "" — the picked activity's lane decides which applies. */
  bases: Record<Lane, string>;
  /** Everything the actor has in this mode: work in progress first, then queued work. */
  lanes: AssignmentView[];
  /** Downtime days for this actor, on the downtime tab. */
  budget: { granted: number; spent: number; remaining: number } | null;
  /** Standard of living, on the downtime tab: editable by the GM, shown to players when tracked. */
  living: LivingView | null;
}

export interface OrphanRow {
  assignmentId: string;
  revision: number;
  actorUuid: string;
  activityLabel: string;
  statusLabel: string;
  canCancel: boolean;
}

export interface StepView {
  id: string;
  label: string;
  status: string;
  statusLabel: string;
  error: string | null;
  canMarkDone: boolean;
  canSkip: boolean;
  canRetry: boolean;
}

export interface OperationView {
  id: string;
  summary: string;
  activityLabel: string;
  actorName: string;
  statusLabel: string;
  steps: StepView[];
  canContinue: boolean;
}

export interface ModeView {
  mode: ActivityMode;
  isExploration: boolean;
  groups: ActivityOptionGroup[];
  members: MemberRow[];
  orphans: OrphanRow[];
  hasMembers: boolean;
  actionLabel: string;
  canActOnAny: boolean;
}

export interface HistoryRow {
  id: string;
  worldTimeLabel: string;
  recordedLabel: string;
  kindLabel: string;
  actorName: string;
  activityLabel: string;
  statusLabel: string;
  resolutionLabel: string;
  detail: string;
  by: string;
  category: HistoryCategory;
}

export interface LibraryRow {
  id: string;
  label: string;
  modeLabel: string;
  kindLabel: string;
  durationLabel: string;
  automationLabel: string;
  secrecyLabel: string;
  source: string;
  remaster: boolean;
  houseRule: boolean;
  external: boolean;
  compendiumUuid: string | null;
  unsupportedFeats: string;
}

export interface ManagerView {
  isGM: boolean;
  canWrite: boolean;
  storeStatus: LoadStatus;
  storeProblem: string | null;
  showRecovery: boolean;
  readOnlyLabel: string | null;
  worldTime: number;
  showClock: boolean;
  /** GM clock controls. */
  canAdvance: boolean;
  /** GM encounter handoff button. */
  canHandoff: boolean;
  /** The downtime calendar has activities it can run in this world. */
  calendarAvailable: boolean;
  /** Players' downtime plans waiting for the GM. 0 for players. */
  calendarPending: number;
  /** Everything players have sent that waits for the GM, in every party and on every tab. Empty for players. */
  inbox: InboxItem[];
  /** Custom projects exist in this world (paid in the world's own currency). */
  projectsAvailable: boolean;
  /** Downtime events controls, GM only. */
  events: EventsView | null;
  nextEventLabel: string | null;
  /** Operations a GM must look at (interrupted, failed, manual steps). GM only. */
  attention: OperationView[];
  rosters: { key: string; name: string; selected: boolean }[];
  hasRosters: boolean;
  selectedRosterKey: string | null;
  selectedIsCustom: boolean;
  missingMembers: string[];
  modes: Record<ActivityMode, ModeView>;
  history: HistoryRow[];
  hasHistory: boolean;
  library: LibraryRow[];
  capabilities: { label: string; available: boolean; detail: string }[];
  /** Custom projects of the selected roster (house rules). */
  projects: ProjectView[];
  /** Project templates. GM only. */
  templates: TemplateRow[];
  historyFilters: { value: string; label: string; selected: boolean }[];
  historyTotal: number;
}

/** A localized string, or the fallback when the key has no translation. */
function localizeOr(localize: Localize, key: string, fallback: string): string {
  const text = localize(key);
  return text === key ? fallback : text;
}

function requestedByLabel(userId: string | null, input: ViewInput): string | null {
  const name = userId ? input.userName(userId) : null;
  return name ? input.localize("PF2EAM.History.requestedBy", { name }) : null;
}

/**
 * The history entries this viewer may see: everything for a GM; for a player, only entries about
 * rosters they belong to and, under the "owned" policy, only about actors they can see.
 */
export function visibleHistory(input: Pick<ViewInput, "state" | "viewer" | "rosters" | "policy">): HistoryEntry[] {
  const { state, viewer, policy } = input;
  if (viewer.isGM) return [...state.history];
  const visible = visibleRosters(viewer, input.rosters);
  let entries = toPlayerHistory(state.history, new Set(visible.map((r) => r.key)));
  if (policy === "owned") {
    const allowed = new Set(visible.flatMap((r) => visibleMembers(viewer, r, policy).map((m) => m.uuid)));
    entries = entries.filter((entry) => entry.actorUuid === null || allowed.has(entry.actorUuid));
  }
  return entries;
}

/** Time of day of a past world time, with how long before or after "now" when that is a day or more. */
function worldTimeLabel(seconds: number, input: ViewInput): string {
  if (!input.showWorldClock) return "";
  const clock = input.formatWorldClock(seconds);
  const delta = input.worldTime - seconds;
  if (Math.abs(delta) < 86400) return clock;
  const duration = formatDuration(Math.abs(delta), input.localize);
  return `${clock} (${input.localize(delta > 0 ? "PF2EAM.History.earlier" : "PF2EAM.History.later", { duration })})`;
}

function activityLabel(registry: ActivityRegistry, activityId: string | null, localize: Localize): string {
  if (!activityId) return "";
  const definition = registry.get(activityId);
  return definition ? localize(definition.labelKey) : localize("PF2EAM.UnknownActivity", { id: activityId });
}

function durationLabel(definition: ActivityDefinition, localize: Localize): string {
  switch (definition.duration.type) {
    case "continuous":
      return localize("PF2EAM.DurationPolicy.continuous");
    case "fixed":
      return formatDuration(definition.duration.seconds, localize);
    case "gm-set":
      return localize("PF2EAM.DurationPolicy.gmSet");
  }
}

function optionGroups(registry: ActivityRegistry, mode: ActivityMode, localize: Localize): ActivityOptionGroup[] {
  const groups = new Map<string, ActivityOption[]>();
  for (const definition of registry.byMode(mode)) {
    // Custom project work is assigned from the project itself, which supplies the project and phase.
    if (definition.id === CUSTOM_PROJECT_ID) continue;
    const label = localize(`PF2EAM.Kind.${definition.kind}`);
    const options = groups.get(label) ?? [];
    options.push({ id: definition.id, label: localize(definition.labelKey) });
    groups.set(label, options);
  }
  return [...groups.entries()].map(([label, options]) => ({
    label,
    options: options.sort((a, b) => a.label.localeCompare(b.label)),
  }));
}

function assignmentView(assignment: Assignment, input: ViewInput): AssignmentView {
  const { registry, localize, canWrite, viewer } = input;
  const definition = registry.get(assignment.activityId);
  const next = allowedTransitions(assignment.status);
  const mayChange = viewer.isGM && canWrite;
  const operation = assignment.operationId ? input.state.operations[assignment.operationId] : undefined;
  const busy = operation !== undefined && (operation.status === "applying" || operation.status === "failed-partial");
  // Travel and when-called-for activities get checks while they continue; everything else is resolved once.
  const keepsOpen = definition !== undefined && (definition.kind === "continuous" || definition.kind === "trigger");
  // An assisted downtime job (Earn Income, Craft) opens with a check that starts the work.
  const startsJob = definition?.automation === "assisted" && assignment.lane === "downtime" && Object.keys(assignment.job ?? {}).length === 0 && definition.resolution !== "no-check";
  const resolvable =
    definition !== undefined &&
    (keepsOpen
      ? assignment.status === "active" && definition.resolution !== "no-check"
      : assignment.status === "due" ||
        assignment.status === "needs-adjudication" ||
        // A timed task can also be resolved early; the resolve form then asks for a logged reason.
        assignment.status === "active");

  let timeLabel: string | null = null;
  let timeElapsed = false;
  if (assignment.due !== null && isOccupying(assignment.status)) {
    const remaining = assignment.due - input.worldTime;
    timeElapsed = remaining <= 0;
    timeLabel = timeElapsed
      ? localize("PF2EAM.Time.elapsed")
      : localize("PF2EAM.Time.remaining", { duration: formatDuration(remaining, localize) });
  }

  return {
    id: assignment.id,
    revision: assignment.revision,
    activityLabel: activityLabel(registry, assignment.activityId, localize),
    known: definition !== undefined,
    kindLabel: definition ? localize(`PF2EAM.Kind.${definition.kind}`) : "",
    statusLabel: localize(`PF2EAM.Status.${assignment.status}`),
    status: assignment.status,
    automationLabel: localize(`PF2EAM.Automation.${definition?.automation ?? "track-only"}`),
    note: assignment.note,
    requestedByLabel: requestedByLabel(assignment.originUserId, input),
    timeLabel,
    timeElapsed,
    // Assisted activities check their own requirements; only track-only ones need confirming by hand.
    prerequisites: definition?.automation === "track-only" ? (definition.prerequisiteKeys ?? []).map((key) => localize(key)) : [],
    unsupportedFeats: (definition?.feats ?? []).filter((f) => f.support === "not-implemented").map((f) => f.name),
    canPause: mayChange && !busy && next.includes("paused") && !assignment.suspendedBy,
    canResume: mayChange && !busy && assignment.status === "paused" && !assignment.suspendedBy,
    // A task with a timer is finished through Resolve, so a check and its effects are never skipped by accident.
    // Assisted activities finish through Resolve, which settles what they owe (pay, items, effects).
    canComplete: mayChange && !busy && next.includes("resolved") && !(assignment.lane === "task" && assignment.due !== null) && definition?.automation !== "assisted",
    canCancel: mayChange && !busy && next.includes("cancelled"),
    privateNote: viewer.isGM ? (input.privateNotes[assignment.id] ?? "") : "",
    lane: assignment.lane,
    laneLabel: localize(`PF2EAM.Lane.${assignment.lane}`),
    outcomeLabel: assignment.outcome ? outcomeLabel(assignment, input) : null,
    canResolve: mayChange && !busy && resolvable,
    resolveLabel: localize(keepsOpen || startsJob ? "PF2EAM.Action.rollCheck" : "PF2EAM.Action.resolve"),
    suspendedLabel: assignment.suspendedBy ? localize("PF2EAM.Lane.suspended") : null,
    overrideReason: assignment.overrideReason,
    startsLabel:
      assignment.status === "scheduled" && assignment.plannedStart !== null
        ? localize("PF2EAM.Time.startsIn", { duration: formatDuration(Math.max(0, assignment.plannedStart - input.worldTime), localize) })
        : null,
    operationPending: busy,
    actions: mayChange && !busy ? (input.plannerActions?.[assignment.id] ?? []).map((a) => ({ id: a.id, label: localize(a.labelKey), needsCheck: a.needsCheck })) : [],
    jobLabel: jobLabel(assignment, localize),
  };
}

function outcomeLabel(assignment: Assignment, input: ViewInput): string {
  const outcome = assignment.outcome!;
  const parts: string[] = [];
  if (outcome.secret) parts.push(input.localize("PF2EAM.Outcome.secret"));
  else if (outcome.degree !== null) parts.push(input.localize(`PF2EAM.Degree.${outcome.degree}`));
  else parts.push(input.localize(`PF2EAM.Resolution.${outcome.resolution}`));
  if (outcome.summary) parts.push(outcome.summary);
  return parts.join(" · ");
}

function proposalView(
  proposal: SlotProposal,
  roster: RosterSnapshot,
  member: ActorSnapshot,
  input: ViewInput,
): ProposalView {
  const { state, registry, localize, viewer, canWrite } = input;
  const evaluation = evaluateProposal(
    state,
    { rosterKey: roster.key, actorUuid: member.uuid, slot: proposal.slot, raw: proposal.raw, memberUuids: roster.memberUuids },
    registry,
  );
  const raw = proposal.raw as { activityId?: unknown; note?: unknown } | null;
  const rawActivityId = raw && typeof raw === "object" && typeof raw.activityId === "string" ? raw.activityId : null;
  const valid = evaluation.status === "valid";
  return {
    slot: proposal.slot,
    activityLabel: valid
      ? activityLabel(registry, evaluation.proposal.activityId, localize)
      : rawActivityId && registry.has(rawActivityId)
        ? activityLabel(registry, rawActivityId, localize)
        : localize("PF2EAM.Proposal.unreadable"),
    note: valid ? evaluation.proposal.note : "",
    valid,
    problemLabel: valid ? null : localize(`PF2EAM.Rejection.${evaluation.code}`),
    replaces: valid && evaluation.replaces,
    replacesLabel: valid && evaluation.replaces ? localize("PF2EAM.Proposal.replaces") : null,
    proposedByLabel: requestedByLabel(proposal.attestedUserId, input),
    canAccept: viewer.isGM && canWrite && valid,
    canReject: viewer.isGM && canWrite,
    canWithdraw: canPropose(viewer, member),
  };
}

function nativeView(member: ActorSnapshot, current: Assignment | null, input: ViewInput): NativeView | null {
  const { registry, localize } = input;
  const label = (sync: NativeSync): string => localize(`PF2EAM.Native.${sync}`);
  if (member.nativeExploration === null) return { sync: "unsupported", syncLabel: label("unsupported"), activities: [] };
  const activities = member.nativeExploration.map((a) => a.name);
  const definition = current ? registry.get(current.activityId) : undefined;
  const expected = definition?.rules.compendiumUuid ?? null;
  let sync: NativeSync;
  if (!current) {
    sync = activities.length > 0 ? "native-only" : "none";
  } else if (definition?.kind !== "continuous") {
    // A timed task or project is not something the sheet's travel activity can agree or disagree with.
    if (activities.length === 0) return null;
    sync = "listed";
  } else if (expected && member.nativeExploration.some((a) => a.sourceUuid === expected)) {
    sync = "in-sync";
  } else {
    sync = "differs";
  }
  // "Differs" with nothing listed reads as an error; say what is actually the case.
  const syncLabel = sync === "differs" && activities.length === 0 ? localize("PF2EAM.Native.differsEmpty") : label(sync);
  return { sync, syncLabel, activities };
}

function livingView(standard: Standard | null, canEdit: boolean, input: ViewInput): LivingView | null {
  if (!canEdit && standard === null) return null;
  const { localize } = input;
  const systemId = input.systemId ?? "pf2e";
  const cost = standard ? livingCost(systemId, standard) : null;
  return {
    canEdit,
    label: standard ? localize(`PF2EAM.Living.standard.${standard}`) : localize("PF2EAM.Living.none"),
    cost: cost
      ? cost.week === 0
        ? localize("PF2EAM.Living.free")
        : localize("PF2EAM.Living.cost", { week: formatMoney(cost.week), month: formatMoney(cost.month), year: formatMoney(cost.year) })
      : "",
    options: [
      { value: "", label: localize("PF2EAM.Living.none"), selected: standard === null },
      ...STANDARDS.map((s) => ({ value: s, label: localize(`PF2EAM.Living.standard.${s}`), selected: s === standard })),
    ],
  };
}

function eventsView(input: ViewInput): EventsView | null {
  if (!input.viewer.isGM || !input.canWrite || !input.events) return null;
  const { tables, tableUuid, every } = input.events;
  return {
    tables: tables.map((t) => ({ uuid: t.uuid, name: t.name, selected: t.uuid === tableUuid })),
    hasTables: tables.length > 0,
    everyLabel: input.localize(every === 7 ? "PF2EAM.Settings.eventsEvery.week" : every === 30 ? "PF2EAM.Settings.eventsEvery.month" : "PF2EAM.Settings.eventsEvery.off"),
    active: every > 0 && tableUuid !== null,
  };
}

function modeView(mode: ActivityMode, roster: RosterSnapshot | null, input: ViewInput): ModeView {
  const { state, viewer, policy, registry, localize, canWrite } = input;
  // Nobody can review a request while stored state is unreadable or from a newer version.
  const storeReadable = input.storeStatus !== "corrupt" && input.storeStatus !== "newer";
  const members: MemberRow[] = [];
  const orphans: OrphanRow[] = [];

  if (roster) {
    for (const member of visibleMembers(viewer, roster, policy)) {
      const modeLanes: Lane[] = mode === "exploration" ? ["task", "travel"] : ["downtime"];
      const inProgress = modeLanes.map((lane) => currentAssignment(state, roster.key, member.uuid, lane)).filter((a): a is Assignment => a !== null);
      const queued = modeLanes.flatMap((lane) => laneAssignments(state, roster.key, member.uuid, lane).filter((a) => a.status === "scheduled"));
      const current = inProgress[0] ?? null;
      const travel = currentAssignment(state, roster.key, member.uuid, "travel");
      const bases = Object.fromEntries(
        (["travel", "task", "downtime"] as const).map((lane) => {
          const a = currentAssignment(state, roster.key, member.uuid, lane);
          return [lane, a ? `${a.id}:${a.revision}` : ""];
        }),
      ) as Record<Lane, string>;
      const budget = mode === "downtime" ? budgetOf(state, roster.key, member.uuid) : null;
      const pending = input.proposals.find((p) => p.actorUuid === member.uuid && p.slot === mode) ?? null;
      const showProposal = pending !== null && (viewer.isGM || member.isOwner);
      members.push({
        actorUuid: member.uuid,
        name: member.name,
        img: member.img,
        current: current ? assignmentView(current, input) : null,
        proposal: showProposal ? proposalView(pending, roster, member, input) : null,
        native: mode === "exploration" ? nativeView(member, travel ?? current, input) : null,
        canAssign: viewer.isGM && canWrite,
        canPropose: storeReadable && canPropose(viewer, member),
        canAct: (viewer.isGM && canWrite) || (storeReadable && canPropose(viewer, member)),
        selectLabel: localize("PF2EAM.Action.chooseActivity", { name: member.name }),
        baseAssignmentId: current ? current.id : "",
        baseRevision: current ? String(current.revision) : "",
        bases,
        lanes: [...inProgress, ...queued].map((a) => assignmentView(a, input)),
        budget: budget ? { ...budget, remaining: budget.granted - budget.spent } : null,
        living: mode === "downtime" ? livingView(state.living[member.uuid]?.standard ?? null, viewer.isGM && canWrite, input) : null,
      });
    }

    // Assignments whose actor is no longer a resolvable member: shown to the GM so nothing is lost silently.
    if (viewer.isGM) {
      const resolvable = new Set(roster.members.map((m) => m.uuid));
      for (const assignment of Object.values(state.rosterStates[roster.key]?.assignments ?? {})) {
        if (assignment.mode !== mode || !isOccupying(assignment.status) || resolvable.has(assignment.actorUuid)) continue;
        orphans.push({
          assignmentId: assignment.id,
          revision: assignment.revision,
          actorUuid: assignment.actorUuid,
          activityLabel: activityLabel(registry, assignment.activityId, localize),
          statusLabel: localize(`PF2EAM.Status.${assignment.status}`),
          canCancel: canWrite && allowedTransitions(assignment.status).includes("cancelled"),
        });
      }
    }
  }

  return {
    mode,
    isExploration: mode === "exploration",
    groups: optionGroups(registry, mode, localize),
    members,
    orphans,
    hasMembers: members.length > 0,
    actionLabel: localize(viewer.isGM ? "PF2EAM.Action.assign" : "PF2EAM.Action.propose"),
    canActOnAny: members.some((m) => m.canAssign || m.canPropose),
  };
}

function historyRows(input: ViewInput): HistoryRow[] {
  const { registry, localize } = input;
  const entries = visibleHistory(input);
  const names = new Map<string, string>();
  for (const roster of input.rosters) for (const member of roster.members) names.set(member.uuid, member.name);

  return [...entries].reverse().map((entry) => {
    const status =
      entry.toStatus === null
        ? ""
        : entry.fromStatus === null
          ? localize(`PF2EAM.Status.${entry.toStatus}`)
          : `${localize(`PF2EAM.Status.${entry.fromStatus}`)} → ${localize(`PF2EAM.Status.${entry.toStatus}`)}`;
    const detailParts: string[] = [];
    if (entry.reasonCode && entry.kind === "proposal-rejected") detailParts.push(localize(`PF2EAM.Rejection.${entry.reasonCode}`));
    if (entry.note) detailParts.push(entry.note);
    const origin = requestedByLabel(entry.originUserId, input);
    const actor = entry.userId ? input.userName(entry.userId) : null;
    return {
      id: entry.id,
      worldTimeLabel: worldTimeLabel(entry.worldTime, input),
      recordedLabel: input.formatTimestamp(entry.recordedAt),
      kindLabel: localize(`PF2EAM.History.${entry.kind}`),
      actorName: entry.actorUuid
        ? (names.get(entry.actorUuid) ?? localize("PF2EAM.MissingActor", { uuid: entry.actorUuid }))
        : "",
      activityLabel: activityLabel(registry, entry.activityId, localize),
      statusLabel: status,
      resolutionLabel: entry.resolution ? localize(`PF2EAM.Resolution.${entry.resolution}`) : "",
      detail: detailParts.join(" · "),
      by: [origin, actor].filter(Boolean).join(" · "),
      category: historyCategory(entry.kind),
    };
  });
}

function libraryRows(input: ViewInput): LibraryRow[] {
  const { registry, localize } = input;
  return registry
    .all()
    .map((definition) => ({
      id: definition.id,
      label: localize(definition.labelKey),
      modeLabel: localize(`PF2EAM.Mode.${definition.mode}`),
      kindLabel: localize(`PF2EAM.Kind.${definition.kind}`),
      durationLabel: durationLabel(definition, localize),
      automationLabel: localize(`PF2EAM.Automation.${definition.automation}`),
      secrecyLabel: localize(`PF2EAM.Secrecy.${definition.secrecy}`),
      source: definition.rules.publication,
      // "Remaster" is a Pathfinder term. Starfinder sources carry the same flag but are not labelled so.
      remaster: definition.rules.remaster && definition.id.startsWith("pf2e."),
      houseRule: definition.houseRule,
      external: definition.origin === "external",
      compendiumUuid: definition.rules.compendiumUuid,
      unsupportedFeats: definition.feats
        .filter((f) => f.support === "not-implemented")
        .map((f) => f.name)
        .join(", "),
    }))
    .sort((a, b) => a.modeLabel.localeCompare(b.modeLabel) || a.label.localeCompare(b.label));
}

function operationViews(input: ViewInput): OperationView[] {
  const { state, localize, registry, canWrite } = input;
  if (!input.viewer.isGM) return [];
  const names = new Map<string, string>();
  for (const roster of input.rosters) for (const member of roster.members) names.set(member.uuid, member.name);
  return operationsNeedingAttention(state).map((op: Operation) => {
    const assignment = op.rosterKey && op.assignmentId ? state.rosterStates[op.rosterKey]?.assignments[op.assignmentId] : undefined;
    const steps = op.steps.map((step) => {
      const needsDecision = step.status === "failed" || step.status === "uncertain" || (step.kind === "manual" && step.status === "pending");
      return {
        id: step.id,
        label: step.label,
        status: step.status,
        statusLabel: localize(`PF2EAM.StepStatus.${step.status}`),
        error: step.error ? localizeOr(localize, `PF2EAM.StepError.${step.error}`, step.error) : null,
        canMarkDone: canWrite && needsDecision,
        canSkip: canWrite && needsDecision,
        canRetry: canWrite && needsDecision && step.kind !== "manual",
      };
    });
    return {
      id: op.id,
      summary: op.summary,
      activityLabel: assignment ? activityLabel(registry, assignment.activityId, localize) : "",
      actorName: assignment ? (names.get(assignment.actorUuid) ?? "") : "",
      statusLabel: localize(`PF2EAM.OperationStatus.${op.status}`),
      steps,
      canContinue: canWrite && op.status === "applying" && op.steps.some((st) => st.status === "pending" && st.kind !== "manual"),
    };
  });
}

function readOnlyLabel(input: ViewInput): string | null {
  const { storeStatus, viewer, canWrite, localize } = input;
  if (storeStatus === "corrupt") return localize("PF2EAM.Store.corrupt");
  if (storeStatus === "newer") return localize("PF2EAM.Store.newer");
  if (viewer.isGM && !canWrite) return localize("PF2EAM.Store.noPermission");
  return null;
}

/**
 * Something a player sent that waits for the GM: an activity request, or a downtime plan. Listed at
 * the top of the manager whatever party and tab are showing, so nothing waits unseen.
 */
export interface InboxItem {
  kind: "request" | "plan";
  rosterKey: string;
  actorUuid: string;
  /** Where to act on it: the tab for its mode, or the downtime calendar. */
  target: ActivityMode | "calendar";
  /** "Kyra: Craft", "Kyra: downtime plan". */
  label: string;
  /** The tab, who asked, the party, and anything wrong with it. */
  detail: string;
}

/** Every request and plan waiting for the GM, over all parties. A character in two rosters is listed once. */
export function inboxItems(input: ViewInput): InboxItem[] {
  if (!input.viewer.isGM) return [];
  const { localize } = input;
  const items: InboxItem[] = [];
  const seen = new Set<string>();
  const several = input.rosters.length > 1;
  for (const roster of input.rosters) {
    for (const member of roster.members) {
      for (const proposal of input.proposals) {
        const key = `${proposal.actorUuid}|${proposal.slot}`;
        if (proposal.actorUuid !== member.uuid || seen.has(key)) continue;
        seen.add(key);
        const view = proposalView(proposal, roster, member, input);
        items.push({
          kind: "request",
          rosterKey: roster.key,
          actorUuid: member.uuid,
          target: proposal.slot,
          label: `${member.name}: ${view.activityLabel}`,
          detail: [localize(`PF2EAM.Tab.${proposal.slot}`), view.proposedByLabel, several ? roster.name : null, view.problemLabel ?? view.replacesLabel].filter(Boolean).join(" · "),
        });
      }
      for (const plan of input.calendarPlans ?? []) {
        const key = `${plan.actorUuid}|calendar`;
        if (plan.rosterKey !== roster.key || plan.actorUuid !== member.uuid || seen.has(key)) continue;
        seen.add(key);
        items.push({
          kind: "plan",
          rosterKey: roster.key,
          actorUuid: member.uuid,
          target: "calendar",
          label: `${member.name}: ${localize("PF2EAM.Inbox.plan")}`,
          detail: [localize("PF2EAM.Calendar.title"), requestedByLabel(plan.attestedUserId, input), several ? roster.name : null].filter(Boolean).join(" · "),
        });
      }
    }
  }
  return items;
}

export function buildManagerView(input: ViewInput): ManagerView {
  const { viewer, localize } = input;
  const visible = visibleRosters(viewer, input.rosters);
  const selected = visible.find((r) => r.key === input.selectedRosterKey) ?? visible[0] ?? null;

  const modes = Object.fromEntries(ACTIVITY_MODES.map((mode) => [mode, modeView(mode, selected, input)])) as Record<
    ActivityMode,
    ModeView
  >;
  const allHistory = historyRows(input);
  const filter = input.historyFilter ?? null;
  const history = filter ? allHistory.filter((row) => row.category === filter) : allHistory;
  const names = new Map<string, string>();
  for (const roster of input.rosters) for (const member of roster.members) names.set(member.uuid, member.name);

  return {
    isGM: viewer.isGM,
    canWrite: input.canWrite,
    storeStatus: input.storeStatus,
    storeProblem: viewer.isGM ? input.storeProblem : null,
    showRecovery: viewer.isGM && input.storeStatus === "corrupt",
    readOnlyLabel: readOnlyLabel(input),
    worldTime: input.worldTime,
    showClock: input.showWorldClock,
    canAdvance: viewer.isGM && input.canWrite,
    canHandoff: viewer.isGM && input.canWrite && input.handoffSupported === true,
    calendarAvailable: input.calendarAvailable === true,
    calendarPending: input.viewer.isGM ? (input.calendarPlans?.length ?? 0) : 0,
    inbox: inboxItems(input),
    projectsAvailable: input.registry.has(CUSTOM_PROJECT_ID),
    events: eventsView(input),
    nextEventLabel: (() => {
      if (!viewer.isGM) return null;
      const next = nextClockEvent(input.state, input.worldTime);
      return next === null ? null : localize("PF2EAM.Clock.next", { duration: formatDuration(next - input.worldTime, localize) });
    })(),
    attention: operationViews(input),
    rosters: visible.map((r) => ({ key: r.key, name: r.name, selected: r.key === selected?.key })),
    hasRosters: visible.length > 0,
    selectedRosterKey: selected?.key ?? null,
    selectedIsCustom: selected?.type === "custom",
    missingMembers: viewer.isGM && selected ? [...selected.missingUuids] : [],
    modes,
    history,
    hasHistory: history.length > 0,
    library: viewer.isGM ? libraryRows(input) : [],
    capabilities: input.capabilities.map((c) => ({
      label: localize(c.labelKey),
      available: c.available,
      detail: localize(c.detailKey, c.detailData),
    })),
    projects: projectViews(input.state, selected?.key ?? null, names, { isGM: viewer.isGM, canWrite: input.canWrite, localize, itemName: input.itemName }),
    templates: viewer.isGM ? templateRows(input.state.projectTemplates) : [],
    historyFilters: [
      { value: "", label: localize("PF2EAM.History.filter.all"), selected: filter === null },
      ...HISTORY_CATEGORIES.map((c) => ({ value: c, label: localize(`PF2EAM.History.filter.${c}`), selected: filter === c })),
    ],
    historyTotal: allHistory.length,
  };
}
