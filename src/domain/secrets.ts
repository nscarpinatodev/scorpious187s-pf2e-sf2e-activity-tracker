import type { Degree } from "./types.ts";
import { isDegree, isId, isPlainObject, isRosterKey, isUuid, isWorldTime, sanitizeNote } from "./validation.ts";

/**
 * Secret check records: hidden DCs, totals and degrees of success.
 *
 * Why these never go into world state, documents, flags or chat: Foundry sends all of those to
 * every connected client, and "blind" or "whispered" only hides them in the interface. This was
 * confirmed in a running world on 2026-11-28: a PF2e secret check rolled by the GM, a blind roll
 * and a GM whisper all arrived in a player's browser with their totals, the DC and the degree.
 *
 * So a secret record lives only on GM clients: in the GM's browser storage, and copied to other
 * connected GMs over `User#query`, which the Foundry server delivers to the recipient alone and
 * stamps with the sender's real identity. A record is accepted only from a sender the server
 * reports as a GM.
 */

export interface SecretRecord {
  /** Operation or check ID. */
  id: string;
  rosterKey: string;
  assignmentId: string;
  actorUuid: string;
  activityId: string;
  statistic: string;
  dc: number | null;
  total: number | null;
  /** The d20 result, when rolled. */
  natural: number | null;
  degree: Degree | null;
  /** GM note, e.g. what the character really learned. */
  note: string;
  worldTime: number;
}

export const MAX_SECRET_RECORDS = 500;

function finiteOrNull(value: unknown, min: number, max: number): number | null {
  if (value === null) return null;
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max ? value : NaN;
}

/** Validates a secret record received from storage or another GM. Returns null when malformed. */
export function parseSecretRecord(raw: unknown): SecretRecord | null {
  if (!isPlainObject(raw)) return null;
  if (!isId(raw.id) || !isRosterKey(raw.rosterKey) || !isId(raw.assignmentId) || !isUuid(raw.actorUuid)) return null;
  if (typeof raw.activityId !== "string" || !/^[a-z0-9-]+\.[a-z0-9-]+$/.test(raw.activityId)) return null;
  if (typeof raw.statistic !== "string" || !/^[a-z0-9-]{0,60}$/.test(raw.statistic)) return null;
  const dc = finiteOrNull(raw.dc, 0, 200);
  const total = finiteOrNull(raw.total, -100, 300);
  const natural = finiteOrNull(raw.natural, 1, 20);
  if ([dc, total, natural].some((v) => Number.isNaN(v))) return null;
  if (!(raw.degree === null || isDegree(raw.degree))) return null;
  if (!isWorldTime(raw.worldTime)) return null;
  return {
    id: raw.id,
    rosterKey: raw.rosterKey,
    assignmentId: raw.assignmentId,
    actorUuid: raw.actorUuid,
    activityId: raw.activityId,
    statistic: raw.statistic,
    dc,
    total,
    natural,
    degree: raw.degree,
    note: sanitizeNote(raw.note, 1000),
    worldTime: raw.worldTime,
  };
}

/** Merges records, newest worldTime winning per ID, bounded to the most recent MAX_SECRET_RECORDS. */
export function mergeSecretRecords(...sources: readonly unknown[][]): SecretRecord[] {
  const byId = new Map<string, SecretRecord>();
  for (const source of sources) {
    for (const raw of source) {
      const record = parseSecretRecord(raw);
      if (!record) continue;
      const existing = byId.get(record.id);
      if (!existing || record.worldTime >= existing.worldTime) byId.set(record.id, record);
    }
  }
  return [...byId.values()].sort((a, b) => a.worldTime - b.worldTime || a.id.localeCompare(b.id)).slice(-MAX_SECRET_RECORDS);
}
