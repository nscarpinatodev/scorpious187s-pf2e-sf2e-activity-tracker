import { describe, expect, it } from "vitest";
import { PrivateNotesStore, WorldStateStore, type StateIO } from "../../src/adapters/storage.ts";
import { STATE_SCHEMA_VERSION } from "../../src/constants.ts";
import { createEmptyState, loadState } from "../../src/domain/migrations.ts";
import { assignActivity, transitionAssignment } from "../../src/domain/operations.ts";
import { DomainError, type WorldState } from "../../src/domain/types.ts";
import { contextFactory, emptyState, KYRA, makeRegistry, PARTY_A, VALEROS } from "../fixtures/helpers.ts";

const registry = makeRegistry();
const members = [VALEROS, KYRA];

/** In-memory stand-in for the world setting. Stores JSON text, like the real backend. */
function fakeIO(initial: unknown = {}, options: { canWrite?: boolean } = {}) {
  let stored = JSON.stringify(initial);
  let backups: unknown[] = [];
  const state = { writes: 0, failNextWrite: false, canWrite: options.canWrite ?? true };
  const io: StateIO = {
    read: () => JSON.parse(stored) as unknown,
    write: async (value: WorldState) => {
      await Promise.resolve();
      if (state.failNextWrite) {
        state.failNextWrite = false;
        throw new Error("simulated write failure");
      }
      stored = JSON.stringify(value);
      state.writes += 1;
    },
    canWrite: () => state.canWrite,
    readBackups: () => backups,
    writeBackups: async (value) => {
      backups = value;
    },
  };
  return { io, state, raw: () => JSON.parse(stored) as unknown, setRaw: (value: unknown) => (stored = JSON.stringify(value)), backups: () => backups };
}

function populated(): WorldState {
  const ctx = contextFactory();
  return assignActivity(emptyState(), { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members }, ctx.next(), registry).state;
}

describe("loadState (migration and validation)", () => {
  it.each([undefined, null, {}])("treats %o as a fresh world", (raw) => {
    const result = loadState(raw);
    expect(result).toMatchObject({ status: "empty", writable: true });
    expect(result.state).toEqual(createEmptyState());
  });

  it("round-trips valid state through JSON (reload preserves assignments, A2)", () => {
    const state = populated();
    const result = loadState(JSON.parse(JSON.stringify(state)));
    expect(result.status).toBe("ok");
    expect(result.state).toEqual(state);
  });

  it("is repeat-safe: loading its own output changes nothing (F2)", () => {
    const once = loadState(JSON.parse(JSON.stringify(populated())));
    const twice = loadState(JSON.parse(JSON.stringify(once.state)));
    expect(twice.status).toBe("ok");
    expect(twice.state).toEqual(once.state);
  });

  it("never mutates what it is given", () => {
    const raw = JSON.parse(JSON.stringify(populated())) as unknown;
    const copy = structuredClone(raw);
    loadState(raw);
    expect(raw).toEqual(copy);
  });

  it("refuses to write over state from a newer version", () => {
    const result = loadState({ ...populated(), schemaVersion: STATE_SCHEMA_VERSION + 1 });
    expect(result).toMatchObject({ status: "newer", writable: false });
  });

  it.each([
    ["a string", "corrupt"],
    ["an array", []],
    ["no schema version", { revision: 1 }],
    ["schema version zero", { ...createEmptyState(), schemaVersion: 0 }],
    ["negative revision", { ...createEmptyState(), revision: -1 }],
    ["fractional revision", { ...createEmptyState(), revision: 1.5 }],
    ["history not an array", { ...createEmptyState(), history: {} }],
    ["bad roster key", { ...createEmptyState(), rosterStates: { nope: { rosterKey: "nope", revision: 0, assignments: {} } } }],
  ])("reports corrupt state without making it writable: %s", (_label, raw) => {
    const result = loadState(raw);
    expect(result.status).toBe("corrupt");
    expect(result.writable).toBe(false);
    expect(result.problem).toBeTruthy();
  });

  it("rejects an assignment that claims a non-public visibility (no secrets in world state)", () => {
    const state = JSON.parse(JSON.stringify(populated())) as WorldState;
    const assignment = Object.values(state.rosterStates[PARTY_A]!.assignments)[0]!;
    (assignment as { visibility: string }).visibility = "gm";
    expect(loadState(state).status).toBe("corrupt");
  });

  it("rejects an assignment with an unknown status or a mismatched key", () => {
    const badStatus = JSON.parse(JSON.stringify(populated())) as WorldState;
    (Object.values(badStatus.rosterStates[PARTY_A]!.assignments)[0] as { status: string }).status = "exploded";
    expect(loadState(badStatus).status).toBe("corrupt");

    const badKey = JSON.parse(JSON.stringify(populated())) as WorldState;
    const [id, assignment] = Object.entries(badKey.rosterStates[PARTY_A]!.assignments)[0]!;
    delete badKey.rosterStates[PARTY_A]!.assignments[id];
    badKey.rosterStates[PARTY_A]!.assignments["OTHERKEY00000001"] = assignment;
    expect(loadState(badKey).status).toBe("corrupt");
  });

  it("keeps assignments whose activity is no longer registered", () => {
    const state = JSON.parse(JSON.stringify(populated())) as WorldState;
    Object.values(state.rosterStates[PARTY_A]!.assignments)[0]!.activityId = "gone-module.something";
    const result = loadState(state);
    expect(result.status).toBe("ok");
    expect(Object.values(result.state.rosterStates[PARTY_A]!.assignments)[0]!.activityId).toBe("gone-module.something");
  });
});

