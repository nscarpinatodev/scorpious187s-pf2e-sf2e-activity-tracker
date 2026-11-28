import { MODULE_ID, SETTINGS } from "../constants.ts";
import { mergeSecretRecords, parseSecretRecord, type SecretRecord } from "../domain/secrets.ts";
import { logError } from "./foundry.ts";

/**
 * GM-only storage for secret check details. See src/domain/secrets.ts for why.
 *
 * Storage: a client-scoped setting (this browser's localStorage), which Foundry never sends to the
 * server. Sharing: `User#query` to other connected GMs. Verified in Foundry 14.371:
 *  - client/documents/user.mjs `query()`: requires the QUERY_USER permission and a registered name.
 *  - dist/components/activity.mjs: the server emits the query only to the recipient's own sockets
 *    and passes the sender's session user ID, not anything the sender claims.
 *  - client/documents/collections/users.mjs `#handleUserQuery`: the handler receives
 *    `{ user }` = that server-supplied sender.
 */

export const QUERY_NAMES = {
  /** Another GM asks for all secret records this client holds. */
  pull: `${MODULE_ID}.secretPull`,
  /** Another GM hands this client a record it just made. */
  push: `${MODULE_ID}.secretPush`,
} as const;

type QueryContext = { user?: { isGM?: boolean } };

function readLocal(): unknown[] {
  const raw = game.settings.get(MODULE_ID, SETTINGS.secretRecords);
  return Array.isArray(raw) ? raw : [];
}

async function writeLocal(records: SecretRecord[]): Promise<void> {
  await game.settings.set(MODULE_ID, SETTINGS.secretRecords, records);
}

/** Registers the query handlers. Each refuses anyone the server does not report as a GM. */
export function registerSecretQueries(): void {
  const queries = CONFIG.queries as Record<string, (data: unknown, context: QueryContext) => unknown>;
  queries[QUERY_NAMES.pull] = (_data, context) => {
    if (!game.user.isGM || context?.user?.isGM !== true) throw new Error("Not permitted.");
    return mergeSecretRecords(readLocal());
  };
  queries[QUERY_NAMES.push] = async (data, context) => {
    if (!game.user.isGM || context?.user?.isGM !== true) throw new Error("Not permitted.");
    const record = parseSecretRecord(data);
    if (!record) throw new Error("Malformed record.");
    await writeLocal(mergeSecretRecords(readLocal(), [record]));
    return true;
  };
}

function otherActiveGMs(): FoundryUser[] {
  return game.users.filter((u) => u.isGM && u.active && u.id !== game.user.id);
}

export class SecretStore {
  /** Records on this client. Empty for non-GMs, who never hold any. */
  all(): SecretRecord[] {
    if (!game.user.isGM) return [];
    return mergeSecretRecords(readLocal());
  }

  forAssignment(assignmentId: string): SecretRecord[] {
    return this.all().filter((r) => r.assignmentId === assignmentId);
  }

  /** Saves a record locally and hands it to other connected GMs. Never sent to players. */
  async save(record: SecretRecord): Promise<void> {
    if (!game.user.isGM) throw new Error("Only a GM can hold secret records.");
    await writeLocal(mergeSecretRecords(readLocal(), [record]));
    for (const gm of otherActiveGMs()) {
      gm.query(QUERY_NAMES.push, record, { timeout: 5000 }).catch((error: unknown) => logError("Could not share a secret record with another GM.", error));
    }
  }

  /** Pulls records from other connected GMs, so a GM on a new browser sees what the others know. */
  async syncFromOtherGMs(): Promise<number> {
    if (!game.user.isGM) return 0;
    const before = readLocal().length;
    const received: unknown[][] = [];
    for (const gm of otherActiveGMs()) {
      try {
        const records = await gm.query(QUERY_NAMES.pull, {}, { timeout: 5000 });
        if (Array.isArray(records)) received.push(records);
      } catch (error) {
        logError("Could not fetch secret records from another GM.", error);
      }
    }
    if (received.length === 0) return 0;
    const merged = mergeSecretRecords(readLocal(), ...received);
    await writeLocal(merged);
    return merged.length - before;
  }
}
