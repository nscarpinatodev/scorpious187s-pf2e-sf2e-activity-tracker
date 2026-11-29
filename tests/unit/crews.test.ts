import { describe, expect, it } from "vitest";
import { SECONDS_PER_DAY } from "../../src/constants.ts";
import { addCrew, advanceCrews, crewCheck, removeCrew, resumeCrew, type CrewWorker } from "../../src/domain/crews.ts";
import { createEmptyState, loadState } from "../../src/domain/migrations.ts";
import { formatMoney } from "../../src/domain/money.ts";
import { cancelProjectInState, openDepositInState, saveTemplates, settleDepositsInState, startProject } from "../../src/domain/project-state.ts";
import type { ProjectTemplate } from "../../src/domain/projects.ts";
import { DomainError, type WorldState } from "../../src/domain/types.ts";
import { contextFactory, KYRA, PARTY_A } from "../fixtures/helpers.ts";

/**
 * Project crews: NPCs who work a project in the background, a work-day per world day. Pure domain
 * tests: no Foundry runtime.
 */

const NPC = "Actor.STEWARD000000001";
const DAY = SECONDS_PER_DAY;

const TEMPLATE: ProjectTemplate = {
  schema: 2,
  id: "CREWTEMPLATE0001",
  name: "Outpost",
  description: "",
  version: 1,
  houseRule: true,
  phases: [
    {
      id: "dig",
      name: "Dig",
      description: "",
      dependsOn: [],
      skills: ["athletics", "crafting"],
      dc: { type: "fixed", value: 15 },
      workDays: 4,
      checkEvery: 2,
      workByDegree: [-50, 0, 100, 150],
      materials: [],
      requirements: [],
      rewards: [{ type: "currency", copper: 100 }],
      requiredContributors: 1,
    },
    {
      id: "build",
      name: "Build",
      description: "",
      dependsOn: ["dig"],
      skills: ["crafting"],
      dc: { type: "fixed", value: 16 },
      workDays: 2,
      checkEvery: 2,
      workByDegree: [-50, 0, 100, 150],
      materials: [{ type: "currency", copper: 500 }],
      requirements: [],
      rewards: [],
      requiredContributors: 1,
    },
  ],
};

const none = () => 0;
const always = () => true;

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return "no-error";
}

function world() {
  const ctx = contextFactory({ worldTime: 0 });
  let state: WorldState = saveTemplates(createEmptyState(), [TEMPLATE], ctx.next(0)).state;
  const started = startProject(state, { templateId: TEMPLATE.id, rosterKey: PARTY_A, visibility: "public" }, ctx.next(0));
  state = started.state;
  const projectId = started.projectId!;
  const added = addCrew(state, { projectId, actorUuid: NPC, name: "Steward", phaseId: "dig", statistic: "athletics", carryOn: true, rewardsTo: KYRA, partyOnPhase: 0 }, ctx.next(0));
  return { ctx, state: added.state, projectId, crewId: added.crewId! };
}

const worker = (state: WorldState, id: string): CrewWorker => state.crews[id]!;
const advance = (state: WorldState, ctx: ReturnType<typeof contextFactory>, time: number, exists = always) => advanceCrews(state, { exists, party: none, money: formatMoney }, ctx.next(time));
const check = (state: WorldState, ctx: ReturnType<typeof contextFactory>, crewId: string, degree: 0 | 1 | 2 | 3, time: number) =>
  crewCheck(state, { crewId, degree, projectRevision: state.projects[state.crews[crewId]!.projectId]!.project.revision, party: none, money: formatMoney }, ctx.next(time));

