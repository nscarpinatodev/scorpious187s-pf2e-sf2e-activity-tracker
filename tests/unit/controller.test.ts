import { describe, expect, it } from "vitest";
import { AttestationTracker } from "../../src/adapters/authority.ts";
import { PrivateNotesStore, WorldStateStore, type StateIO } from "../../src/adapters/storage.ts";
import { buildPublicStatus } from "../../src/api.ts";
import { ActivityController, type ControllerPorts } from "../../src/app/controller.ts";
import { MODULE_ID, PROPOSAL_FLAG_KEYS } from "../../src/constants.ts";
import type { ActivityMode, WorldState } from "../../src/domain/types.ts";
import type { SlotProposal } from "../../src/ui/manager/view-model.ts";
import {
  currentIn,
  actor,
  EZREN,
  GM_USER,
  idFactory,
  KYRA,
  makeRegistry,
  MERISIEL,
  PARTY_A,
  PARTY_B,
  PLAYER_ONE,
  PLAYER_TWO,
  proposal,
  roster,
  VALEROS,
} from "../fixtures/helpers.ts";

/** "The actor has no current activity." */
const NONE = { assignmentId: null, revision: null };

/**
 * A simulated table: one shared world (state + actor flags) and one controller per connected user.
 * The fake world enforces the same two platform rules the real one does: only users with the
 * settings permission can write state, and only an actor's owners (or a GM) can write its flags.
 * These are mocks. They show the module's logic is right given those rules; they do not show that
 * Foundry enforces the rules. That needs a real non-GM client (docs/MANUAL-QA.md).
 */
function makeWorld() {
  let stored: unknown = {};
  const flags = new Map<string, unknown>();
  const owners = new Map<string, Set<string>>([
    [VALEROS, new Set([PLAYER_ONE])],
    [KYRA, new Set([PLAYER_TWO])],
    [MERISIEL, new Set([PLAYER_ONE])],
    [EZREN, new Set([PLAYER_TWO])],
  ]);
  const gms = new Set([GM_USER, "GMUSER0000000002"]);
  const failures = { clearProposal: 0, stateWrite: 0 };
  const attested = new Map<string, string>();
  const newId = idFactory("W");
  let activeGM = GM_USER;
  let autoAccept = false;
  let time = 1000;
  const key = (uuid: string, mode: ActivityMode): string => `${uuid}|${mode}`;
  const owns = (userId: string, uuid: string): boolean => gms.has(userId) || (owners.get(uuid)?.has(userId) ?? false);

  function client(userId: string): ActivityController {
    const isGM = gms.has(userId);
    const io: StateIO = {
      read: () => structuredClone(stored),
      write: async (value: WorldState) => {
        if (!isGM) throw new Error("server: user lacks SETTINGS_MODIFY");
        if (failures.stateWrite > 0) {
          failures.stateWrite -= 1;
          throw new Error("simulated state write failure");
        }
        stored = JSON.parse(JSON.stringify(value));
      },
      canWrite: () => isGM,
      readBackups: () => [],
      writeBackups: async () => undefined,
    };
    const ports: ControllerPorts = {
      store: new WorldStateStore(io),
      notes: new PrivateNotesStore({ read: () => ({}), write: async () => undefined }),
      registry: makeRegistry(),
      user: () => ({ id: userId, isGM, isActiveGM: userId === activeGM }),
      worldTime: () => time,
      newId,
      rosters: () => [
        roster(PARTY_A, "Party A", [VALEROS, KYRA, MERISIEL].map((uuid) => actor(uuid, uuid, { isOwner: owns(userId, uuid) }))),
        roster(PARTY_B, "Party B", [actor(EZREN, "Ezren", { isOwner: owns(userId, EZREN) })]),
      ],
      proposals: (actorUuids) => {
        const found: SlotProposal[] = [];
        for (const uuid of actorUuids) {
          for (const mode of ["exploration", "downtime"] as const) {
            const raw = flags.get(key(uuid, mode));
            if (raw !== undefined) found.push({ actorUuid: uuid, slot: mode, raw, attestedUserId: attested.get(key(uuid, mode)) ?? null });
          }
        }
        return found;
      },
      writeProposal: async (uuid, payload) => {
        if (!owns(userId, uuid)) throw new Error("server: user cannot update this actor");
        flags.set(key(uuid, payload.mode), JSON.parse(JSON.stringify(payload)));
        attested.set(key(uuid, payload.mode), userId);
      },
      clearProposal: async (uuid, mode) => {
        if (!owns(userId, uuid)) throw new Error("server: user cannot update this actor");
        if (failures.clearProposal > 0) {
          failures.clearProposal -= 1;
          throw new Error("simulated flag write failure");
        }
        flags.delete(key(uuid, mode));
        attested.delete(key(uuid, mode));
      },
      userOwnsActor: (id, uuid) => owns(id, uuid),
      autoAccept: () => autoAccept,
    };
    return new ActivityController(ports);
  }

  return {
    client,
    flags,
    owners,
    failures,
    attested,
    state: (): WorldState => client(GM_USER).snapshot().load.state,
    /** A client writing raw data to a flag it is allowed to write, bypassing the module's own UI. */
    forgeFlag: (uuid: string, mode: ActivityMode, raw: unknown, byUser: string | null = PLAYER_ONE) => {
      flags.set(key(uuid, mode), raw);
      if (byUser) attested.set(key(uuid, mode), byUser);
      else attested.delete(key(uuid, mode));
    },
    setActiveGM: (id: string) => (activeGM = id),
    corrupt: () => (stored = { schemaVersion: 1, revision: "x" }),
    setAutoAccept: (value: boolean) => (autoAccept = value),
    setTime: (value: number) => (time = value),
  };
}

