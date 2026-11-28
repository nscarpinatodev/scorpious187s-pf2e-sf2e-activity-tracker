import { LIMITS } from "../constants.ts";
import type { HistoryEntry, HistoryKind, OperationContext, WorldState } from "./types.ts";

export type HistoryDetails = Partial<
  Pick<
    HistoryEntry,
    | "rosterKey"
    | "actorUuid"
    | "activityId"
    | "assignmentId"
    | "originUserId"
    | "fromStatus"
    | "toStatus"
    | "resolution"
    | "degree"
    | "reasonCode"
    | "note"
  >
>;

/** True when an operation with this ID was already recorded. Used to suppress replays. */
export function hasOperation(state: WorldState, operationId: string): boolean {
  return state.history.some((entry) => entry.id === operationId);
}

/**
 * Appends an entry to the bounded history of a draft state (mutates the draft).
 * The first entry of an operation carries the operation ID itself; follow-up entries of the same
 * operation get a derived, still-unique ID supplied by the caller.
 */
export function appendHistory(
  draft: WorldState,
  ctx: OperationContext,
  id: string,
  kind: HistoryKind,
  details: HistoryDetails = {},
): HistoryEntry {
  const entry: HistoryEntry = {
    id,
    kind,
    worldTime: ctx.worldTime,
    recordedAt: ctx.recordedAt,
    rosterKey: details.rosterKey ?? null,
    actorUuid: details.actorUuid ?? null,
    activityId: details.activityId ?? null,
    assignmentId: details.assignmentId ?? null,
    userId: ctx.userId,
    originUserId: details.originUserId ?? null,
    fromStatus: details.fromStatus ?? null,
    toStatus: details.toStatus ?? null,
    resolution: details.resolution ?? null,
    degree: details.degree ?? null,
    reasonCode: details.reasonCode ?? null,
    note: details.note ?? "",
  };
  draft.history.push(entry);
  if (draft.history.length > LIMITS.history) {
    draft.history.splice(0, draft.history.length - LIMITS.history);
  }
  return entry;
}

/**
 * History as a player may see it. Everything stored in world state is already public, so this
 * only narrows the list to rosters the viewer can see and drops the acting GM's user ID.
 */
export function toPlayerHistory(history: readonly HistoryEntry[], visibleRosterKeys: ReadonlySet<string>): HistoryEntry[] {
  return history
    .filter((entry) => entry.rosterKey !== null && visibleRosterKeys.has(entry.rosterKey))
    .map((entry) => ({ ...entry, userId: null }));
}
