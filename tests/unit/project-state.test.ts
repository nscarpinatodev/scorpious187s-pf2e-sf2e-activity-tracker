import { describe, expect, it } from "vitest";
import { exportTemplates } from "../../src/domain/project-io.ts";
import { cancelProjectInState, deleteTemplate, parseProjectRecords, saveTemplates, startProject } from "../../src/domain/project-state.ts";
import type { ProjectTemplate } from "../../src/domain/projects.ts";
import { resolveAssignment } from "../../src/domain/resolution.ts";
import { DomainError, type Degree, type WorldState } from "../../src/domain/types.ts";
import { parseWorldState } from "../../src/domain/validation.ts";
import { assignActivity, currentAssignment } from "../../src/domain/operations.ts";
import { STATE_SCHEMA_VERSION } from "../../src/constants.ts";
import { CUSTOM_PROJECT_ID, customProject, customProjectActivity } from "../../src/rules/project-planner.ts";
import type { PlanInput } from "../../src/rules/planners.ts";
import { contextFactory, emptyState, KYRA, makeRegistry, PARTY_A, PARTY_B, VALEROS } from "../fixtures/helpers.ts";

/**
 * E4: custom projects inside world state, through the same resolution write that records a check.
 * Pure domain tests: no Foundry runtime.
 */

const registry = makeRegistry();
registry.register(customProjectActivity());
const members = [VALEROS, KYRA];

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return "no-error";
}

const TEMPLATE: ProjectTemplate = {
  schema: 1,
  id: "TESTTEMPLATE0001",
  name: "Watchtower",
  description: "A test project.",
  version: 1,
  houseRule: true,
  phases: [
    {
      id: "foundation",
      name: "Foundation",
      dependsOn: [],
      skills: ["crafting", "athletics"],
      dc: { type: "level", level: 2, adjustment: "normal" },
      cadenceDays: 1,
      progressByDegree: [-1, 0, 1, 2],
      target: 4,
      costs: [],
      rewards: [{ type: "currency", copper: 100 }],
      requiredContributors: 2,
    },
    {
      id: "walls",
      name: "Walls",
      dependsOn: ["foundation"],
      skills: ["crafting"],
      dc: { type: "fixed", value: 18 },
      cadenceDays: 2,
      progressByDegree: [-2, 0, 2, 4],
      target: 4,
      costs: [{ type: "currency", copper: 500 }],
      rewards: [],
      requiredContributors: 1,
    },
  ],
};

interface World {
  state: WorldState;
  ctx: ReturnType<typeof contextFactory>;
  projectId: string;
}

function world(): World {
  const ctx = contextFactory({ worldTime: 1000 });
  let state = saveTemplates(emptyState(), [TEMPLATE], ctx.next()).state;
  const started = startProject(state, { templateId: TEMPLATE.id, rosterKey: PARTY_A, visibility: "public" }, ctx.next());
  state = started.state;
  return { state, ctx, projectId: started.projectId! };
}

function assignWork(w: World, actorUuid: string, phaseId: string): string {
  const current = currentAssignment(w.state, PARTY_A, actorUuid, "downtime");
  const result = assignActivity(
    w.state,
    {
      rosterKey: PARTY_A,
      actorUuid,
      activityId: CUSTOM_PROJECT_ID,
      memberUuids: members,
      inputs: { projectId: w.projectId, phaseId, statistic: "crafting" },
      // Moving to the next phase replaces the current downtime work, which needs a logged reason.
      expectedCurrent: current ? { assignmentId: current.id, revision: current.revision } : { assignmentId: null, revision: null },
      overrideReason: current ? "next phase" : null,
    },
    w.ctx.next(),
    registry,
  );
  w.state = result.state;
  return result.assignmentId!;
}

function planInput(w: World, assignmentId: string, degree: Degree | null, banked: number, secret = false): PlanInput {
  const assignment = { ...w.state.rosterStates[PARTY_A]!.assignments[assignmentId]!, job: { banked } };
  return {
    definition: registry.get(CUSTOM_PROJECT_ID)!,
    assignment,
    worldTime: w.ctx.next().worldTime,
    actor: null,
    targets: [],
    method: degree === null ? "no-check" : "manual",
    degree,
    check: null,
    secret,
    dice: {},
    project: w.state.projects[w.projectId]!,
  };
}

