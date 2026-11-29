import type { CustomRoster } from "../domain/types.ts";
import { detectCompanions } from "./companions.ts";
import { isUuid } from "../domain/validation.ts";
import type { ActorSnapshot, NativeActivity, RosterSnapshot } from "../domain/visibility.ts";
import type { Capability } from "../ui/manager/view-model.ts";

/**
 * Everything that depends on the game system's data shapes lives here.
 *
 * Used for both supported systems. pf2e and sf2e are built from one codebase, and the installed
 * sf2e 1.7.2 bundle was checked for each thing this file reads: it exposes the same `game.pf2e`
 * namespace (there is no `game.sf2e`), the same party actor and `system.exploration` shapes, and
 * the same world clock. Compendium content is NOT shared; that lives in src/rules/builtin.ts.
 *
 * Verified against PF2e source at tag `pf2e-8.7.2` (commit 42040d8b):
 *  - Party actors have `type === "party"`; `party.members` is the resolved member list and
 *    `party.system.details.members` is the stored `{ uuid }[]` (src/module/actor/party).
 *  - A character's chosen exploration activities are `system.exploration`: an array of IDs of
 *    items embedded on that actor (src/module/actor/character/data.ts, party/sheet.ts).
 *
 * This adapter only READS. It never writes `system.exploration` or any other system data.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function resolveActor(uuid: string): FoundryActor | null {
  if (!isUuid(uuid)) return null;
  try {
    const doc = fromUuidSync(uuid, { strict: false });
    return isRecord(doc) && typeof doc.uuid === "string" && "items" in doc ? (doc as unknown as FoundryActor) : null;
  } catch {
    return null;
  }
}

/** Reads the system's own record of a character's exploration activities. Null when unreadable. */
export function readNativeExploration(actor: FoundryActor): NativeActivity[] | null {
  if (actor.type !== "character") return null;
  const ids = actor.system.exploration;
  if (!Array.isArray(ids)) return null;
  const activities: NativeActivity[] = [];
  for (const id of ids) {
    if (typeof id !== "string") continue;
    const item = actor.items.get(id);
    if (!item) continue;
    activities.push({ itemId: item.id, name: item.name, sourceUuid: item._stats?.compendiumSource ?? null });
  }
  return activities;
}

function snapshotActor(actor: FoundryActor): ActorSnapshot {
  return {
    uuid: actor.uuid,
    name: actor.name,
    img: actor.img,
    type: actor.type,
    canObserve: actor.testUserPermission(game.user, CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER),
    isOwner: actor.isOwner,
    nativeExploration: readNativeExploration(actor),
  };
}

function snapshotRoster(key: string, name: string, type: "party" | "custom", memberUuids: string[]): RosterSnapshot {
  const members: ActorSnapshot[] = [];
  const missingUuids: string[] = [];
  for (const uuid of memberUuids) {
    const actor = resolveActor(uuid);
    if (actor) members.push(snapshotActor(actor));
    else missingUuids.push(uuid);
  }
  members.sort((a, b) => a.name.localeCompare(b.name));
  return { key, name, type, memberUuids, members, missingUuids };
}

function partyMemberUuids(party: FoundryActor): string[] {
  const details = isRecord(party.system.details) ? party.system.details : null;
  const stored = details && Array.isArray(details.members) ? details.members : [];
  const uuids: string[] = [];
  for (const entry of stored) {
    if (isRecord(entry) && typeof entry.uuid === "string" && isUuid(entry.uuid)) uuids.push(entry.uuid);
  }
  return [...new Set(uuids)];
}

/** Snapshots every party actor and every GM-defined roster, as the current user can resolve them. */
export function snapshotRosters(customRosters: Readonly<Record<string, CustomRoster>>): RosterSnapshot[] {
  const rosters: RosterSnapshot[] = [];
  for (const actor of game.actors.filter((a) => a.type === "party")) {
    rosters.push(snapshotRoster(actor.uuid, actor.name, "party", partyMemberUuids(actor)));
  }
  for (const roster of Object.values(customRosters)) {
    rosters.push(snapshotRoster(`roster:${roster.id}`, roster.name, "custom", [...roster.actorUuids]));
  }
  // The system's active party first, then by name.
  const activeKey = game.actors.party?.uuid ?? null;
  return rosters.sort((a, b) => Number(b.key === activeKey) - Number(a.key === activeKey) || a.name.localeCompare(b.name));
}