describe("GM assignment workflow", () => {
  it("assigns, pauses, resumes and finishes a track-only activity", async () => {
    const world = makeWorld();
    const gm = world.client(GM_USER);
    const { assignmentId } = await gm.assign(PARTY_A, VALEROS, "pf2e.defend", NONE);
    await gm.transition(PARTY_A, assignmentId!, "paused", 0);
    await gm.transition(PARTY_A, assignmentId!, "active", 1);
    await gm.transition(PARTY_A, assignmentId!, "resolved", 2);
    const state = world.state();
    expect(state.rosterStates[PARTY_A]!.assignments[assignmentId!]).toMatchObject({ status: "resolved", revision: 3 });
    expect(state.history.map((h) => h.kind)).toEqual(["assigned", "status-changed", "status-changed", "status-changed"]);
    expect(state.history.every((h) => h.userId === GM_USER)).toBe(true);
  });

  it("uses world time, not wall-clock time, for start and due", async () => {
    const world = makeWorld();
    world.setTime(86_400);
    await world.client(GM_USER).assign(PARTY_A, KYRA, "pf2e.treat-wounds", NONE);
    expect(currentIn(world.state(), PARTY_A, KYRA, "exploration")).toMatchObject({ start: 86_400, due: 87_000 });
  });

  it("rejects a second GM acting on an outdated row", async () => {
    const world = makeWorld();
    const first = world.client(GM_USER);
    const second = world.client("GMUSER0000000002");
    const { assignmentId } = await first.assign(PARTY_A, VALEROS, "pf2e.defend", NONE);
    await first.transition(PARTY_A, assignmentId!, "paused", 0);
    await expect(second.transition(PARTY_A, assignmentId!, "cancelled", 0)).rejects.toMatchObject({ code: "stale-revision" });
    await expect(second.assign(PARTY_A, VALEROS, "pf2e.scout", NONE)).rejects.toMatchObject({ code: "stale-revision" });
  });

  it("will not assign to an actor outside the roster", async () => {
    const world = makeWorld();
    await expect(world.client(GM_USER).assign(PARTY_A, EZREN, "pf2e.scout", NONE)).rejects.toMatchObject({ code: "not-a-member" });
  });
});

