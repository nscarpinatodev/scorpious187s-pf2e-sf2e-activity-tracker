import { createEmptyState } from "../../src/domain/migrations.ts";
import { currentAssignment } from "../../src/domain/operations.ts";
import type { ActivityMode, Assignment } from "../../src/domain/types.ts";
import { ActivityRegistry } from "../../src/domain/registry.ts";
import type { OperationContext, ProposalPayload, WorldState } from "../../src/domain/types.ts";
import type { ActorSnapshot, RosterSnapshot } from "../../src/domain/visibility.ts";
import type { SupportedSystemId } from "../../src/constants.ts";
import { builtinActivities } from "../../src/rules/builtin.ts";

/** Deterministic 16-character IDs: T000000000000001, T000000000000002, ... */
export function idFactory(prefix = "T"): () => string {
  let n = 0;
  return () => `${prefix}${String(++n).padStart(15, "0")}`;
}

export function makeRegistry(system: SupportedSystemId = "pf2e"): ActivityRegistry {
  const registry = new ActivityRegistry();
  for (const definition of builtinActivities(system)) registry.register(definition);
  return registry;
}

export function contextFactory(options: { worldTime?: number; userId?: string } = {}): {
  next: (worldTime?: number) => OperationContext;
  newId: () => string;
} {
  const newId = idFactory();
  let time = options.worldTime ?? 1000;
  return {
    newId,
    next: (worldTime) => {
      if (worldTime !== undefined) time = worldTime;
      return {
        operationId: newId(),
        worldTime: time,
        recordedAt: "2026-01-01T00:00:00.000Z",
        userId: options.userId ?? "GMUSER0000000001",
        newId,
      };
    },
  };
}

export const PARTY_A = "Actor.PARTYAAAAAAAAAAA";
export const PARTY_B = "Actor.PARTYBBBBBBBBBBB";
export const VALEROS = "Actor.VALEROS000000001";
export const KYRA = "Actor.KYRA000000000001";
export const MERISIEL = "Actor.MERISIEL00000001";
export const EZREN = "Actor.EZREN00000000001";
export const GM_USER = "GMUSER0000000001";
export const PLAYER_ONE = "PLAYER0000000001";
export const PLAYER_TWO = "PLAYER0000000002";

export function actor(uuid: string, name: string, overrides: Partial<ActorSnapshot> = {}): ActorSnapshot {
  return { uuid, name, img: "icons/svg/mystery-man.svg", type: "character", canObserve: false, isOwner: false, nativeExploration: [], ...overrides };
}

export function roster(key: string, name: string, members: ActorSnapshot[], missingUuids: string[] = []): RosterSnapshot {
  return {
    key,
    name,
    type: key.startsWith("roster:") ? "custom" : "party",
    memberUuids: [...members.map((m) => m.uuid), ...missingUuids],
    members,
    missingUuids,
  };
}

export function proposal(overrides: Partial<ProposalPayload> = {}): ProposalPayload {
  return {
    schema: 1,
    id: "PROPOSAL00000001",
    mode: "exploration",
    activityId: "pf2e.scout",
    baseAssignmentId: null,
    baseRevision: null,
    note: "",
    createdWorldTime: 1000,
    ...overrides,
  };
}

export function emptyState(): WorldState {
  return createEmptyState();
}

export const localizeEcho = (key: string, data?: Record<string, string | number>): string =>
  data ? `${key}${JSON.stringify(data)}` : key;

/**
 * The actor's current assignment for a mode, whatever its lane: for exploration, a running task
 * if there is one, otherwise the travel activity.
 */
export function currentIn(state: WorldState, rosterKey: string, actorUuid: string, mode: ActivityMode): Assignment | null {
  if (mode === "downtime") return currentAssignment(state, rosterKey, actorUuid, "downtime");
  return currentAssignment(state, rosterKey, actorUuid, "task") ?? currentAssignment(state, rosterKey, actorUuid, "travel");
}
