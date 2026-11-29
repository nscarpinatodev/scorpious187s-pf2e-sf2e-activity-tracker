import type { PrivateNotesIO, StateIO } from "./adapters/storage.ts";
import { MODULE_ID, SETTINGS } from "./constants.ts";
import { PLAYER_VISIBILITY, type PlayerVisibility } from "./domain/visibility.ts";
import { SOUND_MODES, type SoundMode, type SoundSet } from "./rules/work-sounds.ts";

export const CHECK_TIMINGS = ["upfront", "as-needed"] as const;
export type CheckTiming = (typeof CHECK_TIMINGS)[number];

const FOLDER_SETTINGS: Readonly<Record<SoundSet, string>> = {
  workshop: SETTINGS.workSoundFolderWorkshop,
  forge: SETTINGS.workSoundFolderForge,
  alchemy: SETTINGS.workSoundFolderAlchemy,
  study: SETTINGS.workSoundFolderStudy,
  performance: SETTINGS.workSoundFolderPerformance,
  piloting: SETTINGS.workSoundFolderPiloting,
  city: SETTINGS.workSoundFolderCity,
};

/**
 * Setting registration. Verified against Foundry 14.371 `ClientSettings#register`
 * (client/helpers/client-settings.mjs): `type` must be a DataField, DataModel or callable;
 * `scope` is "world", "client" or "user"; `onChange` runs on every client that receives the change.
 */