/** One check, recorded the way the controller does it. */
function check(w: World, assignmentId: string, degree: Degree, options: { operationCtx?: ReturnType<World["ctx"]["next"]>; banked?: number } = {}) {
  const input = planInput(w, assignmentId, degree, options.banked ?? 1);
  const plan = customProject.planAction!(input, "project-check");
  const ctx = options.operationCtx ?? w.ctx.next();
  const assignment = w.state.rosterStates[PARTY_A]!.assignments[assignmentId]!;
  const result = resolveAssignment(
    w.state,
    {
      rosterKey: PARTY_A,
      assignmentId,
      expectedRevision: assignment.revision,
      outcome: plan.outcome,
      steps: plan.steps,
      cooldowns: plan.cooldowns,
      job: plan.job,
      keepOpen: plan.keepOpen,
      projectWork: plan.projectWork,
      projectCosts: plan.projectCosts,
    },
    ctx,
  );
  w.state = result.state;
  return { plan, result };
}

const progressOf = (w: World, phase: string) => w.state.projects[w.projectId]!.project.phases[phase]!;

describe("custom projects in world state (E4)", () => {
  it("two contributors work the same phase at the same moment, each adding their own degree's progress", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "foundation");
    const kyra = assignWork(w, KYRA, "foundation");
    const at = w.ctx.next(5000).worldTime;
    check(w, valeros, 3, { operationCtx: { ...w.ctx.next(at) } });
    expect(progressOf(w, "foundation").progress).toBe(2);
    check(w, kyra, 2, { operationCtx: { ...w.ctx.next(at) } });
    expect(progressOf(w, "foundation")).toMatchObject({ progress: 3, completed: false });
    const contributions = Object.values(w.state.projects[w.projectId]!.project.contributions);
    expect(contributions.map((c) => [c.actorUuid, c.degree, c.progress])).toEqual([
      [VALEROS, 3, 2],
      [KYRA, 2, 1],
    ]);
  });

  it("applies every degree's increment, never going below zero", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "foundation");
    check(w, valeros, 0);
    expect(progressOf(w, "foundation").progress).toBe(0);
    check(w, valeros, 1);
    expect(progressOf(w, "foundation").progress).toBe(0);
    check(w, valeros, 2);
    expect(progressOf(w, "foundation").progress).toBe(1);
    check(w, valeros, 3);
    expect(progressOf(w, "foundation").progress).toBe(3);
  });

  it("caps progress at the target and completes only with enough distinct contributors", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "foundation");
    const kyra = assignWork(w, KYRA, "foundation");
    check(w, valeros, 3);
    check(w, valeros, 3);
    // At the target, but one contributor of the two required.
    expect(progressOf(w, "foundation")).toMatchObject({ progress: 4, completed: false });
    const { plan } = check(w, kyra, 3);
    expect(progressOf(w, "foundation")).toMatchObject({ progress: 4, completed: true });
    // The completing contributor gets the phase reward, as a step in the same operation.
    expect(plan.steps).toEqual([expect.objectContaining({ kind: "add-coins", targetUuid: KYRA, params: { copper: 100, reason: "project-reward" } })]);
    expect(w.state.projects[w.projectId]!.project.rewardsGranted).toEqual(["foundation"]);
    expect(w.state.history.some((h) => h.kind === "project-progress" && h.note.includes("phase complete"))).toBe(true);
  });

  it("refuses work on a phase whose dependency is not complete", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "walls");
    expect(customProject.eligibility!(planInput(w, valeros, null, 0)).problems).toEqual(["That phase is complete or still waiting on another phase."]);
    expect(code(() => check(w, valeros, 3, { banked: 2 }))).toBe("phase-locked");
  });

  it("replaying the same operation adds nothing and grants no second reward", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "foundation");
    const kyra = assignWork(w, KYRA, "foundation");
    check(w, valeros, 3);
    const replayCtx = w.ctx.next();
    check(w, kyra, 3, { operationCtx: replayCtx });
    const after = structuredClone(w.state);
    // The same operation ID again (a retried write): begin() sees it and nothing changes.
    const assignment = after.rosterStates[PARTY_A]!.assignments[kyra]!;
    const again = resolveAssignment(
      after,
      {
        rosterKey: PARTY_A,
        assignmentId: kyra,
        expectedRevision: assignment.revision,
        outcome: { resolution: "manual", degree: 3, secret: false, summary: "" },
        steps: [],
        keepOpen: true,
      },
      replayCtx,
    );
    expect(again.changed).toBe(false);
    expect(again.state).toBe(after);
    expect(after.projects[w.projectId]!.project.rewardsGranted).toEqual(["foundation"]);
  });

  it("refuses a preview made before the project changed", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "foundation");
    const kyra = assignWork(w, KYRA, "foundation");
    const stalePlan = customProject.planAction!(planInput(w, kyra, 3, 1), "project-check");
    check(w, valeros, 3);
    const assignment = w.state.rosterStates[PARTY_A]!.assignments[kyra]!;
    expect(
      code(() =>
        resolveAssignment(
          w.state,
          { rosterKey: PARTY_A, assignmentId: kyra, expectedRevision: assignment.revision, outcome: stalePlan.outcome, steps: stalePlan.steps, keepOpen: true, projectWork: stalePlan.projectWork },
          w.ctx.next(),
        ),
      ),
    ).toBe("stale-revision");
  });

  it("refuses a secret project check: progress is public", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "foundation");
    expect(code(() => customProject.planAction!(planInput(w, valeros, 3, 1, true), "project-check"))).toBe("secret-leak");
  });

  it("needs a full cadence of banked days before a check", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "foundation");
    expect(customProject.actions!(planInput(w, valeros, null, 0))).toEqual([]);
    expect(customProject.actions!(planInput(w, valeros, null, 1)).map((a) => a.id)).toEqual(["project-check"]);
    expect(code(() => customProject.planAction!(planInput(w, valeros, 3, 0), "project-check"))).toBe("not-due");
    expect(customProject.accrue!({ ...w.state.rosterStates[PARTY_A]!.assignments[valeros]!, job: { banked: 1 } }, 2)).toEqual({ banked: 3 });
    // A check uses one cadence's worth of banked days.
    expect(customProject.planAction!(planInput(w, valeros, 2, 3), "project-check").job).toEqual({ banked: 2 });
  });

  it("charges a phase's costs once", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "foundation");
    const kyra = assignWork(w, KYRA, "foundation");
    check(w, valeros, 3);
    check(w, valeros, 3);
    check(w, kyra, 3);
    // Kyra's reward is still being applied, so Valeros moves on to the walls.
    const builder = assignWork(w, VALEROS, "walls");
    expect(customProject.actions!(planInput(w, builder, null, 0)).map((a) => a.id)).toEqual(["project-costs"]);
    const costPlan = customProject.planAction!(planInput(w, builder, null, 0), "project-costs");
    expect(costPlan.steps).toEqual([expect.objectContaining({ kind: "remove-coins", targetUuid: VALEROS, params: { copper: 500, reason: "project-cost" } })]);
    const assignment = w.state.rosterStates[PARTY_A]!.assignments[builder]!;
    w.state = resolveAssignment(
      w.state,
      { rosterKey: PARTY_A, assignmentId: builder, expectedRevision: assignment.revision, outcome: costPlan.outcome, steps: costPlan.steps, keepOpen: true, projectCosts: costPlan.projectCosts },
      w.ctx.next(),
    ).state;
    expect(w.state.projects[w.projectId]!.costsPaid).toEqual(["walls"]);
    expect(customProject.actions!(planInput(w, builder, null, 0))).toEqual([]);
    expect(code(() => customProject.planAction!(planInput(w, builder, null, 0), "project-costs"))).toBe("costs-paid");
  });

  it("completes the project when the last phase completes", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "foundation");
    const kyra = assignWork(w, KYRA, "foundation");
    check(w, valeros, 3);
    check(w, valeros, 3);
    check(w, kyra, 3);
    const builder = assignWork(w, VALEROS, "walls");
    check(w, builder, 3, { banked: 2 });
    expect(w.state.projects[w.projectId]!.project.status).toBe("completed");
    expect(w.state.history.at(-1)?.kind === "project-completed" || w.state.history.some((h) => h.kind === "project-completed")).toBe(true);
  });

  it("keeps a project on the template version it started with", () => {
    const w = world();
    const v2 = { ...structuredClone(TEMPLATE), version: 2, name: "Watchtower II" };
    w.state = saveTemplates(w.state, [v2], w.ctx.next()).state;
    expect(w.state.projectTemplates[TEMPLATE.id]!.version).toBe(2);
    expect(w.state.projects[w.projectId]!.template.version).toBe(1);
    // Deleting the template leaves the project's own copy.
    w.state = deleteTemplate(w.state, TEMPLATE.id, w.ctx.next()).state;
    expect(w.state.projects[w.projectId]!.template.name).toBe("Watchtower");
  });

  it("refuses an edited template without a higher version, and skips an identical one", () => {
    const w = world();
    const changed = { ...structuredClone(TEMPLATE), name: "Renamed" };
    expect(code(() => saveTemplates(w.state, [changed], w.ctx.next()))).toBe("template-version");
    expect(saveTemplates(w.state, [structuredClone(TEMPLATE)], w.ctx.next()).changed).toBe(false);
  });

  it("refuses GM-only projects, which world state cannot keep from players", () => {
    const w = world();
    expect(code(() => startProject(w.state, { templateId: TEMPLATE.id, rosterKey: PARTY_A, visibility: "gm" }, w.ctx.next()))).toBe("gm-projects-unsupported");
  });

  it("cancels once; a cancelled project takes no more work", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "foundation");
    w.state = cancelProjectInState(w.state, w.projectId, w.ctx.next()).state;
    expect(cancelProjectInState(w.state, w.projectId, w.ctx.next()).changed).toBe(false);
    expect(customProject.eligibility!(planInput(w, valeros, null, 0)).problems).toEqual(["That project is no longer active."]);
  });

  it("rejects an invalid import whole, leaving existing templates and projects untouched", () => {
    const w = world();
    const before = structuredClone(w.state);
    const cyclic = structuredClone(TEMPLATE);
    cyclic.id = "TESTTEMPLATE0002";
    cyclic.phases[0]!.dependsOn = ["walls"];
    const negative = { ...structuredClone(TEMPLATE), id: "TESTTEMPLATE0003", phases: [{ ...structuredClone(TEMPLATE.phases[0]!), target: -5 }] };
    const unknownType = { ...structuredClone(TEMPLATE), id: "TESTTEMPLATE0004", phases: [{ ...structuredClone(TEMPLATE.phases[0]!), rewards: [{ type: "macro", command: "game.world.delete()" }] }] };
    const withCode = { ...structuredClone(TEMPLATE), id: "TESTTEMPLATE0005", onLoad: "() => alert(1)" };
    for (const bad of [cyclic, negative, unknownType, withCode]) {
      expect(code(() => saveTemplates(w.state, [structuredClone(TEMPLATE), bad], w.ctx.next()))).not.toBe("no-error");
      expect(w.state).toEqual(before);
    }
  });

  it("round-trips through the stored-state parser, and rejects a tampered record", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "foundation");
    check(w, valeros, 3);
    const parsed = parseWorldState(JSON.parse(JSON.stringify(w.state)), STATE_SCHEMA_VERSION);
    expect(parsed.projects).toEqual(w.state.projects);
    expect(parsed.projectTemplates).toEqual(w.state.projectTemplates);
    const tampered = JSON.parse(JSON.stringify(w.state.projects)) as Record<string, { project: { visibility: string } }>;
    tampered[w.projectId]!.project.visibility = "gm";
    expect(code(() => parseProjectRecords(tampered))).toBe("corrupt-state");
    // A state from before projects existed loads with none.
    const legacy = JSON.parse(JSON.stringify(emptyState())) as Record<string, unknown>;
    delete legacy.projects;
    delete legacy.projectTemplates;
    expect(parseWorldState(legacy, STATE_SCHEMA_VERSION)).toMatchObject({ projects: {}, projectTemplates: {} });
  });

  it("exports templates that import back unchanged", () => {
    const w = world();
    const json = exportTemplates(Object.values(w.state.projectTemplates));
    expect(JSON.parse(json).templates).toEqual([TEMPLATE]);
  });

  it("keeps each party's projects to that party", () => {
    const w = world();
    const other = startProject(w.state, { templateId: TEMPLATE.id, rosterKey: PARTY_B, visibility: "public" }, w.ctx.next());
    expect(other.state.projects[other.projectId!]!.project.rosterKey).toBe(PARTY_B);
  });
});
