/**
 * Domain types. Pure data: nothing in this folder may touch Foundry or browser globals.
 */
import type { ProjectRecord } from "./project-state.ts";
import type { ProjectTemplate } from "./projects.ts";
import type { DowntimePlan } from "./plans.ts";
import type { LivingRecord } from "./living.ts";
import type { CrewWorker } from "./crews.ts";

export const ACTIVITY_MODES = ["exploration", "downtime"] as const;
export type ActivityMode = (typeof ACTIVITY_MODES)[number];

export const ACTIVITY_KINDS = ["continuous", "timed", "trigger", "project"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

/** How far the module is able to take an activity. `track-only` never rolls or changes documents. */
export const AUTOMATION_LEVELS = ["track-only", "assisted", "auto-apply"] as const;
export type AutomationLevel = (typeof AUTOMATION_LEVELS)[number];

/** How an activity's result is determined. Manual input and "no check" are distinct on purpose. */
export const RESOLUTION_VARIANTS = ["no-check", "manual", "rolled"] as const;
export type ResolutionVariant = (typeof RESOLUTION_VARIANTS)[number];

export type DurationPolicy =
  /** Ongoing until changed. No timer. */
  | { type: "continuous" }
  /** A fixed span of world time, in seconds. */
  | { type: "fixed"; seconds: number }
  /** Depends on context the GM supplies (pages of text, spell rank, job length...). */
  | { type: "gm-set" };

export const SECRECY_POLICIES = ["public", "secret", "gm-decides"] as const;
export type SecrecyPolicy = (typeof SECRECY_POLICIES)[number];

export const TARGET_CONSTRAINTS = ["none", "creature", "item", "gm-decides"] as const;
export type TargetConstraint = (typeof TARGET_CONSTRAINTS)[number];

/** Whether an actor may hold this activity alongside another in the same mode. */
export const OVERLAP_POLICIES = ["exclusive", "concurrent"] as const;
export type OverlapPolicy = (typeof OVERLAP_POLICIES)[number];

export interface RuleReference {
  /** Publication title as recorded on the system's compendium document. */
  publication: string;
  /** True when the system marks the source as Remaster. */
  remaster: boolean;
  /** Compendium document the entry was checked against, or null for module-defined entries. */
  compendiumUuid: string | null;
}

export const FEAT_SUPPORT = ["supported", "manual", "not-implemented"] as const;
export type FeatSupport = (typeof FEAT_SUPPORT)[number];

export interface FeatCapability {
  /** Feat name, for display only. Never used as an identifier in logic. */
  name: string;
  support: FeatSupport;
}

export interface ValidationIssue {
  code: string;
  severity: "error" | "warning";
}

export interface ActivityValidationInput {
  actorUuid: string;
  inputs: Readonly<Record<string, unknown>>;
  targetUuids: readonly string[];
}

/**
 * A proposed change to a document. Outcome planners return these; they never write documents.
 * No built-in activity produces effects yet; the shape exists so the registry contract is stable.
 */
export interface ProposedEffect {
  type: string;
  targetUuid: string;
  description: string;
  /** True when the system's own action already applied this change, so the module must not. */
  appliedNatively: boolean;
}

export interface OutcomePlan {
  effects: readonly ProposedEffect[];
  warnings: readonly string[];
  gmDecisions: readonly string[];
}

export interface ActivityDefinition {
  /** Stable identifier, `<namespace>.<slug>`. Never derived from a display name at runtime. */
  id: string;
  /** Localization key for the display name. */
  labelKey: string;
  mode: ActivityMode;
  kind: ActivityKind;
  duration: DurationPolicy;
  /** Statistic slugs taken from the system document's inline checks. Informational for now. */
  statistics: readonly string[];
  targets: TargetConstraint;
  /** Localization keys describing prerequisites the GM should confirm. */
  prerequisiteKeys: readonly string[];
  overlap: OverlapPolicy;
  feats: readonly FeatCapability[];
  secrecy: SecrecyPolicy;
  rules: RuleReference;
  /** The highest automation level the module actually implements for this activity. */
  automation: AutomationLevel;
  resolution: ResolutionVariant;
  /** True for anything that is not rules-as-written. Shown with an explicit label. */
  houseRule: boolean;
  /** "builtin" for definitions shipped with the module, "external" for API registrations. */
  origin: "builtin" | "external";
  /** Optional input validator. Must be pure. */
  validate?: (input: ActivityValidationInput) => readonly ValidationIssue[];
  /** Optional native roll preparation. Not implemented by any built-in activity yet. */
  prepareRoll?: (input: ActivityValidationInput) => unknown;
  /** Optional outcome planner. Must return proposals, never write documents. */
  planOutcome?: (input: ActivityValidationInput, result: unknown) => OutcomePlan;
}

/** The serializable part of a definition that is safe to hand to any user or module. */
export type ActivityDescriptor = Omit<ActivityDefinition, "validate" | "prepareRoll" | "planOutcome">;

export const ASSIGNMENT_STATUSES = [
  "proposed",
  "scheduled",
  "active",
  "paused",
  "due",
  "resolving",
  "resolved",
  "needs-adjudication",
  "failed-partial",
  "cancelled",
] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

/**
 * Where an assignment sits for its actor. An actor holds at most one unfinished assignment per lane.
 *  - travel: a continuous or when-called-for exploration activity. A new one replaces the old one.
 *  - task: a timed exploration task. Starting one suspends the actor's travel activity.
 *  - downtime: a downtime activity.
 */
export const LANES = ["travel", "task", "downtime"] as const;
export type Lane = (typeof LANES)[number];

/** Degree of success, as PF2e numbers it: 0 critical failure, 1 failure, 2 success, 3 critical success. */
export type Degree = 0 | 1 | 2 | 3;

/** The public record of how an assignment ended. Never holds secret details. */
export interface PublicOutcome {
  resolution: ResolutionVariant;
  /** Null when the check was secret, or when there was no check. */
  degree: Degree | null;
  /** True when the details are held only by GMs. */
  secret: boolean;
  /** Public, GM-approved text. */
  summary: string;
  operationId: string | null;
}

export interface Assignment {
  id: string;
  actorUuid: string;
  activityId: string;
  mode: ActivityMode;
  lane: Lane;
  /** Activity-specific inputs. Empty for track-only assignments. */
  inputs: Record<string, unknown>;
  targetUuids: string[];
  /** World time in seconds. Null when not scheduled against the clock. */
  plannedStart: number | null;
  start: number | null;
  due: number | null;
  status: AssignmentStatus;
  /** Incremented on every change to this assignment. Used to reject stale requests. */
  revision: number;
  /** User who asked for it, when the platform attested that identity; otherwise null. */
  originUserId: string | null;
  /** Rules source the assignment was created under. */
  sourceRule: RuleReference;
  /** All stored assignments are public: the world state is readable by every client. */
  visibility: "public";
  /** Operation currently working on this assignment, if any. */
  operationId: string | null;
  /** Public note. Never put secrets here. */
  note: string;
  createdWorldTime: number;
  updatedWorldTime: number;
  /** Length of a timed task in world seconds, when it has one. */
  durationSeconds: number | null;
  /** For a paused timed task: the world seconds that were left when it was paused. */
  remainingSeconds: number | null;
  /** For a paused travel activity: the task that suspended it. Resumed when that task ends. */
  suspendedBy: string | null;
  /** Reason the GM gave for overriding a conflict or a rule when this was created. Public. */
  overrideReason: string | null;
  /** Whole downtime days spent on this assignment so far. */
  daysWorked: number;
  /**
   * Activity-specific, persisted job data written by the activity's rules module (for example an
   * Earn Income job's degree and daily rate). Public. JSON values only.
   */
  job: Record<string, unknown>;
  outcome: PublicOutcome | null;
}

export interface CustomRoster {
  id: string;
  name: string;
  actorUuids: string[];
}

/** Downtime days granted to one actor, and how many were used. Whole days. */
export interface DowntimeBudget {
  granted: number;
  spent: number;
}

export interface RosterState {
  /** Party actor UUID, or `roster:<id>` for a GM-defined roster. */
  rosterKey: string;
  revision: number;
  assignments: Record<string, Assignment>;
  /** Keyed by actor UUID. */
  downtime: Record<string, DowntimeBudget>;
}

/** A rule-defined wait before an activity can be used again, e.g. Treat Wounds immunity on a patient. */
export interface Cooldown {
  /** `<activityId>|<targetUuid>` */
  key: string;
  activityId: string;
  targetUuid: string;
  /** World seconds. */
  start: number;
  expires: number;
  operationId: string | null;
}

export const OPERATION_STATUSES = ["applying", "applied", "failed-partial", "cancelled"] as const;
export type OperationStatus = (typeof OPERATION_STATUSES)[number];

export const STEP_STATUSES = ["pending", "done", "failed", "uncertain", "skipped"] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

/**
 * Every kind of document change the module can make. Each has an executor in the adapters that
 * either changes the document and stamps a receipt on it in the same update, or is idempotent.
 */
export const STEP_KINDS = [
  "set-actor-hp",
  "remove-condition",
  "set-focus",
  "set-item-hp",
  "add-coins",
  "remove-coins",
  "create-item",
  "remove-item",
  "apply-effect",
  "set-identified",
  "set-initiative-statistic",
  "advance-clock",
  "manual",
] as const;
export type StepKind = (typeof STEP_KINDS)[number];

export interface OperationStep {
  /** Unique within its operation. */
  id: string;
  kind: StepKind;
  /** Document the step changes, if any. */
  targetUuid: string | null;
  /** Public, human-readable description. */
  label: string;
  /** Inputs for the executor, including the expected prior value where the step is absolute. Public. */
  params: Record<string, unknown>;
  status: StepStatus;
  /** Machine-readable failure reason. */
  error: string | null;
  /** World time the step was completed or skipped. */
  completedAt: number | null;
}

/**
 * A durable record of a multi-step change. Written before the first mutation, updated after each
 * one, so an interrupted operation can be reconciled instead of replayed.
 */
export interface Operation {
  id: string;
  kind: string;
  rosterKey: string | null;
  assignmentId: string | null;
  status: OperationStatus;
  summary: string;
  steps: OperationStep[];
  /** True when completing the operation finishes its assignment; false for a check during ongoing work. */
  closesAssignment: boolean;
  userId: string | null;
  createdWorldTime: number;
  updatedWorldTime: number;
}

export const HISTORY_KINDS = [
  "assigned",
  "superseded",
  "status-changed",
  "cancelled",
  "proposal-accepted",
  "proposal-rejected",
  "roster-created",
  "roster-updated",
  "roster-deleted",
  "state-reset",
  "conflict-overridden",
  "suspended",
  "resumed",
  "scheduled",
  "became-active",
  "became-due",
  "clock-advanced",
  "clock-rewound",
  "downtime-granted",
  "downtime-spent",
  "resolved",
  "operation-step",
  "operation-reconciled",
  "cooldown-recorded",
  "check-recorded",
  "operation-cancelled",
  "template-saved",
  "template-deleted",
  "project-created",
  "project-cancelled",
  "project-progress",
  "project-completed",
  "plan-created",
  "plan-cancelled",
  "plan-run",
  "living-set",
  "living-charged",
  "downtime-event",
] as const;
export type HistoryKind = (typeof HISTORY_KINDS)[number];

export interface HistoryEntry {
  /** Operation ID. Stable and unique; replays of the same operation are suppressed. */
  id: string;
  kind: HistoryKind;
  /** World time in seconds when the operation was recorded. */
  worldTime: number;
  /** Wall-clock ISO timestamp, for display only. Never used as game time. */
  recordedAt: string;
  rosterKey: string | null;
  actorUuid: string | null;
  activityId: string | null;
  assignmentId: string | null;
  /** The GM whose client wrote the entry. */
  userId: string | null;
  /** The player who originated the request, when attested by the platform. */
  originUserId: string | null;
  fromStatus: AssignmentStatus | null;
  toStatus: AssignmentStatus | null;
  /** How the outcome was determined. */
  resolution: ResolutionVariant | null;
  /** Degree of success, only when the check was not secret. */
  degree: Degree | null;
  /** Machine-readable reason, e.g. a rejection code. */
  reasonCode: string | null;
  /** Public free text supplied by the GM. */
  note: string;
}

export interface WorldState {
  schemaVersion: number;
  /** Incremented on every write. */
  revision: number;
  rosters: Record<string, CustomRoster>;
  rosterStates: Record<string, RosterState>;
  /** Oldest first. Bounded by LIMITS.history. */
  history: HistoryEntry[];
  /** Proposal IDs that were already accepted or rejected. Bounded. */
  processedProposals: string[];
  /** Keyed by operation ID. Unfinished operations are never pruned. */
  operations: Record<string, Operation>;
  /** Keyed by cooldown key. Expired entries are pruned. */
  cooldowns: Record<string, Cooldown>;
  /** Last world time this state was reconciled against; used to notice external clock changes. */
  lastWorldTime: number | null;
  /** Custom project templates (house rules), keyed by template ID. Readable by every client. */
  projectTemplates: Record<string, ProjectTemplate>;
  /** Public custom projects, keyed by project ID, each with the template it was started from. */
  projects: Record<string, ProjectRecord>;
  /** Downtime calendars, keyed by roster key. Public. */
  plans: Record<string, DowntimePlan>;
  /** Each character's standard of living and days towards their next downtime event, by actor UUID. Public. */
  living: Record<string, LivingRecord>;
  /** NPCs working on projects in the background, by worker ID. Public. */
  crews: Record<string, CrewWorker>;
}

/** What a player writes onto an actor they own. Untrusted until validated. */
export interface ProposalPayload {
  schema: number;
  id: string;
  mode: ActivityMode;
  activityId: string;
  /**
   * The actor's current assignment in this mode as the player saw it: its ID and revision, or
   * both null when there was none. Both are needed: a replacement assignment starts again at
   * revision 0, so a revision alone cannot tell "unchanged" from "replaced".
   */
  baseAssignmentId: string | null;
  baseRevision: number | null;
  note: string;
  createdWorldTime: number;
}

/** A proposal read from an actor, with what the platform told us about it. */
export interface PendingProposal {
  actorUuid: string;
  /** Raw, unvalidated flag contents. */
  raw: unknown;
  /** User ID attested by the server for the write, if this client observed the update. */
  attestedUserId: string | null;
}

/** Context every state-changing operation needs. Supplied by adapters, never by clients. */
export interface OperationContext {
  operationId: string;
  worldTime: number;
  recordedAt: string;
  /** The user whose client performs the write. */
  userId: string | null;
  /** Produces a fresh 16-character ID for new records. Injected so operations stay deterministic in tests. */
  newId: () => string;
}

export class DomainError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "DomainError";
  }
}