describe("WorldStateStore", () => {
  it("writes the result of an operation and bumps the revision", async () => {
    const fake = fakeIO();
    const store = new WorldStateStore(fake.io);
    const ctx = contextFactory();
    await store.apply((state) => assignActivity(state, { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members }, ctx.next(), registry));
    expect(fake.state.writes).toBe(1);
    expect(store.load().state.revision).toBe(1);
  });

  it("serializes overlapping operations so none is lost", async () => {
    const fake = fakeIO();
    const store = new WorldStateStore(fake.io);
    const ctx = contextFactory();
    await Promise.all(
      [VALEROS, KYRA].map((actorUuid) =>
        store.apply((state) => assignActivity(state, { rosterKey: PARTY_A, actorUuid, activityId: "pf2e.search", memberUuids: members }, ctx.next(), registry)),
      ),
    );
    const state = store.load().state;
    expect(Object.keys(state.rosterStates[PARTY_A]!.assignments)).toHaveLength(2);
    expect(state.revision).toBe(2);
  });

  it("does not write when an operation is a suppressed replay", async () => {
    const fake = fakeIO();
    const store = new WorldStateStore(fake.io);
    const ctx = contextFactory();
    const operation = ctx.next();
    const command = { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members };
    await store.apply((state) => assignActivity(state, command, operation, registry));
    const replay = await store.apply((state) => assignActivity(state, command, operation, registry));
    expect(replay.changed).toBe(false);
    expect(fake.state.writes).toBe(1);
  });

  it("rejects writes from a user the platform would not allow (player)", async () => {
    const fake = fakeIO({}, { canWrite: false });
    const store = new WorldStateStore(fake.io);
    const ctx = contextFactory();
    await expect(
      store.apply((state) => assignActivity(state, { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members }, ctx.next(), registry)),
    ).rejects.toMatchObject({ code: "not-permitted" });
    expect(fake.state.writes).toBe(0);
    expect(store.canWrite).toBe(false);
  });

  it("refuses to overwrite corrupt or newer state", async () => {
    for (const [raw, code] of [
      ["garbage", "store-corrupt"],
      [{ ...createEmptyState(), schemaVersion: 99 }, "store-newer"],
    ] as const) {
      const fake = fakeIO(raw);
      const store = new WorldStateStore(fake.io);
      const ctx = contextFactory();
      await expect(
        store.apply((state) => assignActivity(state, { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members }, ctx.next(), registry)),
      ).rejects.toMatchObject({ code });
      expect(fake.raw()).toEqual(raw);
      expect(store.canWrite).toBe(false);
    }
  });

  it("leaves state untouched when an operation throws, and keeps working afterwards (B3)", async () => {
    const fake = fakeIO();
    const store = new WorldStateStore(fake.io);
    const ctx = contextFactory();
    await expect(
      store.apply((state) => transitionAssignment(state, { rosterKey: PARTY_A, assignmentId: "MISSING000000001", to: "cancelled", expectedRevision: 0 }, ctx.next(), registry)),
    ).rejects.toBeInstanceOf(DomainError);
    expect(fake.state.writes).toBe(0);
    await store.apply((state) => assignActivity(state, { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members }, ctx.next(), registry));
    expect(fake.state.writes).toBe(1);
  });

  it("survives a failed write: nothing is half-applied and a retry with the same operation succeeds once (B3)", async () => {
    const fake = fakeIO();
    const store = new WorldStateStore(fake.io);
    const ctx = contextFactory();
    const operation = ctx.next();
    const command = { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members };
    fake.state.failNextWrite = true;
    await expect(store.apply((state) => assignActivity(state, command, operation, registry))).rejects.toThrow("simulated write failure");
    expect(store.load().status).toBe("empty");

    await store.apply((state) => assignActivity(state, command, operation, registry));
    await store.apply((state) => assignActivity(state, command, operation, registry));
    expect(Object.keys(store.load().state.rosterStates[PARTY_A]!.assignments)).toHaveLength(1);
    expect(fake.state.writes).toBe(1);
  });

  it("backs up unreadable state before resetting it", async () => {
    const corrupt = { schemaVersion: 1, revision: "many", legacy: ["keep me"] };
    const fake = fakeIO(corrupt);
    const store = new WorldStateStore(fake.io);
    expect(store.load().status).toBe("corrupt");
    await store.backUpAndReset();
    expect(store.load().status).toBe("ok");
    expect(fake.backups()).toHaveLength(1);
    expect((fake.backups()[0] as { value: unknown }).value).toEqual(corrupt);
  });

  it("does not let a non-writer reset state", async () => {
    const fake = fakeIO("garbage", { canWrite: false });
    await expect(new WorldStateStore(fake.io).backUpAndReset()).rejects.toMatchObject({ code: "not-permitted" });
    expect(fake.raw()).toBe("garbage");
  });
});

