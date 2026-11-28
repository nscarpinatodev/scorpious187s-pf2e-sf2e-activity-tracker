import { LIMITS } from "../constants.ts";
import { createEmptyState, loadState, type LoadResult } from "../domain/migrations.ts";
import type { OperationResult } from "../domain/operations.ts";
import type { WorldState } from "../domain/types.ts";
import { DomainError } from "../domain/types.ts";

/**
 * Persistence for the module's world state.
 *
 * The backing store is a world-scoped Foundry setting. Two facts about that store, both read from
 * the Foundry 14.371 source, shape everything here:
 *
 *  - WRITES are restricted by the platform. The server rejects a world-setting write from any user
 *    without the SETTINGS_MODIFY permission (common/documents/setting.mjs). That is the write
 *    boundary this module relies on; no module code can grant it to a player.
 *  - READS are not restricted. Every setting is sent to every connected client. Nothing secret may
 *    be stored here.
 *
 * There is no compare-and-swap on the server, so two GMs writing at the same instant can still
 * overwrite one another. Within one client, writes are serialized and always start from a fresh
 * read; across clients, the last write wins. See docs/COMPATIBILITY.md.
 */

export interface StateIO {
  /** Returns the stored value exactly as the platform has it. */
  read(): unknown;
  write(value: WorldState): Promise<void>;
  /** Whether the current user is allowed by the platform to write. */
  canWrite(): boolean;
  readBackups(): unknown;
  writeBackups(value: unknown[]): Promise<void>;
}

export class WorldStateStore {
  readonly #io: StateIO;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(io: StateIO) {
    this.#io = io;
  }

  /** Reads and validates the stored state. Never writes. */
  load(): LoadResult {
    return loadState(this.#io.read());
  }

  /** True when the current user may write and the stored state is safe to overwrite. */
  get canWrite(): boolean {
    return this.#io.canWrite() && this.load().writable;
  }

  /**
   * Applies one operation: wait for earlier operations from this client, re-read the stored state,
   * run the pure operation against it, and write the result if anything changed.
   * Rejects without writing when the user lacks permission or the stored state is not safe to replace.
   */
  apply<R extends OperationResult>(operation: (state: WorldState) => R): Promise<R> {
    const run = async (): Promise<R> => {
      if (!this.#io.canWrite()) throw new DomainError("not-permitted", "You are not allowed to change activity state.");
      const loaded = this.load();
      if (!loaded.writable) {
        throw new DomainError(`store-${loaded.status}`, "Stored activity state cannot be safely changed right now.");
      }
      const result = operation(loaded.state);
      if (result.changed) {
        // The first write after an upgrade replaces the older schema: keep the original first.
        if (loaded.status === "migrated") await this.#backUp(this.#io.read(), "before-migration");
        await this.#io.write(result.state);
      }
      return result;
    };
    const next = this.#queue.then(run, run);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  /**
   * Recovery for state that failed validation: stores the raw value in the backup setting, then
   * replaces it with an empty state. Destructive to live state, so callers must get explicit GM
   * confirmation first. The backup is written and confirmed before anything is replaced.
   */
  async backUpAndReset(): Promise<void> {
    if (!this.#io.canWrite()) throw new DomainError("not-permitted", "You are not allowed to reset activity state.");
    await this.#backUp(this.#io.read(), "before-reset");
    await this.#io.write(createEmptyState());
  }

  /** Adds a raw value to the bounded backup list, and waits for it to be stored. */
  async #backUp(raw: unknown, reason: string): Promise<void> {
    const existing = this.#io.readBackups();
    const backups = Array.isArray(existing) ? [...existing] : [];
    backups.push({ savedAt: new Date().toISOString(), reason, value: raw });
    await this.#io.writeBackups(backups.slice(-LIMITS.stateBackups));
  }
}

/**
 * GM-only notes kept in a client-scoped setting (browser localStorage).
 *
 * This is the only storage Foundry offers that other clients cannot read. The cost is that it is
 * local to one browser profile: it does not follow the GM to another device, is not shared with a
 * second GM, and is lost if the browser's site data is cleared.
 */
export interface PrivateNotesIO {
  read(): unknown;
  write(value: Record<string, string>): Promise<void>;
}

export class PrivateNotesStore {
  readonly #io: PrivateNotesIO;

  constructor(io: PrivateNotesIO) {
    this.#io = io;
  }

  all(): Record<string, string> {
    const raw = this.#io.read();
    const notes: Record<string, string> = {};
    if (typeof raw !== "object" || raw === null) return notes;
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === "string" && value.length > 0) notes[key] = value;
    }
    return notes;
  }

  async set(assignmentId: string, note: string, keepIds: ReadonlySet<string>): Promise<void> {
    const notes = this.all();
    const trimmed = note.trim().slice(0, 1000);
    if (trimmed) notes[assignmentId] = trimmed;
    else delete notes[assignmentId];
    // Drop notes for assignments that no longer exist so the store cannot grow without bound.
    for (const id of Object.keys(notes)) {
      if (id !== assignmentId && !keepIds.has(id)) delete notes[id];
    }
    await this.#io.write(notes);
  }
}