describe("players cannot make privileged changes (A4)", () => {
  it("refuses every GM operation for a player, and nothing is written", async () => {
    const world = makeWorld();
    const gm = world.client(GM_USER);
    const { assignmentId } = await gm.assign(PARTY_A, VALEROS, "pf2e.defend", NONE);
    const before = JSON.stringify(world.state());
    const player = world.client(PLAYER_ONE);
    expect(player.canWrite).toBe(false);

    await expect(player.assign(PARTY_A, VALEROS, "pf2e.scout", { assignmentId: assignmentId!, revision: 0 })).rejects.toMatchObject({ code: "not-permitted" });
    await expect(player.transition(PARTY_A, assignmentId!, "resolved", 0)).rejects.toMatchObject({ code: "not-permitted" });
    await expect(player.createRoster("Mine", [VALEROS])).rejects.toMatchObject({ code: "not-permitted" });
    await expect(player.deleteRoster("ANYROSTER0000001")).rejects.toMatchObject({ code: "not-permitted" });
    await expect(player.backUpAndReset()).rejects.toMatchObject({ code: "not-permitted" });
    await expect(player.setPrivateNote(assignmentId!, "x")).rejects.toMatchObject({ code: "not-permitted" });
    world.forgeFlag(VALEROS, "exploration", proposal());
    await expect(player.acceptProposal(PARTY_A, VALEROS, "exploration")).rejects.toMatchObject({ code: "not-permitted" });
    await expect(player.rejectProposal(PARTY_A, VALEROS, "exploration")).rejects.toMatchObject({ code: "not-permitted" });

    expect(JSON.stringify(world.state())).toBe(before);
    expect(player.privateNotes()).toEqual({});
  });

  it("does not let a player propose for a character they do not own", async () => {
    const world = makeWorld();
    await expect(world.client(PLAYER_ONE).propose(PARTY_A, KYRA, "pf2e.search")).rejects.toMatchObject({ code: "not-permitted" });
    expect(world.flags.size).toBe(0);
  });

  it("does not let a player withdraw someone else's proposal", async () => {
    const world = makeWorld();
    await world.client(PLAYER_TWO).propose(PARTY_A, KYRA, "pf2e.search");
    await expect(world.client(PLAYER_ONE).withdraw(KYRA, "exploration")).rejects.toMatchObject({ code: "not-permitted" });
    expect(world.flags.size).toBe(1);
  });
});