describe("WorldStateStore upgrade backup", () => {
  it("keeps the older-schema value before the first write replaces it, and only then", async () => {
    const v1: Record<string, unknown> = { ...createEmptyState(), schemaVersion: 1, revision: 7 };
    for (const key of ["operations", "cooldowns", "lastWorldTime", "projects", "projectTemplates"]) delete v1[key];
    const fake = fakeIO(v1);
    const store = new WorldStateStore(fake.io);
    expect(store.load().status).toBe("migrated");
    expect(fake.backups()).toEqual([]);
    const ctx = contextFactory();
    await store.apply((state) => assignActivity(state, { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.defend", memberUuids: members }, ctx.next(), registry));
    expect(fake.backups()).toEqual([expect.objectContaining({ reason: "before-migration", value: v1 })]);
    expect((fake.raw() as WorldState).schemaVersion).toBe(STATE_SCHEMA_VERSION);
    // Once upgraded, later writes take no more backups.
    await store.apply((state) => assignActivity(state, { rosterKey: PARTY_A, actorUuid: KYRA, activityId: "pf2e.defend", memberUuids: members }, ctx.next(), registry));
    expect(fake.backups()).toHaveLength(1);
  });
});

describe("PrivateNotesStore", () => {
  function notesIO(initial: unknown = {}) {
    let stored = initial;
    return { io: { read: () => stored, write: async (value: Record<string, string>) => void (stored = value) }, raw: () => stored };
  }

  it("stores, trims and removes notes", async () => {
    const fake = notesIO();
    const store = new PrivateNotesStore(fake.io);
    await store.set("A000000000000001", "  check the trap  ", new Set(["A000000000000001"]));
    expect(store.all()).toEqual({ A000000000000001: "check the trap" });
    await store.set("A000000000000001", "   ", new Set(["A000000000000001"]));
    expect(store.all()).toEqual({});
  });

  it("drops notes for assignments that no longer exist", async () => {
    const fake = notesIO({ OLD0000000000001: "stale", A000000000000001: "keep" });
    const store = new PrivateNotesStore(fake.io);
    await store.set("B000000000000001", "new", new Set(["A000000000000001", "B000000000000001"]));
    expect(store.all()).toEqual({ A000000000000001: "keep", B000000000000001: "new" });
  });

  it("tolerates junk in local storage", () => {
    expect(new PrivateNotesStore(notesIO("junk").io).all()).toEqual({});
    expect(new PrivateNotesStore(notesIO({ a: 5, b: "ok" }).io).all()).toEqual({ b: "ok" });
  });
});
