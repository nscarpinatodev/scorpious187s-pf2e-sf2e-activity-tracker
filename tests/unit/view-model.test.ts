import { describe, expect, it } from "vitest";
import { evaluateEnvironment } from "../../src/adapters/foundry.ts";
import { formatDuration } from "../../src/domain/format.ts";
import { acceptProposal, assignActivity, rejectProposal, transitionAssignment } from "../../src/domain/operations.ts";
import type { WorldState } from "../../src/domain/types.ts";
import type { PlayerVisibility, RosterSnapshot, Viewer } from "../../src/domain/visibility.ts";
import { buildManagerView, visibleHistory, type SlotProposal, type ViewInput } from "../../src/ui/manager/view-model.ts";
import {
  actor,
  contextFactory,
  emptyState,
  EZREN,
  GM_USER,
  KYRA,
  localizeEcho,
  makeRegistry,
  MERISIEL,
  PARTY_A,
  PARTY_B,
  PLAYER_ONE,
  proposal,
  roster,
  VALEROS,
} from "../fixtures/helpers.ts";

const registry = makeRegistry();
const SCOUT_UUID = registry.get("pf2e.scout")!.rules.compendiumUuid!;
const AVOID_NOTICE_UUID = registry.get("pf2e.avoid-notice")!.rules.compendiumUuid!;

const GM: Viewer = { userId: GM_USER, isGM: true };
const PLAYER: Viewer = { userId: PLAYER_ONE, isGM: false };

/** Rosters as the given kind of viewer would snapshot them. Player One owns Valeros only. */
function rosters(forGM: boolean): RosterSnapshot[] {
  const own = { isOwner: true, canObserve: true };
  return [
    roster(PARTY_A, "Party A", [
      actor(VALEROS, "Valeros", forGM ? own : own),
      actor(KYRA, "Kyra", forGM ? own : {}),
      actor(MERISIEL, "Merisiel", forGM ? own : { canObserve: true }),
    ]),
    roster(PARTY_B, "Party B", [actor(EZREN, "Ezren", forGM ? own : {})]),
  ];
}

function input(overrides: Partial<ViewInput> & { viewer: Viewer }): ViewInput {
  const isGM = overrides.viewer.isGM;
  return {
    state: emptyState(),
    storeStatus: "ok",
    storeProblem: null,
    canWrite: isGM,
    rosters: rosters(isGM),
    selectedRosterKey: null,
    policy: "party",
    registry,
    proposals: [],
    worldTime: 1000,
    capabilities: [],
    privateNotes: {},
    localize: localizeEcho,
    userName: (id) => `user:${id}`,
    formatTimestamp: (iso) => iso,
    showWorldClock: true,
    formatWorldClock: (seconds) => `clock@${seconds}`,
    ...overrides,
  };
}