describe("proposal review workflow (A4)", () => {
  it("player proposes, GM sees it, accepts, and the proposal is cleared", async () => {
    const world = makeWorld();
    const proposalId = await world.client(PLAYER_ONE).propose(PARTY_A, VALEROS, "pf2e.scout");
    // Nothing changes until a GM acts.
    expect(currentIn(world.state(), PARTY_A, VALEROS, "exploration")).toBeNull();

    const gm = world.client(GM_USER);
    expect(gm.snapshot().proposals).toHaveLength(1);
    await gm.acceptProposal(PARTY_A, VALEROS, "exploration");

    expect(currentIn(world.state(), PARTY_A, VALEROS, "exploration")).toMatchObject({ activityId: "pf2e.scout", originUserId: PLAYER_ONE });
    expect(world.state().processedProposals).toEqual([proposalId]);
    expect(world.flags.size).toBe(0);
  });

  it("applies a forged actor UUID to nobody: the request is rejected as written", async () => {
    const world = makeWorld();
    // Player One owns Valeros and writes a proposal there that names Kyra.
    world.forgeFlag(VALEROS, "exploration", { ...proposal(), actorUuid: KYRA });
    const gm = world.client(GM_USER);
    await expect(gm.acceptProposal(PARTY_A, VALEROS, "exploration")).rejects.toMatchObject({ code: "unexpected-field" });
    expect(currentIn(world.state(), PARTY_A, KYRA, "exploration")).toBeNull();
    expect(currentIn(world.state(), PARTY_A, VALEROS, "exploration")).toBeNull();

    await gm.rejectProposal(PARTY_A, VALEROS, "exploration");
    expect(world.flags.size).toBe(0);
    expect(world.state().history.at(-1)).toMatchObject({ kind: "proposal-rejected", reasonCode: "unexpected-field", actorUuid: VALEROS });
  });

  it("rejects a stale proposal after the GM changed the character's activity", async () => {
    const world = makeWorld();
    await world.client(PLAYER_ONE).propose(PARTY_A, VALEROS, "pf2e.scout");
    const gm = world.client(GM_USER);
    await gm.assign(PARTY_A, VALEROS, "pf2e.defend", NONE);
    await expect(gm.acceptProposal(PARTY_A, VALEROS, "exploration")).rejects.toMatchObject({ code: "stale" });
    expect(currentIn(world.state(), PARTY_A, VALEROS, "exploration")?.activityId).toBe("pf2e.defend");
  });

  it("rejects a proposal made before the GM replaced the activity with another (same revision number)", async () => {
    // Regression for a bug found in runtime QA.
    const world = makeWorld();
    const gm = world.client(GM_USER);
    await gm.assign(PARTY_A, VALEROS, "pf2e.scout", NONE);
    await world.client(PLAYER_ONE).propose(PARTY_A, VALEROS, "pf2e.hustle");
    const before = currentIn(world.state(), PARTY_A, VALEROS, "exploration")!;
    await gm.assign(PARTY_A, VALEROS, "pf2e.defend", { assignmentId: before.id, revision: before.revision });
    expect(currentIn(world.state(), PARTY_A, VALEROS, "exploration")).toMatchObject({ activityId: "pf2e.defend", revision: 0 });

    await expect(gm.acceptProposal(PARTY_A, VALEROS, "exploration")).rejects.toMatchObject({ code: "stale" });
    expect(currentIn(world.state(), PARTY_A, VALEROS, "exploration")?.activityId).toBe("pf2e.defend");
    await gm.rejectProposal(PARTY_A, VALEROS, "exploration");
    expect(world.state().history.at(-1)).toMatchObject({ kind: "proposal-rejected", reasonCode: "stale" });
  });

  it("rejects a second GM replacing an activity that was already replaced", async () => {
    const world = makeWorld();
    const first = world.client(GM_USER);
    const second = world.client("GMUSER0000000002");
    const { assignmentId } = await first.assign(PARTY_A, VALEROS, "pf2e.scout", NONE);
    const seenByBoth = { assignmentId, revision: 0 };
    await first.assign(PARTY_A, VALEROS, "pf2e.defend", seenByBoth);
    await expect(second.assign(PARTY_A, VALEROS, "pf2e.search", seenByBoth)).rejects.toMatchObject({ code: "stale-revision" });
    expect(currentIn(world.state(), PARTY_A, VALEROS, "exploration")?.activityId).toBe("pf2e.defend");
  });

  it("does not let a player create a request while stored state is unreadable", async () => {
    const world = makeWorld();
    world.corrupt();
    await expect(world.client(PLAYER_ONE).propose(PARTY_A, VALEROS, "pf2e.scout")).rejects.toMatchObject({ code: "store-corrupt" });
    expect(world.flags.size).toBe(0);
  });

  it("handles junk written straight into the flag", async () => {
    const world = makeWorld();
    const gm = world.client(GM_USER);
    for (const junk of ["<script>", 42, [], { schema: 1 }, { ...proposal(), baseRevision: Number.NaN }]) {
      world.forgeFlag(VALEROS, "exploration", junk);
      await expect(gm.acceptProposal(PARTY_A, VALEROS, "exploration")).rejects.toMatchObject({ name: "DomainError" });
      await gm.rejectProposal(PARTY_A, VALEROS, "exploration");
      expect(world.flags.size).toBe(0);
    }
    expect(Object.keys(world.state().rosterStates[PARTY_A]?.assignments ?? {})).toHaveLength(0);
    expect(world.state().history.every((h) => h.kind === "proposal-rejected")).toBe(true);
  });

  it("drops the attested author if that user no longer owns the actor", async () => {
    const world = makeWorld();
    await world.client(PLAYER_ONE).propose(PARTY_A, VALEROS, "pf2e.scout");
    world.owners.set(VALEROS, new Set([PLAYER_TWO]));
    await world.client(GM_USER).acceptProposal(PARTY_A, VALEROS, "exploration");
    expect(currentIn(world.state(), PARTY_A, VALEROS, "exploration")?.originUserId).toBeNull();
  });

  it("records an author as unknown when this client did not see the write (after a reload)", async () => {
    const world = makeWorld();
    world.forgeFlag(VALEROS, "exploration", proposal(), null);
    await world.client(GM_USER).acceptProposal(PARTY_A, VALEROS, "exploration");
    expect(currentIn(world.state(), PARTY_A, VALEROS, "exploration")?.originUserId).toBeNull();
  });

  it("lets the owner withdraw a pending proposal", async () => {
    const world = makeWorld();
    const player = world.client(PLAYER_ONE);
    await player.propose(PARTY_A, VALEROS, "pf2e.scout");
    await player.withdraw(VALEROS, "exploration");
    expect(world.flags.size).toBe(0);
    await expect(world.client(GM_USER).acceptProposal(PARTY_A, VALEROS, "exploration")).rejects.toMatchObject({ code: "missing-proposal" });
  });
});