/** World actors a GM can add to a custom roster. */
export function listRosterCandidates(): { uuid: string; name: string; type: string }[] {
  return game.actors
    .filter((a) => a.type === "character" || a.type === "npc" || a.type === "familiar")
    .map((a) => ({ uuid: a.uuid, name: a.name, type: a.type }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The system's own world clock. PF2e does not show core world time directly: its clock is the
 * world's creation date plus `game.time.worldTime` (src/module/apps/world-clock/app.ts, verified
 * at pf2e-8.7.2 and observed in a running world). Showing core time would disagree with it.
 *
 * Returns the time of day for a world time, or null when the system clock is not available.
 */
export function systemClockTime(seconds: number): string | null {
  try {
    const created = game.pf2e?.worldClock?.worldCreatedOn;
    if (!created?.isValid) return null;
    const twelveHour = game.pf2e?.settings?.worldClock?.timeConvention === 12;
    return created.plus({ seconds }).toFormat(twelveHour ? "h:mm a" : "HH:mm");
  } catch {
    return null;
  }
}

/** PF2e's "players can view the world clock" setting. Defaults to hidden when it cannot be read. */
export function playersMaySeeClock(): boolean {
  return game.pf2e?.settings?.worldClock?.playersCanView === true;
}

/** Feature detection for optional system integration. Reported in the Library tab. */
/** One row per other module this module leaves part of an activity to. */
function companionCapabilities(): Capability[] {
  const c = detectCompanions();
  const rows: [string, string | null][] = [
    ["treatWoundsImmunity", c.treatWoundsImmunity],
    ["raiseShields", c.raiseShields],
    ["avoidNoticeResults", c.avoidNoticeResults],
    ["identify", c.identify],
  ];
  return rows
    .filter((row): row is [string, string] => row[1] !== null)
    .map(([id, module]) => ({ id: `companion-${id}`, labelKey: `PF2EAM.Companion.${id}`, available: true, detailKey: `PF2EAM.Companion.${id}Detail`, detailData: { module } }));
}

export function detectCapabilities(): Capability[] {
  const hasParties = game.actors.filter((a) => a.type === "party").length > 0;
  const sampleCharacter = game.actors.find((a) => a.type === "character");
  const explorationReadable = sampleCharacter ? Array.isArray(sampleCharacter.system.exploration) : false;
  return [
    {
      id: "party-actors",
      labelKey: "PF2EAM.Capability.partyActors",
      available: hasParties,
      detailKey: hasParties ? "PF2EAM.Capability.partyActorsYes" : "PF2EAM.Capability.partyActorsNo",
    },
    {
      id: "native-exploration-read",
      labelKey: "PF2EAM.Capability.nativeExploration",
      available: explorationReadable,
      detailKey: explorationReadable ? "PF2EAM.Capability.nativeExplorationYes" : "PF2EAM.Capability.nativeExplorationNo",
    },
    {
      id: "native-rolls",
      labelKey: "PF2EAM.Capability.nativeRolls",
      // Checks roll with the system in both systems (sf2e runtime-tested, Run 11). Assisted rules that act
      // on the result are registered for pf2e only; in sf2e a result is recorded and nothing is applied.
      available: true,
      detailKey: game.system.id === "pf2e" ? "PF2EAM.Capability.nativeRollsYes" : "PF2EAM.Capability.nativeRollsRecordOnly",
    },
    {
      id: "time-advance",
      labelKey: "PF2EAM.Capability.timeAdvance",
      available: true,
      detailKey: "PF2EAM.Capability.timeAdvanceYes",
    },
    ...companionCapabilities(),
    {
      id: "gm-private-storage",
      labelKey: "PF2EAM.Capability.privateStorage",
      available: true,
      detailKey: "PF2EAM.Capability.privateStorageDetail",
    },
  ];
}