function seeded(): WorldState {
  const ctx = contextFactory();
  let state = assignActivity(emptyState(), { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.scout", memberUuids: [VALEROS, KYRA, MERISIEL] }, ctx.next(), registry).state;
  state = assignActivity(state, { rosterKey: PARTY_A, actorUuid: KYRA, activityId: "pf2e.treat-wounds", memberUuids: [VALEROS, KYRA, MERISIEL] }, ctx.next(), registry).state;
  state = assignActivity(state, { rosterKey: PARTY_B, actorUuid: EZREN, activityId: "pf2e.search", memberUuids: [EZREN] }, ctx.next(), registry).state;
  return state;
}

describe("manager view: GM", () => {
  it("lists every roster and offers assignment controls", () => {
    const view = buildManagerView(input({ viewer: GM, state: seeded() }));
    expect(view.rosters.map((r) => r.name)).toEqual(["Party A", "Party B"]);
    expect(view.selectedRosterKey).toBe(PARTY_A);
    const members = view.modes.exploration.members;
    expect(members.map((m) => m.name)).toEqual(["Valeros", "Kyra", "Merisiel"]);
    expect(members.every((m) => m.canAssign && m.canAct && !m.canPropose)).toBe(true);
    expect(view.modes.exploration.actionLabel).toBe("PF2EAM.Action.assign");
    expect(members[0]!.current).toMatchObject({ activityLabel: "PF2EAM.Activity.scout", status: "active", canPause: true, canComplete: true, canCancel: true, canResume: false });
    expect(members[0]!.baseRevision).toBe("0");
    expect(members[2]!.current).toBeNull();
    expect(members[2]!.baseRevision).toBe("");
  });

  it("labels pf2e sources as Remaster", () => {
    const view = buildManagerView(input({ viewer: GM }));
    expect(view.library.every((row) => row.remaster === true)).toBe(true);
  });

  it("labels each built-in activity with its real automation level", () => {
    const view = buildManagerView(input({ viewer: GM, state: seeded() }));
    expect(view.library).toHaveLength(registry.all().length);
    for (const row of view.library) {
      expect(row.automationLabel).toBe(`PF2EAM.Automation.${registry.get(row.id)!.automation}`);
    }
    expect(view.library.some((row) => row.automationLabel === "PF2EAM.Automation.track-only")).toBe(true);
    expect(view.library.some((row) => row.automationLabel === "PF2EAM.Automation.assisted")).toBe(true);
    const current = view.modes.exploration.members[0]!.current!;
    const seededActivity = seeded().rosterStates[Object.keys(seeded().rosterStates)[0]!]!.assignments[current.id]!.activityId;
    expect(current.automationLabel).toBe(`PF2EAM.Automation.${registry.get(seededActivity)!.automation}`);
  });

  it("shows time remaining from the world clock without changing status when time is up", () => {
    const state = seeded();
    const kyra = (worldTime: number) => buildManagerView(input({ viewer: GM, state, worldTime })).modes.exploration.members[1]!.current!;
    expect(kyra(1000)).toMatchObject({ timeElapsed: false, status: "active" });
    expect(kyra(1000).timeLabel).toContain("PF2EAM.Time.remaining");
    expect(kyra(1599)).toMatchObject({ timeElapsed: false });
    // An elapsed timer is not an automatic success: the assignment is still active.
    expect(kyra(1600)).toMatchObject({ timeElapsed: true, status: "active", timeLabel: "PF2EAM.Time.elapsed" });
    // A world-time rewind just shows more time left; nothing is undone.
    expect(kyra(400)).toMatchObject({ timeElapsed: false, status: "active" });
  });

  it("surfaces unimplemented feats for Treat Wounds, whose requirements it checks itself", () => {
    const view = buildManagerView(input({ viewer: GM, state: seeded() }));
    const kyra = view.modes.exploration.members[1]!.current!;
    // Assisted: the toolkit is checked by the module, so it is not listed for confirming by hand.
    expect(kyra.prerequisites).toEqual([]);
    expect(kyra.unsupportedFeats).toContain("Ward Medic");
    expect(kyra.unsupportedFeats).not.toContain("Natural Medicine");
  });

  it("keeps the selected roster and isolates its members (A2)", () => {
    const view = buildManagerView(input({ viewer: GM, state: seeded(), selectedRosterKey: PARTY_B }));
    expect(view.selectedRosterKey).toBe(PARTY_B);
    expect(view.modes.exploration.members.map((m) => m.name)).toEqual(["Ezren"]);
    expect(JSON.stringify(view.modes)).not.toContain("Valeros");
  });

  it("falls back to the first roster when the selected one no longer exists", () => {
    const view = buildManagerView(input({ viewer: GM, selectedRosterKey: "Actor.DELETEDPARTY0001" }));
    expect(view.selectedRosterKey).toBe(PARTY_A);
  });

  it("shows activities of deleted actors as recoverable orphans (A2)", () => {
    const state = seeded();
    const withoutKyra = [
      roster(PARTY_A, "Party A", [actor(VALEROS, "Valeros", { isOwner: true }), actor(MERISIEL, "Merisiel", { isOwner: true })], [KYRA]),
    ];
    const view = buildManagerView(input({ viewer: GM, state, rosters: withoutKyra }));
    expect(view.missingMembers).toEqual([KYRA]);
    expect(view.modes.exploration.orphans).toHaveLength(1);
    expect(view.modes.exploration.orphans[0]).toMatchObject({ actorUuid: KYRA, activityLabel: "PF2EAM.Activity.treat-wounds", canCancel: true });
    // The orphan can actually be cancelled with the data the view exposes.
    const orphan = view.modes.exploration.orphans[0]!;
    const ctx = contextFactory({ worldTime: 2000 });
    const after = transitionAssignment(state, { rosterKey: PARTY_A, assignmentId: orphan.assignmentId, to: "cancelled", expectedRevision: orphan.revision }, { ...ctx.next(), operationId: "CANCELORPHAN0001" }, registry);
    expect(buildManagerView(input({ viewer: GM, state: after.state, rosters: withoutKyra })).modes.exploration.orphans).toHaveLength(0);
  });

  it("shows an unregistered activity as unknown instead of hiding it", () => {
    const state = seeded();
    Object.values(state.rosterStates[PARTY_A]!.assignments).find((a) => a.actorUuid === VALEROS)!.activityId = "gone-module.thing";
    const current = buildManagerView(input({ viewer: GM, state })).modes.exploration.members[0]!.current!;
    expect(current.known).toBe(false);
    expect(current.activityLabel).toContain("PF2EAM.UnknownActivity");
  });

  it("compares with the character sheet's own exploration activities without claiming more", () => {
    const state = seeded();
    const withNative = (native: { name: string; sourceUuid: string | null }[] | null) => [
      roster(PARTY_A, "Party A", [
        actor(VALEROS, "Valeros", { isOwner: true, nativeExploration: native && native.map((n, i) => ({ itemId: `item${i}`, ...n })) }),
        actor(MERISIEL, "Merisiel", { isOwner: true, nativeExploration: native && native.map((n, i) => ({ itemId: `item${i}`, ...n })) }),
      ]),
    ];
    const sync = (native: Parameters<typeof withNative>[0], index: number) =>
      buildManagerView(input({ viewer: GM, state, rosters: withNative(native) })).modes.exploration.members[index]!.native!.sync;

    expect(sync([{ name: "Scout", sourceUuid: SCOUT_UUID }], 0)).toBe("in-sync");
    expect(sync([{ name: "Avoid Notice", sourceUuid: AVOID_NOTICE_UUID }], 0)).toBe("differs");
    expect(sync([{ name: "Scout (renamed copy)", sourceUuid: null }], 0)).toBe("differs");
    expect(sync([], 0)).toBe("differs");
    const emptySheet = buildManagerView(input({ viewer: GM, state, rosters: withNative([]) })).modes.exploration.members[0]!.native!;
    expect(emptySheet.syncLabel).toBe("PF2EAM.Native.differsEmpty");
    expect(sync(null, 0)).toBe("unsupported");
    // Merisiel has no module assignment.
    expect(sync([{ name: "Scout", sourceUuid: SCOUT_UUID }], 1)).toBe("native-only");
    expect(sync([], 1)).toBe("none");
  });

  it("only shows the sheet comparison on the exploration tab", () => {
    const view = buildManagerView(input({ viewer: GM, state: seeded() }));
    expect(view.modes.exploration.members.some((m) => m.native !== null)).toBe(true);
    expect(view.modes.downtime.members.every((m) => m.native === null)).toBe(true);
  });

  it("does not judge the sheet against a timed task (found in runtime QA)", () => {
    // Kyra is doing Treat Wounds, which is not a travel activity the sheet could match.
    const state = seeded();
    const kyra = (native: { name: string; sourceUuid: string | null }[]) =>
      buildManagerView(
        input({
          viewer: GM,
          state,
          rosters: [roster(PARTY_A, "Party A", [actor(KYRA, "Kyra", { isOwner: true, nativeExploration: native.map((n, i) => ({ itemId: `i${i}`, ...n })) })])],
        }),
      ).modes.exploration.members[0]!.native;
    expect(kyra([])).toBeNull();
    expect(kyra([{ name: "Search", sourceUuid: null }])).toMatchObject({ sync: "listed", activities: ["Search"] });
  });

  it("carries the current assignment's ID and revision for the next request", () => {
    const state = seeded();
    const valeros = Object.values(state.rosterStates[PARTY_A]!.assignments).find((a) => a.actorUuid === VALEROS)!;
    const members = buildManagerView(input({ viewer: GM, state })).modes.exploration.members;
    expect(members[0]).toMatchObject({ baseAssignmentId: valeros.id, baseRevision: "0" });
    expect(members[2]).toMatchObject({ baseAssignmentId: "", baseRevision: "" });
  });

  it("shows the system clock's time of day in history, and how long ago when it is a day or more", () => {
    const state = seeded();
    const sameDay = buildManagerView(input({ viewer: GM, state, worldTime: 1000 + 3600 })).history[0]!;
    expect(sameDay.worldTimeLabel).toBe("clock@1000");
    const later = buildManagerView(input({ viewer: GM, state, worldTime: 1000 + 2 * 86400 })).history[0]!;
    expect(later.worldTimeLabel).toContain("clock@1000");
    expect(later.worldTimeLabel).toContain("PF2EAM.History.earlier");
    const rewound = buildManagerView(input({ viewer: GM, state, worldTime: 1000 - 2 * 86400 })).history[0]!;
    expect(rewound.worldTimeLabel).toContain("PF2EAM.History.later");
  });

  it("offers downtime activities only on the downtime tab", () => {
    const view = buildManagerView(input({ viewer: GM }));
    const ids = (mode: "exploration" | "downtime") => view.modes[mode].groups.flatMap((g) => g.options.map((o) => o.id));
    expect(ids("downtime")).toContain("pf2e.earn-income");
    expect(ids("downtime")).not.toContain("pf2e.scout");
    expect(ids("exploration")).toContain("pf2e.treat-wounds");
    expect(ids("exploration")).not.toContain("pf2e.craft");
  });

  it("marks proposals as acceptable or not, with the reason", () => {
    const proposals: SlotProposal[] = [
      { actorUuid: MERISIEL, slot: "exploration", raw: proposal(), attestedUserId: PLAYER_ONE },
      { actorUuid: VALEROS, slot: "exploration", raw: proposal({ id: "PROPOSAL00000002", activityId: "pf2e.defend" }), attestedUserId: PLAYER_ONE },
      { actorUuid: KYRA, slot: "exploration", raw: { ...proposal({ id: "PROPOSAL00000003" }), actorUuid: EZREN }, attestedUserId: null },
    ];
    const members = buildManagerView(input({ viewer: GM, state: seeded(), proposals })).modes.exploration.members;
    const byName = Object.fromEntries(members.map((m) => [m.name, m.proposal]));
    expect(byName.Merisiel).toMatchObject({ valid: true, canAccept: true, canReject: true, activityLabel: "PF2EAM.Activity.scout" });
    expect(byName.Merisiel!.proposedByLabel).toContain(`user:${PLAYER_ONE}`);
    // Valeros already has an activity the proposal did not account for.
    expect(byName.Valeros).toMatchObject({ valid: false, canAccept: false, canReject: true, problemLabel: "PF2EAM.Rejection.stale" });
    expect(byName.Kyra).toMatchObject({ valid: false, canAccept: false, problemLabel: "PF2EAM.Rejection.unexpected-field", proposedByLabel: null });
  });

  it("becomes read-only, with the reason, when stored state is unsafe to write", () => {
    const corrupt = buildManagerView(input({ viewer: GM, storeStatus: "corrupt", storeProblem: "bad revision", canWrite: false }));
    expect(corrupt).toMatchObject({ readOnlyLabel: "PF2EAM.Store.corrupt", showRecovery: true, storeProblem: "bad revision" });
    expect(corrupt.modes.exploration.members.every((m) => !m.canAssign && !m.canAct)).toBe(true);

    const newer = buildManagerView(input({ viewer: GM, storeStatus: "newer", canWrite: false }));
    expect(newer).toMatchObject({ readOnlyLabel: "PF2EAM.Store.newer", showRecovery: false });

    const assistant = buildManagerView(input({ viewer: GM, canWrite: false }));
    expect(assistant.readOnlyLabel).toBe("PF2EAM.Store.noPermission");
  });

  it("shows private notes to the GM", () => {
    const state = seeded();
    const id = Object.values(state.rosterStates[PARTY_A]!.assignments).find((a) => a.actorUuid === VALEROS)!.id;
    const view = buildManagerView(input({ viewer: GM, state, privateNotes: { [id]: "the door is trapped" } }));
    expect(view.modes.exploration.members[0]!.current!.privateNote).toBe("the door is trapped");
  });
});

describe("manager view: player (A2)", () => {
  const playerInput = (overrides: Partial<ViewInput> = {}) => input({ viewer: PLAYER, state: seeded(), ...overrides });

  it("lists only rosters the player belongs to", () => {
    const view = buildManagerView(playerInput());
    expect(view.rosters.map((r) => r.name)).toEqual(["Party A"]);
    expect(JSON.stringify(view)).not.toContain("Ezren");
    expect(JSON.stringify(view)).not.toContain(EZREN);
  });

  it("cannot be pointed at a roster the player does not belong to", () => {
    const view = buildManagerView(playerInput({ selectedRosterKey: PARTY_B }));
    expect(view.selectedRosterKey).toBe(PARTY_A);
  });

  it("offers propose only for owned characters, and no GM controls anywhere", () => {
    const view = buildManagerView(playerInput());
    const members = view.modes.exploration.members;
    expect(members.map((m) => [m.name, m.canAct, m.canPropose, m.canAssign])).toEqual([
      ["Valeros", true, true, false],
      ["Kyra", false, false, false],
      ["Merisiel", false, false, false],
    ]);
    expect(view.modes.exploration.actionLabel).toBe("PF2EAM.Action.propose");
    for (const member of members) {
      if (!member.current) continue;
      expect(member.current).toMatchObject({ canPause: false, canResume: false, canComplete: false, canCancel: false });
    }
    expect(view.isGM).toBe(false);
    expect(view.library).toEqual([]);
    expect(view.capabilities).toEqual([]);
    expect(view.modes.exploration.orphans).toEqual([]);
    expect(view.missingMembers).toEqual([]);
    expect(view.showRecovery).toBe(false);
  });

  it("under the 'owned' policy shows only characters the player can observe", () => {
    const names = (policy: PlayerVisibility) => buildManagerView(playerInput({ policy })).modes.exploration.members.map((m) => m.name);
    expect(names("party")).toEqual(["Valeros", "Kyra", "Merisiel"]);
    expect(names("owned")).toEqual(["Valeros", "Merisiel"]);
  });

  it("never shows GM private notes or store diagnostics to a player", () => {
    const state = seeded();
    const notes = Object.fromEntries(Object.keys(state.rosterStates[PARTY_A]!.assignments).map((id) => [id, "SECRET-NOTE"]));
    const view = buildManagerView(playerInput({ state, privateNotes: notes, storeStatus: "corrupt", storeProblem: "SECRET-DIAGNOSTIC", canWrite: false }));
    expect(JSON.stringify(view)).not.toContain("SECRET-NOTE");
    expect(JSON.stringify(view)).not.toContain("SECRET-DIAGNOSTIC");
  });

  it("shows a player their own pending proposal but not another player's", () => {
    const state = seeded();
    const idOf = (uuid: string) => Object.values(state.rosterStates[PARTY_A]!.assignments).find((a) => a.actorUuid === uuid)!.id;
    const proposals: SlotProposal[] = [
      { actorUuid: VALEROS, slot: "exploration", raw: proposal({ baseAssignmentId: idOf(VALEROS), baseRevision: 0 }), attestedUserId: PLAYER_ONE },
      { actorUuid: KYRA, slot: "exploration", raw: proposal({ id: "PROPOSAL00000002", baseAssignmentId: idOf(KYRA), baseRevision: 0 }), attestedUserId: "PLAYER0000000002" },
    ];
    const members = buildManagerView(playerInput({ state, proposals })).modes.exploration.members;
    expect(members[0]!.proposal).toMatchObject({ valid: true, canWithdraw: true, canAccept: false, canReject: false });
    expect(members[1]!.proposal).toBeNull();
  });

  it("limits history to the player's rosters and hides which GM acted", () => {
    const ctx = contextFactory({ worldTime: 3000 });
    let state = seeded();
    state = rejectProposal(state, { rosterKey: PARTY_B, actorUuid: EZREN, proposalId: "PROPOSAL00000009", activityId: "pf2e.hustle", reasonCode: "declined", attestedUserId: null }, { ...ctx.next(), operationId: "REJECTPARTYB0001" }).state;
    state = acceptProposal(
      state,
      { rosterKey: PARTY_A, actorUuid: MERISIEL, slot: "exploration", raw: proposal(), memberUuids: [VALEROS, KYRA, MERISIEL], attestedUserId: PLAYER_ONE },
      { ...ctx.next(), operationId: "ACCEPTPARTYA0001" },
      registry,
    ).state;

    const gmEntries = visibleHistory({ state, viewer: GM, rosters: rosters(true), policy: "party" });
    expect(gmEntries).toHaveLength(state.history.length);
    expect(gmEntries.every((e) => e.userId === GM_USER)).toBe(true);

    const playerEntries = visibleHistory({ state, viewer: PLAYER, rosters: rosters(false), policy: "party" });
    expect(playerEntries.length).toBeGreaterThan(0);
    expect(playerEntries.every((e) => e.rosterKey === PARTY_A)).toBe(true);
    expect(playerEntries.every((e) => e.userId === null)).toBe(true);
    expect(JSON.stringify(playerEntries)).not.toContain(EZREN);

    const owned = visibleHistory({ state, viewer: PLAYER, rosters: rosters(false), policy: "owned" });
    expect(owned.some((e) => e.actorUuid === KYRA)).toBe(false);
    expect(owned.some((e) => e.actorUuid === VALEROS)).toBe(true);

    const view = buildManagerView(playerInput({ state }));
    expect(view.history).toHaveLength(playerEntries.length);
    expect(view.history[0]!.kindLabel).toBe("PF2EAM.History.proposal-accepted");
  });

  it("hides the time of day from players when the system hides its own clock from them", () => {
    const hidden = buildManagerView(playerInput({ showWorldClock: false }));
    expect(hidden.showClock).toBe(false);
    expect(hidden.history.every((row) => row.worldTimeLabel === "")).toBe(true);
    // Time left on a task is relative, not the time of day, and stays visible.
    expect(hidden.modes.exploration.members[1]!.current!.timeLabel).toContain("PF2EAM.Time.remaining");
    expect(buildManagerView(playerInput({ showWorldClock: true })).showClock).toBe(true);
  });

  it("offers no propose control while stored state cannot be read", () => {
    const view = buildManagerView(playerInput({ storeStatus: "corrupt", canWrite: false }));
    expect(view.modes.exploration.members.every((m) => !m.canAct && !m.canPropose)).toBe(true);
  });

  it("shows nothing at all to a player with no characters in any roster", () => {
    const stranger = buildManagerView(
      input({
        viewer: PLAYER,
        state: seeded(),
        rosters: [roster(PARTY_A, "Party A", [actor(VALEROS, "Valeros"), actor(KYRA, "Kyra")])],
      }),
    );
    expect(stranger.hasRosters).toBe(false);
    expect(stranger.selectedRosterKey).toBeNull();
    expect(stranger.modes.exploration.members).toEqual([]);
    expect(stranger.history).toEqual([]);
  });
});

describe("startup gate (A1)", () => {
  const supported = { systemId: "pf2e", systemVersion: "8.7.2", generation: 14, build: 371 };

  it("starts cleanly on the audited versions", () => {
    expect(evaluateEnvironment(supported)).toEqual({ supported: true, problems: [], warnings: [] });
  });

  it.each([
    ["another system", { ...supported, systemId: "dnd5e" }, "PF2EAM.Gate.wrongSystem"],
    ["Foundry v13", { ...supported, generation: 13 }, "PF2EAM.Gate.wrongGeneration"],
    ["Foundry v15", { ...supported, generation: 15 }, "PF2EAM.Gate.wrongGeneration"],
  ])("refuses to start on %s", (_label, info, key) => {
    const report = evaluateEnvironment(info);
    expect(report.supported).toBe(false);
    expect(report.problems.map((p) => p.key)).toContain(key);
  });

  it("starts on Starfinder 2e, judged against its own audited version", () => {
    expect(evaluateEnvironment({ ...supported, systemId: "sf2e", systemVersion: "1.7.2" })).toEqual({ supported: true, problems: [], warnings: [] });
    // PF2e's version number means nothing for SF2e.
    const wrong = evaluateEnvironment({ ...supported, systemId: "sf2e", systemVersion: "8.7.2" });
    expect(wrong.supported).toBe(true);
    expect(wrong.warnings).toEqual([{ key: "PF2EAM.Gate.untestedSystem", data: { system: "SF2e", version: "8.7.2", audited: "1.7.2" } }]);
  });

  it("warns, without blocking or claiming support, on versions it was not checked against", () => {
    const report = evaluateEnvironment({ ...supported, build: 372, systemVersion: "8.8.0" });
    expect(report.supported).toBe(true);
    expect(report.warnings.map((w) => w.key)).toEqual(["PF2EAM.Gate.untestedBuild", "PF2EAM.Gate.untestedSystem"]);
  });
});

describe("formatDuration", () => {
  it.each([
    [0, 'PF2EAM.Duration.seconds{"count":0}'],
    [45, 'PF2EAM.Duration.seconds{"count":45}'],
    [600, 'PF2EAM.Duration.minutes{"count":10}'],
    [3660, 'PF2EAM.Duration.hours{"count":1} PF2EAM.Duration.minutes{"count":1}'],
    [90_000, 'PF2EAM.Duration.days{"count":1} PF2EAM.Duration.hours{"count":1}'],
    [-5, 'PF2EAM.Duration.seconds{"count":0}'],
  ])("formats %i seconds", (seconds, expected) => {
    expect(formatDuration(seconds, localizeEcho)).toBe(expected);
  });
});

describe("the GM's inbox: everything players sent that waits for an answer", () => {
  const request = (actorUuid: string, slot: "exploration" | "downtime", activityId: string, id: string): SlotProposal => ({
    actorUuid,
    slot,
    raw: proposal({ id, mode: slot, activityId }),
    attestedUserId: PLAYER_ONE,
  });

  it("lists requests from every party and both tabs, whatever party and tab are showing", () => {
    const proposals = [request(VALEROS, "exploration", "pf2e.search", "PROPOSAL00000001"), request(EZREN, "downtime", "pf2e.subsist", "PROPOSAL00000002")];
    // Party A is selected; Ezren is in Party B and his request is for the other tab.
    const view = buildManagerView(input({ viewer: GM, proposals, selectedRosterKey: PARTY_A }));
    const by = `PF2EAM.History.requestedBy{"name":"user:${PLAYER_ONE}"}`;
    expect(view.inbox).toEqual([
      { kind: "request", rosterKey: PARTY_A, actorUuid: VALEROS, target: "exploration", label: "Valeros: PF2EAM.Activity.search", detail: `PF2EAM.Tab.exploration · ${by} · Party A` },
      { kind: "request", rosterKey: PARTY_B, actorUuid: EZREN, target: "downtime", label: "Ezren: PF2EAM.Activity.subsist", detail: `PF2EAM.Tab.downtime · ${by} · Party B` },
    ]);
  });

  it("lists downtime plans sent from the calendar", () => {
    const view = buildManagerView(input({ viewer: GM, calendarPlans: [{ rosterKey: PARTY_A, actorUuid: KYRA, attestedUserId: null }] }));
    expect(view.inbox).toEqual([{ kind: "plan", rosterKey: PARTY_A, actorUuid: KYRA, target: "calendar", label: "Kyra: PF2EAM.Inbox.plan", detail: "PF2EAM.Calendar.title · Party A" }]);
    expect(view.calendarPending).toBe(1);
  });

  it("still lists a request the GM cannot accept as it is, with what is wrong", () => {
    // A request based on an assignment that has since changed.
    const stale: SlotProposal = { actorUuid: VALEROS, slot: "exploration", raw: proposal({ baseAssignmentId: "GONE000000000001", baseRevision: 3 }), attestedUserId: null };
    const [item] = buildManagerView(input({ viewer: GM, proposals: [stale] })).inbox;
    expect(item).toMatchObject({ kind: "request", actorUuid: VALEROS });
    expect(item!.detail).toContain("PF2EAM.Rejection.stale");
  });

  it("lists a character once, even in two rosters, and is empty for players and when nothing waits", () => {
    const both = [roster(PARTY_A, "Party A", [actor(VALEROS, "Valeros")]), roster("roster:CUSTOM0000000001", "Shore party", [actor(VALEROS, "Valeros")])];
    const proposals = [request(VALEROS, "exploration", "pf2e.search", "PROPOSAL00000001")];
    expect(buildManagerView(input({ viewer: GM, rosters: both, proposals })).inbox).toHaveLength(1);
    expect(buildManagerView(input({ viewer: PLAYER, proposals })).inbox).toEqual([]);
    expect(buildManagerView(input({ viewer: GM })).inbox).toEqual([]);
  });
});
