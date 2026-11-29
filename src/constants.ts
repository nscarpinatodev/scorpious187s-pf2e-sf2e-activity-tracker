/** Package ID. Must match `id` in module.json. */
export const MODULE_ID = "pf2e-activity-manager";

/**
 * The game systems this module supports, with the version each was audited against.
 * They share a codebase but are separate systems: data and rules are kept per system.
 */
export const SUPPORTED_SYSTEMS = {
  pf2e: { auditedVersion: "8.7.2", name: "PF2e" },
  sf2e: { auditedVersion: "1.7.2", name: "SF2e" },
} as const;
export type SupportedSystemId = keyof typeof SUPPORTED_SYSTEMS;

export function isSupportedSystem(id: string): id is SupportedSystemId {
  return Object.hasOwn(SUPPORTED_SYSTEMS, id);
}

/**
 * Versions the code was audited against (source inspection, not runtime testing).
 * See docs/COMPATIBILITY.md. These are used for warnings only; they never claim verification.
 */
export const AUDITED_FOUNDRY_GENERATION = 14;
export const AUDITED_FOUNDRY_BUILD = 371;

/** Version of the persisted world state schema. Bump together with a migration. */
export const STATE_SCHEMA_VERSION = 7;

/** Version of the proposal payload written to actor flags by players. */
export const PROPOSAL_SCHEMA_VERSION = 1;

/** Version of the public extension API. */
export const API_VERSION = 1;

export const SETTINGS = {
  /** World scope. Authoritative, player-readable state. Never store secrets here. */
  state: "state",
  /** World scope. Raw copies of state that failed validation, kept for recovery. */
  stateBackups: "stateBackups",
  /** World scope. Whether track-only player proposals are accepted without GM review. */
  autoAcceptTrackOnly: "autoAcceptTrackOnly",
  /** World scope. Which roster members a player can see. */
  playerVisibility: "playerVisibility",
  /** Client scope. GM-only notes. Local to one browser profile. */
  privateNotes: "privateNotes",
  /** Client scope. Secret check details. Never sent to the server; shared with other GMs by query only. */
  secretRecords: "secretRecords",
  /** World scope. Whether secret checks also post the system's own blind chat card. */
  secretChatCards: "secretChatCards",
  /** World scope. Whether the clock is moved with Calendaria's cinematic time skip, when Calendaria is active. */
  calendariaCinematic: "calendariaCinematic",
  /** World scope. When a downtime calendar's checks are made: all before the run, or as their days come. */
  calendarChecks: "calendarChecks",
  /** World scope. Work sounds while days pass: off, by the work done, or random. */
  workSounds: "workSounds",
  /** Client scope. Each user's own volume for work sounds. */
  workSoundVolume: "workSoundVolume",
  /** World scope. Optional folders of the GM's own clips, one per kind of work. */
  workSoundFolderWorkshop: "workSoundFolderWorkshop",
  workSoundFolderForge: "workSoundFolderForge",
  workSoundFolderAlchemy: "workSoundFolderAlchemy",
  workSoundFolderStudy: "workSoundFolderStudy",
  workSoundFolderPerformance: "workSoundFolderPerformance",
  workSoundFolderPiloting: "workSoundFolderPiloting",
  workSoundFolderCity: "workSoundFolderCity",
  workSoundCity: "workSoundCity",
  /**
   * World scope, hidden. The latest work-sound cue. A GM writes it; every client plays it on change,
   * at its own volume. Only GMs can write world settings, so no socket message is involved.
   */
  workSoundCue: "workSoundCue",
  eventsEvery: "downtimeEventsEvery",
  eventsTable: "downtimeEventsTable",
} as const;

/**
 * Flag keys on Actor documents holding a player's pending proposal, one slot per mode.
 * Flat keys (no dots) so `Document#setFlag` / `Document#unsetFlag` address them directly.
 */
export const PROPOSAL_FLAG_KEYS = {
  exploration: "proposal-exploration",
  downtime: "proposal-downtime",
} as const;

/** Flag key on Actor documents holding a player's proposed days on the party's downtime calendar. */
export const CALENDAR_PROPOSAL_FLAG = "proposal-calendar";

export const LIMITS = {
  /** Maximum history entries kept in world state. Older entries are dropped. */
  history: 200,
  /** Maximum processed proposal IDs remembered for duplicate suppression. */
  processedProposals: 300,
  /** Maximum finished (resolved or cancelled) assignments kept per roster. */
  finishedAssignmentsPerRoster: 40,
  /** Maximum length of a free-text note. */
  noteLength: 280,
  /** Maximum length of a custom roster name. */
  rosterNameLength: 60,
  /** Maximum raw state backups kept. */
  stateBackups: 3,
  /** Maximum finished (applied or cancelled) operations kept. Unfinished ones are never pruned. */
  finishedOperations: 60,
  /** Longest timed task the module accepts, in world seconds (one year). */
  maxTaskSeconds: 31_536_000,
  /** Most downtime days that can be granted or spent in one go. */
  maxDowntimeDays: 365,
  /** Longest single clock advance, in world seconds (one year). */
  maxAdvanceSeconds: 31_536_000,
  /** Maximum receipts kept on one document. */
  receiptsPerDocument: 50,
} as const;

/** World seconds in one downtime day. */
export const SECONDS_PER_DAY = 86_400;

export const TEMPLATES = {
  header: `modules/${MODULE_ID}/templates/manager/header.hbs`,
  tabs: `modules/${MODULE_ID}/templates/manager/tabs.hbs`,
  modeTab: `modules/${MODULE_ID}/templates/manager/mode-tab.hbs`,
  history: `modules/${MODULE_ID}/templates/manager/history.hbs`,
  library: `modules/${MODULE_ID}/templates/manager/library.hbs`,
  rosterDialog: `modules/${MODULE_ID}/templates/dialogs/roster.hbs`,
  noteDialog: `modules/${MODULE_ID}/templates/dialogs/note.hbs`,
  assignDialog: `modules/${MODULE_ID}/templates/dialogs/assign.hbs`,
  resolveDialog: `modules/${MODULE_ID}/templates/dialogs/resolve.hbs`,
  previewDialog: `modules/${MODULE_ID}/templates/dialogs/preview.hbs`,
  clockDialog: `modules/${MODULE_ID}/templates/dialogs/clock.hbs`,
  daysDialog: `modules/${MODULE_ID}/templates/dialogs/days.hbs`,
  handoffDialog: `modules/${MODULE_ID}/templates/dialogs/handoff.hbs`,
  calendar: `modules/${MODULE_ID}/templates/calendar/calendar.hbs`,
  templateEditor: `modules/${MODULE_ID}/templates/projects/template-editor.hbs`,
} as const;
