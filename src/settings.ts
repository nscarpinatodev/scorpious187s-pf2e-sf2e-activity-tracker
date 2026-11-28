import type { PrivateNotesIO, StateIO } from "./adapters/storage.ts";
import { MODULE_ID, SETTINGS } from "./constants.ts";
import { PLAYER_VISIBILITY, type PlayerVisibility } from "./domain/visibility.ts";

/**
 * Setting registration. Verified against Foundry 14.371 `ClientSettings#register`
 * (client/helpers/client-settings.mjs): `type` must be a DataField, DataModel or callable;
 * `scope` is "world", "client" or "user"; `onChange` runs on every client that receives the change.
 */
export function registerSettings(onStateChange: () => void): void {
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

export function playerVisibility(): PlayerVisibility {
  const value = game.settings.get(MODULE_ID, SETTINGS.playerVisibility);
  return (PLAYER_VISIBILITY as readonly unknown[]).includes(value) ? (value as PlayerVisibility) : "party";
}