describe("partial failure and replay (B3)", () => {
  it("never applies a proposal twice when clearing it fails after the state write", async () => {
    const world = makeWorld();
    await world.client(PLAYER_ONE).propose(PARTY_A, VALEROS, "pf2e.scout");
    const gm = world.client(GM_USER);

    world.failures.clearProposal = 1;
    await expect(gm.acceptProposal(PARTY_A, VALEROS, "exploration")).rejects.toThrow("simulated flag write failure");
    // The assignment exists once; the proposal is still sitting on the actor.
    expect(Object.keys(world.state().rosterStates[PARTY_A]!.assignments)).toHaveLength(1);
    expect(world.flags.size).toBe(1);

    // A second click, and the background pass, must both be harmless.
    await gm.acceptProposal(PARTY_A, VALEROS, "exploration");
    await gm.processPending();
    expect(Object.keys(world.state().rosterStates[PARTY_A]!.assignments)).toHaveLength(1);
    expect(world.state().history.filter((h) => h.kind === "proposal-accepted")).toHaveLength(1);
    expect(world.flags.size).toBe(0);
  });

  it("leaves the proposal pending when the state write fails, so it can simply be retried", async () => {
    const world = makeWorld();
    await world.client(PLAYER_ONE).propose(PARTY_A, VALEROS, "pf2e.scout");
    const gm = world.client(GM_USER);
    world.failures.stateWrite = 1;
    await expect(gm.acceptProposal(PARTY_A, VALEROS, "exploration")).rejects.toThrow("simulated state write failure");
    expect(world.flags.size).toBe(1);
    expect(world.state().rosterStates[PARTY_A]).toBeUndefined();

    await gm.acceptProposal(PARTY_A, VALEROS, "exploration");
    expect(Object.keys(world.state().rosterStates[PARTY_A]!.assignments)).toHaveLength(1);
    expect(world.flags.size).toBe(0);
  });

  it("tidies an already-processed proposal left behind by an interrupted session", async () => {
    const world = makeWorld();
    const proposalId = await world.client(PLAYER_ONE).propose(PARTY_A, VALEROS, "pf2e.scout");
    const gm = world.client(GM_USER);
    world.failures.clearProposal = 1;
    await expect(gm.rejectProposal(PARTY_A, VALEROS, "exploration")).rejects.toThrow();
    expect(world.state().processedProposals).toEqual([proposalId]);
    expect(world.flags.size).toBe(1);

    await world.client(GM_USER).processPending();
    expect(world.flags.size).toBe(0);
    expect(world.state().history.filter((h) => h.kind === "proposal-rejected")).toHaveLength(1);
  });
});

describe("automatic acceptance", () => {
  it("is off by default: proposals wait for a GM", async () => {
    const world = makeWorld();
    await world.client(PLAYER_ONE).propose(PARTY_A, VALEROS, "pf2e.scout");
    await world.client(GM_USER).processPending();
    expect(world.flags.size).toBe(1);
    expect(currentIn(world.state(), PARTY_A, VALEROS, "exploration")).toBeNull();
  });

  it("when enabled, only the active GM processes, and only valid proposals", async () => {
    const world = makeWorld();
    world.setAutoAccept(true);
    await world.client(PLAYER_ONE).propose(PARTY_A, VALEROS, "pf2e.scout");
    world.forgeFlag(MERISIEL, "exploration", { ...proposal({ id: "PROPOSAL00000002" }), status: "resolved" });

    // A second, non-active GM client does nothing.
    await world.client("GMUSER0000000002").processPending();
    expect(currentIn(world.state(), PARTY_A, VALEROS, "exploration")).toBeNull();
    // A player client does nothing.
    await world.client(PLAYER_ONE).processPending();
    expect(currentIn(world.state(), PARTY_A, VALEROS, "exploration")).toBeNull();

    await world.client(GM_USER).processPending();
    expect(currentIn(world.state(), PARTY_A, VALEROS, "exploration")?.activityId).toBe("pf2e.scout");
    // The invalid proposal is neither applied nor silently discarded: it waits for a GM to look at it.
    expect(currentIn(world.state(), PARTY_A, MERISIEL, "exploration")).toBeNull();
    expect([...world.flags.keys()]).toEqual([`${MERISIEL}|exploration`]);
  });
});