describe("project crews: background work as world days pass", () => {
  it("banks one work-day per whole world day, from when the NPC started", () => {
    const w = world();
    expect(worker(w.state, w.crewId)).toMatchObject({ status: "working", banked: 0, since: 0, phaseId: "dig" });
    // Less than a day: nothing happens, nothing is written.
    expect(advance(w.state, w.ctx, DAY - 1).changed).toBe(false);
    const one = advance(w.state, w.ctx, DAY + 3600);
    expect(worker(one.state, w.crewId)).toMatchObject({ status: "working", banked: 1, since: DAY });
    expect(one.changes).toEqual([]);
  });

  it("tells the GM when a check is due, and keeps banking days while it waits", () => {
    const w = world();
    const due = advance(w.state, w.ctx, 2 * DAY);
    expect(worker(due.state, w.crewId)).toMatchObject({ status: "check-due", banked: 2 });
    expect(due.changes).toEqual([{ crewId: w.crewId, projectId: w.projectId, name: "Steward", kind: "check-due", checks: 1 }]);
    // A month away: nothing is lost, and no second card while still due.
    const month = advance(due.state, w.ctx, 30 * DAY);
    expect(worker(month.state, w.crewId)).toMatchObject({ status: "check-due", banked: 30 });
    expect(month.changes).toEqual([]);
  });

  it("counts a check for the NPC and pays the phase's rewards to the named party member", () => {
    const w = world();
    let state = advance(w.state, w.ctx, 4 * DAY).state;
    const first = check(state, w.ctx, w.crewId, 2, 4 * DAY);
    state = first.state;
    expect(first.result).toMatchObject({ phaseCompleted: false, operationId: null });
    expect(worker(state, w.crewId)).toMatchObject({ banked: 2, status: "check-due" });
    expect(Object.values(state.projects[w.projectId]!.project.contributions)).toEqual([expect.objectContaining({ actorUuid: NPC, days: 2, degree: 2 })]);
    const second = check(state, w.ctx, w.crewId, 2, 4 * DAY);
    state = second.state;
    expect(second.result).toMatchObject({ phaseCompleted: true });
    expect(state.projects[w.projectId]!.project.phases.dig!.completed).toBe(true);
    const op = state.operations[second.result!.operationId!]!;
    expect(op).toMatchObject({ kind: "project-crew", status: "applying" });
    expect(op.steps).toEqual([expect.objectContaining({ kind: "add-coins", targetUuid: KYRA, params: expect.objectContaining({ copper: 100 }) })]);
  });

  it("halts when the stockpile cannot start the next phase, and resumes once it can", () => {
    const w = world();
    let state = advance(w.state, w.ctx, 4 * DAY).state;
    state = check(state, w.ctx, w.crewId, 2, 4 * DAY).state;
    const done = check(state, w.ctx, w.crewId, 2, 4 * DAY);
    state = done.state;
    expect(done.result!.halted).toEqual({ reason: "materials", note: "Build: 5 gp" });
    expect(worker(state, w.crewId)).toMatchObject({ status: "halted", haltReason: "materials" });
    // Halted days are not worked.
    state = advance(state, w.ctx, 10 * DAY).state;
    expect(worker(state, w.crewId)).toMatchObject({ status: "halted", banked: 0, since: 10 * DAY });
    expect(resumeCrew(state, { crewId: w.crewId, party: none, money: formatMoney }, w.ctx.next(10 * DAY)).halted).toEqual({ reason: "materials", note: "Build: 5 gp" });
    // A party member puts 5 gp into the stockpile; its step is done.
    const deposit = openDepositInState(state, { projectId: w.projectId, deposit: { actorUuid: KYRA, copper: 500, items: [] } }, w.ctx.next(10 * DAY));
    state = structuredClone(deposit.state);
    for (const step of state.operations[deposit.operationId!]!.steps) step.status = "done";
    state = settleDepositsInState(state, { operationId: deposit.operationId! }, w.ctx.next(10 * DAY)).state;
    const resumed = resumeCrew(state, { crewId: w.crewId, party: none, money: formatMoney }, w.ctx.next(11 * DAY));
    expect(resumed.halted).toBeNull();
    state = resumed.state;
    expect(worker(state, w.crewId)).toMatchObject({ status: "working", phaseId: "build", statistic: "crafting", since: 11 * DAY });
    expect(state.projects[w.projectId]!.project.phases.build!.started).toBe(true);
    // Two more days, one check, and the project is done.
    state = advance(state, w.ctx, 13 * DAY).state;
    const last = check(state, w.ctx, w.crewId, 3, 13 * DAY);
    expect(last.result).toMatchObject({ projectCompleted: true });
    expect(worker(last.state, w.crewId).status).toBe("done");
  });

  it("starts the next phase itself when the stockpile already holds its materials", () => {
    const w = world();
    const deposit = openDepositInState(w.state, { projectId: w.projectId, deposit: { actorUuid: KYRA, copper: 500, items: [] } }, w.ctx.next(0));
    let state = structuredClone(deposit.state);
    for (const step of state.operations[deposit.operationId!]!.steps) step.status = "done";
    state = settleDepositsInState(state, { operationId: deposit.operationId! }, w.ctx.next(0)).state;
    state = advance(state, w.ctx, 4 * DAY).state;
    state = check(state, w.ctx, w.crewId, 2, 4 * DAY).state;
    const done = check(state, w.ctx, w.crewId, 2, 4 * DAY);
    expect(done.result).toMatchObject({ phaseCompleted: true, startedPhase: "Build", halted: null });
    expect(done.result!.summary).toBe("Steward, Dig: +2 work-days, phase complete, now on Build (started from the stockpile).");
    expect(worker(done.state, w.crewId)).toMatchObject({ phaseId: "build", status: "working" });
  });

  it("stops at the phase when it does not carry on", () => {
    const w = world();
    let state = structuredClone(w.state);
    state.crews[w.crewId]!.carryOn = false;
    state = advance(state, w.ctx, 4 * DAY).state;
    state = check(state, w.ctx, w.crewId, 3, 4 * DAY).state;
    const done = check(state, w.ctx, w.crewId, 2, 4 * DAY);
    expect(worker(done.state, w.crewId).status).toBe("done");
  });

  it("halts when the NPC is gone or the project is cancelled", () => {
    const w = world();
    const gone = advance(w.state, w.ctx, DAY, () => false);
    expect(worker(gone.state, w.crewId)).toMatchObject({ status: "halted", haltReason: "missing-actor" });
    expect(gone.changes[0]).toMatchObject({ kind: "halted" });
    const cancelled = cancelProjectInState(w.state, w.projectId, w.ctx.next(0)).state;
    expect(worker(advance(cancelled, w.ctx, DAY).state, w.crewId)).toMatchObject({ status: "halted", haltReason: "project-ended" });
  });

  it("follows a rewound clock without banking anything", () => {
    const w = world();
    const later = advance(w.state, w.ctx, 3 * DAY).state;
    const rewound = advance(later, w.ctx, DAY);
    expect(worker(rewound.state, w.crewId)).toMatchObject({ banked: 3, since: DAY });
  });

  it("refuses unstarted phases, duplicates, full phases and checks that are not due", () => {
    const w = world();
    const base = { projectId: w.projectId, actorUuid: "Actor.OTHERNPC00000001", name: "Hand", statistic: "crafting", carryOn: true, rewardsTo: KYRA, partyOnPhase: 0 };
    expect(code(() => addCrew(w.state, { ...base, phaseId: "build" }, w.ctx.next(0)))).toBe("phase-locked");
    expect(code(() => addCrew(w.state, { ...base, actorUuid: NPC, phaseId: "dig" }, w.ctx.next(0)))).toBe("already-working");
    const limited = structuredClone(w.state);
    limited.projects[w.projectId]!.template.phases[0]!.maxWorkers = 2;
    expect(code(() => addCrew(limited, { ...base, phaseId: "dig", partyOnPhase: 1 }, w.ctx.next(0)))).toBe("not-eligible");
    expect(code(() => check(w.state, w.ctx, w.crewId, 2, 0))).toBe("not-due");
    const due = advance(w.state, w.ctx, 2 * DAY).state;
    expect(code(() => crewCheck(due, { crewId: w.crewId, degree: 2, projectRevision: 999, party: none, money: formatMoney }, w.ctx.next(2 * DAY)))).toBe("stale-revision");
    expect(removeCrew(due, w.crewId, w.ctx.next(2 * DAY)).state.crews).toEqual({});
  });

  it("survives a save and load, and upgrades schema 6 state with no crews", () => {
    const w = world();
    expect(loadState(JSON.parse(JSON.stringify(w.state))).state.crews[w.crewId]).toEqual(worker(w.state, w.crewId));
    const old = JSON.parse(JSON.stringify(createEmptyState())) as Record<string, unknown>;
    delete old.crews;
    old.schemaVersion = 6;
    expect(loadState(old)).toMatchObject({ status: "migrated", state: { crews: {} } });
    const bad = JSON.parse(JSON.stringify(w.state)) as { crews: Record<string, Record<string, unknown>> };
    bad.crews[w.crewId]!.status = "napping";
    expect(loadState(bad).status).toBe("corrupt");
  });
});