export function registerSettings(onStateChange: () => void, onSoundCue: (cue: unknown) => void = () => undefined): void {
  // Authoritative state. Platform-restricted writes, unrestricted reads: public data only.
  game.settings.register(MODULE_ID, SETTINGS.state, {
    scope: "world",
    config: false,
    type: Object,
    default: {},
    onChange: onStateChange,
  });

  game.settings.register(MODULE_ID, SETTINGS.stateBackups, {
    scope: "world",
    config: false,
    type: Array,
    default: [],
  });

  game.settings.register(MODULE_ID, SETTINGS.autoAcceptTrackOnly, {
    name: "PF2EAM.Settings.autoAccept.name",
    hint: "PF2EAM.Settings.autoAccept.hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
    onChange: onStateChange,
  });

  game.settings.register(MODULE_ID, SETTINGS.playerVisibility, {
    name: "PF2EAM.Settings.playerVisibility.name",
    hint: "PF2EAM.Settings.playerVisibility.hint",
    scope: "world",
    config: true,
    type: String,
    default: "party",
    choices: {
      party: "PF2EAM.Settings.playerVisibility.party",
      owned: "PF2EAM.Settings.playerVisibility.owned",
    },
    onChange: onStateChange,
  });

  // Secret check details: client scope, never sent to the server. See src/adapters/secret-store.ts.
  game.settings.register(MODULE_ID, SETTINGS.secretRecords, {
    scope: "client",
    config: false,
    type: Array,
    default: [],
    onChange: onStateChange,
  });

  game.settings.register(MODULE_ID, SETTINGS.secretChatCards, {
    name: "PF2EAM.Settings.secretChatCards.name",
    hint: "PF2EAM.Settings.secretChatCards.hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
  });

  game.settings.register(MODULE_ID, SETTINGS.calendarChecks, {
    name: "PF2EAM.Settings.calendarChecks.name",
    hint: "PF2EAM.Settings.calendarChecks.hint",
    scope: "world",
    config: true,
    type: String,
    default: "upfront",
    choices: {
      upfront: "PF2EAM.Settings.calendarChecks.upfront",
      "as-needed": "PF2EAM.Settings.calendarChecks.asNeeded",
    },
    onChange: onStateChange,
  });

  game.settings.register(MODULE_ID, SETTINGS.calendariaCinematic, {
    name: "PF2EAM.Settings.calendariaCinematic.name",
    hint: "PF2EAM.Settings.calendariaCinematic.hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(MODULE_ID, SETTINGS.workSounds, {
    name: "PF2EAM.Settings.workSounds.name",
    hint: "PF2EAM.Settings.workSounds.hint",
    scope: "world",
    config: true,
    type: String,
    default: "by-work",
    choices: {
      "by-work": "PF2EAM.Settings.workSounds.byWork",
      random: "PF2EAM.Settings.workSounds.random",
      off: "PF2EAM.Settings.workSounds.off",
    },
  });

  game.settings.register(MODULE_ID, SETTINGS.workSoundVolume, {
    name: "PF2EAM.Settings.workSoundVolume.name",
    hint: "PF2EAM.Settings.workSoundVolume.hint",
    scope: "client",
    config: true,
    type: Number,
    range: { min: 0, max: 1, step: 0.05 },
    default: 0.5,
  });

  game.settings.register(MODULE_ID, SETTINGS.workSoundCity, {
    name: "PF2EAM.Settings.workSoundCity.name",
    hint: "PF2EAM.Settings.workSoundCity.hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });

  for (const [kind, key] of Object.entries(FOLDER_SETTINGS)) {
    game.settings.register(MODULE_ID, key, {
      name: `PF2EAM.Settings.workSoundFolder.${kind}`,
      hint: "PF2EAM.Settings.workSoundFolder.hint",
      scope: "world",
      config: true,
      type: String,
      default: "",
      filePicker: "folder",
    });
  }

  game.settings.register(MODULE_ID, SETTINGS.workSoundCue, {
    scope: "world",
    config: false,
    type: Object,
    default: {},
    onChange: onSoundCue,
  });

  // Downtime events: how often (GM Core: about one per week or month), and the GM's roll table.
  game.settings.register(MODULE_ID, SETTINGS.eventsEvery, {
    name: "PF2EAM.Settings.eventsEvery.name",
    hint: "PF2EAM.Settings.eventsEvery.hint",
    scope: "world",
    config: true,
    type: Number,
    default: 0,
    choices: {
      0: "PF2EAM.Settings.eventsEvery.off",
      7: "PF2EAM.Settings.eventsEvery.week",
      30: "PF2EAM.Settings.eventsEvery.month",
    },
    onChange: onStateChange,
  });

  // Chosen on the Downtime tab, from the world's roll tables.
  game.settings.register(MODULE_ID, SETTINGS.eventsTable, {
    scope: "world",
    config: false,
    type: String,
    default: "",
    onChange: onStateChange,
  });

  // GM-only notes: client scope, so they never leave this browser.
  game.settings.register(MODULE_ID, SETTINGS.privateNotes, {
    scope: "client",
    config: false,
    type: Object,
    default: {},
    onChange: onStateChange,
  });
}

export const stateIO: StateIO = {
  read: () => game.settings.get(MODULE_ID, SETTINGS.state),
  write: async (value) => {
    await game.settings.set(MODULE_ID, SETTINGS.state, value);
  },
  // SETTINGS_MODIFY is what the server checks for world-setting writes (common/documents/setting.mjs).
  canWrite: () => game.user.can("SETTINGS_MODIFY"),
  readBackups: () => game.settings.get(MODULE_ID, SETTINGS.stateBackups),
  writeBackups: async (value) => {
    await game.settings.set(MODULE_ID, SETTINGS.stateBackups, value);
  },
};

export const privateNotesIO: PrivateNotesIO = {
  read: () => game.settings.get(MODULE_ID, SETTINGS.privateNotes),
  write: async (value) => {
    await game.settings.set(MODULE_ID, SETTINGS.privateNotes, value);
  },
};

export function secretChatCards(): boolean {
  return game.settings.get(MODULE_ID, SETTINGS.secretChatCards) === true;
}

export function autoAcceptTrackOnly(): boolean {
  return game.settings.get(MODULE_ID, SETTINGS.autoAcceptTrackOnly) === true;
}

export function calendarCheckTiming(): CheckTiming {
  const value = game.settings.get(MODULE_ID, SETTINGS.calendarChecks);
  return (CHECK_TIMINGS as readonly unknown[]).includes(value) ? (value as CheckTiming) : "upfront";
}

export function calendariaCinematicEnabled(): boolean {
  return game.settings.get(MODULE_ID, SETTINGS.calendariaCinematic) !== false;
}

export function workSoundMode(): SoundMode {
  const value = game.settings.get(MODULE_ID, SETTINGS.workSounds);
  return (SOUND_MODES as readonly unknown[]).includes(value) ? (value as SoundMode) : "by-work";
}

/** This user's work-sound volume, 0 to 1. */
export function workSoundVolume(): number {
  const value = Number(game.settings.get(MODULE_ID, SETTINGS.workSoundVolume));
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5;
}

/** True when a day's second clip may be the city around the work (when there are city clips). */
export function workSoundCity(): boolean {
  return game.settings.get(MODULE_ID, SETTINGS.workSoundCity) !== false;
}

/** The GM's own sound folder for a kind of work (or the city), or "" for the bundled clips. */
export function workSoundFolder(kind: SoundSet): string {
  const value = game.settings.get(MODULE_ID, FOLDER_SETTINGS[kind]);
  return typeof value === "string" ? value.trim() : "";
}

export async function writeSoundCue(cue: { id: string; srcs: string[]; cinematic: boolean }): Promise<void> {
  await game.settings.set(MODULE_ID, SETTINGS.workSoundCue, cue);
}

/** Days per downtime event (7 or 30), or 0 for none. */
export function eventsEvery(): number {
  const value = Number(game.settings.get(MODULE_ID, SETTINGS.eventsEvery));
  return value === 7 || value === 30 ? value : 0;
}

/** The GM's downtime events roll table, or null. */
export function eventsTable(): string | null {
  const value = game.settings.get(MODULE_ID, SETTINGS.eventsTable);
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

export async function setEventsTable(uuid: string | null): Promise<void> {
  await game.settings.set(MODULE_ID, SETTINGS.eventsTable, uuid ?? "");
}

export async function setEventsEvery(days: number): Promise<void> {
  await game.settings.set(MODULE_ID, SETTINGS.eventsEvery, days === 7 || days === 30 ? days : 0);
}

export function playerVisibility(): PlayerVisibility {
  const value = game.settings.get(MODULE_ID, SETTINGS.playerVisibility);
  return (PLAYER_VISIBILITY as readonly unknown[]).includes(value) ? (value as PlayerVisibility) : "party";
}