describe("custom rosters", () => {
  it("lets a GM track actors that are not in a party", async () => {
    const world = makeWorld();
    const gm = world.client(GM_USER);
    const key = await gm.createRoster("Hirelings", [EZREN]);
    expect(key).toMatch(/^roster:/);
    expect(world.state().rosters[key!.slice(7)]).toMatchObject({ name: "Hirelings", actorUuids: [EZREN] });
    await gm.updateRoster(key!.slice(7), "Retainers", [EZREN, KYRA]);
    await gm.deleteRoster(key!.slice(7));
    expect(world.state().rosters).toEqual({});
  });
});

describe("public status for other modules", () => {
  it("shows a player only rosters they belong to", async () => {
    const world = makeWorld();
    const gm = world.client(GM_USER);
    await gm.assign(PARTY_A, VALEROS, "pf2e.defend", NONE);
    await gm.assign(PARTY_B, EZREN, "pf2e.search", NONE);

    const forGM = buildPublicStatus(gm.snapshot(), { userId: GM_USER, isGM: true }, "party");
    expect(forGM.assignments.map((a) => a.actorUuid).sort()).toEqual([EZREN, VALEROS].sort());

    const forPlayerOne = buildPublicStatus(world.client(PLAYER_ONE).snapshot(), { userId: PLAYER_ONE, isGM: false }, "party");
    expect(forPlayerOne.assignments.map((a) => a.actorUuid)).toEqual([VALEROS]);
    expect(JSON.stringify(forPlayerOne)).not.toContain(EZREN);
  });
});

describe("AttestationTracker", () => {
  const flagKey = PROPOSAL_FLAG_KEYS.exploration;
  const fakeActor = (flag: unknown) =>
    ({ uuid: VALEROS, flags: { [MODULE_ID]: flag === undefined ? {} : { [flagKey]: flag } } }) as unknown as FoundryActor;

  it("remembers the server-reported author for the proposal it saw written", () => {
    const tracker = new AttestationTracker();
    const raw = proposal();
    tracker.observe(fakeActor(raw), { flags: { [MODULE_ID]: { [flagKey]: raw } } }, PLAYER_ONE);
    expect(tracker.lookup(VALEROS, "exploration", raw)).toBe(PLAYER_ONE);
  });

  it("does not attribute a different proposal to that author", () => {
    const tracker = new AttestationTracker();
    const raw = proposal();
    tracker.observe(fakeActor(raw), { flags: { [MODULE_ID]: { [flagKey]: raw } } }, PLAYER_ONE);
    expect(tracker.lookup(VALEROS, "exploration", proposal({ id: "PROPOSAL00000002" }))).toBeNull();
    expect(tracker.lookup(VALEROS, "downtime", raw)).toBeNull();
    expect(tracker.lookup(KYRA, "exploration", raw)).toBeNull();
  });

  it("ignores updates that did not touch the proposal slot, and forgets on removal", () => {
    const tracker = new AttestationTracker();
    const raw = proposal();
    tracker.observe(fakeActor(raw), { name: "Renamed" }, PLAYER_TWO);
    tracker.observe(fakeActor(raw), { flags: { "other-module": { x: 1 } } }, PLAYER_TWO);
    expect(tracker.lookup(VALEROS, "exploration", raw)).toBeNull();

    tracker.observe(fakeActor(raw), { flags: { [MODULE_ID]: { [flagKey]: raw } } }, PLAYER_ONE);
    tracker.observe(fakeActor(undefined), { flags: { [MODULE_ID]: { [flagKey]: null } } }, GM_USER);
    expect(tracker.lookup(VALEROS, "exploration", raw)).toBeNull();
  });
});
