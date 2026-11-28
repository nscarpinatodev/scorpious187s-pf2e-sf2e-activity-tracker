/**
 * Who may see and do what. Pure functions over snapshots that adapters take from live documents.
 *
 * Important: this decides what the module's own interface SHOWS. It is not a secrecy boundary.
 * Foundry sends every world document and setting to every connected client, so nothing stored in
 * world state is hidden from a player who inspects their browser. Secrets must never be stored
 * there in the first place; see docs/COMPATIBILITY.md.
 */

export interface NativeActivity {
  /** Embedded item ID on the actor. */
  itemId: string;
  name: string;
  /** Compendium document the item was created from, when the system records it. */
  sourceUuid: string | null;
}

export interface ActorSnapshot {
  uuid: string;
  name: string;
  img: string;
  type: string;
  /** The viewing user has at least Observer permission on the actor. */
  canObserve: boolean;
  /** The viewing user owns the actor. */
  isOwner: boolean;
  /** Activities the system itself records as the actor's exploration activities; null if unreadable. */
  nativeExploration: NativeActivity[] | null;
}

export interface RosterSnapshot {
  key: string;
  name: string;
  type: "party" | "custom";
  /** Every member UUID the roster lists, resolvable or not. */
  memberUuids: string[];
  /** Members that currently resolve to an actor. */
  members: ActorSnapshot[];
  /** Listed UUIDs that no longer resolve (deleted actors). */
  missingUuids: string[];
}

export interface Viewer {
  userId: string;
  isGM: boolean;
}

export const PLAYER_VISIBILITY = ["party", "owned"] as const;
/** "party": players see every member of rosters they belong to. "owned": only actors they can observe. */
export type PlayerVisibility = (typeof PLAYER_VISIBILITY)[number];

/** A player belongs to a roster when they own at least one of its members. */
export function canViewRoster(viewer: Viewer, roster: RosterSnapshot): boolean {
  return viewer.isGM || roster.members.some((member) => member.isOwner);
}

export function visibleRosters(viewer: Viewer, rosters: readonly RosterSnapshot[]): RosterSnapshot[] {
  return rosters.filter((roster) => canViewRoster(viewer, roster));
}

export function canViewMember(viewer: Viewer, member: ActorSnapshot, policy: PlayerVisibility): boolean {
  if (viewer.isGM) return true;
  if (member.isOwner || member.canObserve) return true;
  return policy === "party";
}

export function visibleMembers(viewer: Viewer, roster: RosterSnapshot, policy: PlayerVisibility): ActorSnapshot[] {
  if (!canViewRoster(viewer, roster)) return [];
  return roster.members.filter((member) => canViewMember(viewer, member, policy));
}

/** Players propose for actors they own. GMs do not propose: they assign directly. */
export function canPropose(viewer: Viewer, member: ActorSnapshot): boolean {
  return !viewer.isGM && member.isOwner;
}
