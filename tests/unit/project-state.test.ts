import { describe, expect, it } from "vitest";
import { STATE_SCHEMA_VERSION } from "../../src/constants.ts";
import { loadState } from "../../src/domain/migrations.ts";
import { assignActivity, currentAssignment } from "../../src/domain/operations.ts";
import { exportTemplates } from "../../src/domain/project-io.ts";
import {
  cancelProjectInState,
  deleteTemplate,
  openDepositInState,
  parseProjectRecords,
  saveTemplates,
  settleDepositsInState,
  startPhaseInState,
  startProject,
} from "../../src/domain/project-state.ts";
import { missingMaterials, stockpileTotals, validateTemplate, type ProjectTemplate } from "../../src/domain/projects.ts";
import { resolveAssignment } from "../../src/domain/resolution.ts";
import { DomainError, type Degree, type WorldState } from "../../src/domain/types.ts";
import { parseWorldState } from "../../src/domain/validation.ts";
import type { ActorReading, PlanInput } from "../../src/rules/planners.ts";
import { CUSTOM_PROJECT_ID, customProject, customProjectActivity, requirementProblems } from "../../src/rules/project-planner.ts";
import { contextFactory, emptyState, KYRA, makeRegistry, PARTY_A, PARTY_B, VALEROS } from "../fixtures/helpers.ts";

/**
 * Custom projects inside world state (template schema 2): work-days that add up across workers,
 * checks that scale the days they cover, a stockpile that phases take their materials from, and
 * requirements per worker. Pure domain tests: no Foundry runtime.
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
  schema: 2,
  id: "TESTTEMPLATE0001",
  name: "Watchtower",
  description: "A test project.",
  version: 1,
  houseRule: true,
  phases: [
    {
      id: "foundation",
      name: "Foundation",
      description: "",
      dependsOn: [],
      skills: ["crafting", "athletics"],
      dc: { type: "level", level: 2, adjustment: "normal" },
      workDays: 4,
      checkEvery: 1,
      workByDegree: [-100, 0, 100, 200],
      materials: [],
      requirements: [],
      rewards: [{ type: "currency", copper: 100 }],
      requiredContributors: 2,
    },
    {
      id: "walls",
      name: "Walls",
      description: "",
      dependsOn: ["foundation"],
      skills: ["crafting"],
      dc: { type: "fixed", value: 18 },
      workDays: 3,
      checkEvery: 2,
      workByDegree: [-50, 0, 100, 150],
      materials: [
        { type: "currency", copper: 500 },
        { type: "item", slug: "lumber", name: "Lumber", quantity: 3 },
      ],
      requirements: [
        { type: "skill-rank", skill: "used", rank: 2 },
        { type: "item", slug: "repair-toolkit", name: "Repair Toolkit" },
      ],
      rewards: [],
      requiredContributors: 1,
      maxWorkers: 3,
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
      expectedCurrent: current ? { assignmentId: current.id, revision: current.revision } : { assignmentId: null, revision: null },
      overrideReason: current ? "next phase" : null,
    },
    w.ctx.next(),
    registry,
  );
  w.state = result.state;
  return result.assignmentId!;
}

function crafter(rank: number, toolkit: boolean): ActorReading {
  return {
    uuid: VALEROS,
    name: "Valeros",
    type: "character",
    level: 3,
    hp: null,
    dying: 0,
    wounded: 0,
    focus: null,
    skills: { crafting: { rank, label: "Crafting" } },
    feats: [],
    items: toolkit
      ? [{ uuid: `${VALEROS}.Item.TOOLKIT000000001`, name: "Repair Toolkit", slug: "repair-toolkit", type: "equipment", level: 0, rarity: "common", hp: null, hardness: 0, equipped: false, held: true, identified: true }]
      : [],
    conModifier: 0,
    traits: [],
  };
}

function planInput(w: World, assignmentId: string, degree: Degree | null, banked: number, options: { secret?: boolean; actor?: ActorReading | null } = {}): PlanInput {
  const assignment = { ...w.state.rosterStates[PARTY_A]!.assignments[assignmentId]!, job: { banked } };
  return {
    definition: registry.get(CUSTOM_PROJECT_ID)!,
    assignment,
    worldTime: w.ctx.next().worldTime,
    actor: options.actor ?? null,
    targets: [],
    method: degree === null ? "no-check" : "manual",
    degree,
    check: null,
    secret: options.secret ?? false,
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
    },
    ctx,
  );
  w.state = result.state;
  return { plan, result };
}

const project = (w: World) => w.state.projects[w.projectId]!.project;
const progressOf = (w: World, phase: string) => project(w).phases[phase]!;

/** Finishes the foundation with Valeros and Kyra. */
function finishFoundation(w: World): void {
  const valeros = assignWork(w, VALEROS, "foundation");
  const kyra = assignWork(w, KYRA, "foundation");
  check(w, valeros, 3);
  check(w, kyra, 3);
}

/** Puts 5 gp and 3 lumber into the stockpile and marks the steps done. */
function stock(w: World): void {
  const opened = openDepositInState(w.state, { projectId: w.projectId, deposit: { actorUuid: KYRA, copper: 500, items: [{ slug: "lumber", name: "Lumber", quantity: 3 }] } }, w.ctx.next());
  w.state = opened.state;
  const op = w.state.operations[opened.operationId!]!;
  for (const step of op.steps) step.status = "done";
  op.status = "applied";
  w.state = settleDepositsInState(w.state, { operationId: op.id }, w.ctx.next()).state;
}

describe("work-days", () => {
  it("adds every worker's days, so two characters at once finish sooner", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "foundation");
    const kyra = assignWork(w, KYRA, "foundation");
    const at = w.ctx.next(5000).worldTime;
    check(w, valeros, 3, { operationCtx: { ...w.ctx.next(at) } });
    expect(progressOf(w, "foundation").progress).toBe(200);
    check(w, kyra, 2, { operationCtx: { ...w.ctx.next(at) } });
    expect(progressOf(w, "foundation")).toMatchObject({ progress: 300, completed: false });
    expect(Object.values(project(w).contributions).map((c) => [c.actorUuid, c.degree, c.days, c.progress])).toEqual([
      [VALEROS, 3, 1, 200],
      [KYRA, 2, 1, 100],
    ]);
  });

  it("scales each check's days by its degree, never going below zero", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "foundation");
    check(w, valeros, 0);
    expect(progressOf(w, "foundation").progress).toBe(0);
    check(w, valeros, 1);
    expect(progressOf(w, "foundation").progress).toBe(0);
    check(w, valeros, 2);
    expect(progressOf(w, "foundation").progress).toBe(100);
    check(w, valeros, 3);
    expect(progressOf(w, "foundation").progress).toBe(300);
    check(w, valeros, 0);
    expect(progressOf(w, "foundation").progress).toBe(200);
  });

  it("caps at the phase's work-days and completes only with enough different characters", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "foundation");
    const kyra = assignWork(w, KYRA, "foundation");
    check(w, valeros, 3);
    check(w, valeros, 3);
    expect(progressOf(w, "foundation")).toMatchObject({ progress: 400, completed: false });
    const { plan } = check(w, kyra, 3);
    expect(progressOf(w, "foundation")).toMatchObject({ progress: 400, completed: true });
    expect(plan.steps).toEqual([expect.objectContaining({ kind: "add-coins", targetUuid: KYRA, params: { copper: 100, reason: "project-reward" } })]);
    expect(project(w).rewardsGranted).toEqual(["foundation"]);
  });

  it("asks for a check every checkEvery work-days, or for what is left", () => {
    const w = world();
    finishFoundation(w);
    stock(w);
    w.state = startPhaseInState(w.state, { projectId: w.projectId, phaseId: "walls" }, w.ctx.next()).state;
    const builder = assignWork(w, VALEROS, "walls");
    expect(customProject.actions!(planInput(w, builder, null, 1))).toEqual([]);
    expect(customProject.actions!(planInput(w, builder, null, 2)).map((a) => a.id)).toEqual(["project-check"]);
    const first = check(w, builder, 2, { banked: 2 });
    expect(first.plan.outcome.summary).toBe("Success: +2 work-days on Walls (2 of 3).");
    expect(first.plan.job).toEqual({ banked: 0 });
    // One work-day left: a check after one day.
    expect(customProject.actions!(planInput(w, builder, null, 1)).map((a) => a.id)).toEqual(["project-check"]);
    check(w, builder, 3, { banked: 1 });
    expect(progressOf(w, "walls")).toMatchObject({ progress: 300, completed: true });
    expect(project(w).status).toBe("completed");
  });

  it("refuses work on a locked phase, a secret check, and a check before its days are banked", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "walls");
    expect(customProject.eligibility!(planInput(w, valeros, null, 0)).problems).toEqual(["That phase is complete or still waiting on another phase."]);
    const worker = assignWork(w, KYRA, "foundation");
    expect(code(() => customProject.planAction!(planInput(w, worker, 3, 1, { secret: true }), "project-check"))).toBe("secret-leak");
    expect(code(() => customProject.planAction!(planInput(w, worker, 3, 0), "project-check"))).toBe("not-due");
  });

  it("replaying the same operation adds nothing, and a stale preview is refused", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "foundation");
    const kyra = assignWork(w, KYRA, "foundation");
    const stale = customProject.planAction!(planInput(w, kyra, 3, 1), "project-check");
    const replayCtx = w.ctx.next();
    check(w, valeros, 3, { operationCtx: replayCtx });
    const assignment = w.state.rosterStates[PARTY_A]!.assignments[valeros]!;
    const again = resolveAssignment(w.state, { rosterKey: PARTY_A, assignmentId: valeros, expectedRevision: assignment.revision, outcome: { resolution: "manual", degree: 3, secret: false, summary: "" }, steps: [], keepOpen: true }, replayCtx);
    expect(again.changed).toBe(false);
    const kyraNow = w.state.rosterStates[PARTY_A]!.assignments[kyra]!;
    expect(
      code(() =>
        resolveAssignment(w.state, { rosterKey: PARTY_A, assignmentId: kyra, expectedRevision: kyraNow.revision, outcome: stale.outcome, steps: stale.steps, keepOpen: true, projectWork: stale.projectWork }, w.ctx.next()),
      ),
    ).toBe("stale-revision");
  });
});

describe("stockpile and materials", () => {
  it("keeps a phase with materials closed until it is started from the stockpile", () => {
    const w = world();
    finishFoundation(w);
    const builder = assignWork(w, VALEROS, "walls");
    expect(customProject.eligibility!(planInput(w, builder, null, 0, { actor: crafter(2, true) })).problems).toEqual(["Start the phase first: its materials come from the project's stockpile."]);
    expect(code(() => startPhaseInState(w.state, { projectId: w.projectId, phaseId: "walls" }, w.ctx.next()))).toBe("materials-missing");
    expect(missingMaterials(project(w), TEMPLATE.phases[1]!)).toEqual([
      { type: "currency", copper: 500 },
      { type: "item", slug: "lumber", name: "Lumber", quantity: 3 },
    ]);
  });

  it("counts deposits once their steps are done, voids skipped ones, and uses materials on start", () => {
    const w = world();
    finishFoundation(w);
    const opened = openDepositInState(w.state, { projectId: w.projectId, deposit: { actorUuid: KYRA, copper: 500, items: [{ slug: "lumber", name: "Lumber", quantity: 4 }] } }, w.ctx.next());
    w.state = opened.state;
    const op = w.state.operations[opened.operationId!]!;
    expect(op.steps.map((s) => [s.kind, s.targetUuid, s.params])).toEqual([
      ["remove-coins", KYRA, { copper: 500, reason: "project-stockpile" }],
      ["remove-item", KYRA, { slug: "lumber", quantity: 4 }],
    ]);
    // Pending deposits do not count yet.
    expect(stockpileTotals(project(w))).toEqual({ copper: 0, items: {} });
    op.steps[0]!.status = "done";
    op.steps[1]!.status = "done";
    w.state = settleDepositsInState(w.state, { operationId: op.id }, w.ctx.next()).state;
    expect(stockpileTotals(project(w))).toEqual({ copper: 500, items: { lumber: { name: "Lumber", quantity: 4 } } });
    w.state = startPhaseInState(w.state, { projectId: w.projectId, phaseId: "walls" }, w.ctx.next()).state;
    expect(progressOf(w, "walls").started).toBe(true);
    expect(stockpileTotals(project(w))).toEqual({ copper: 0, items: { lumber: { name: "Lumber", quantity: 1 } } });
    expect(code(() => startPhaseInState(w.state, { projectId: w.projectId, phaseId: "walls" }, w.ctx.next()))).toBe("phase-started");
    // A skipped step voids its deposit.
    const second = openDepositInState(w.state, { projectId: w.projectId, deposit: { actorUuid: VALEROS, copper: 50, items: [] } }, w.ctx.next());
    w.state = second.state;
    w.state.operations[second.operationId!]!.steps[0]!.status = "skipped";
    w.state = settleDepositsInState(w.state, { operationId: second.operationId! }, w.ctx.next()).state;
    expect(Object.values(project(w).stockpile.deposits).find((d) => d.actorUuid === VALEROS)!.status).toBe("void");
    expect(stockpileTotals(project(w)).copper).toBe(0);
  });

  it("refuses empty or malformed deposits", () => {
    const w = world();
    expect(code(() => openDepositInState(w.state, { projectId: w.projectId, deposit: { actorUuid: KYRA, copper: 0, items: [] } }, w.ctx.next()))).toBe("nothing-to-deposit");
    expect(code(() => openDepositInState(w.state, { projectId: w.projectId, deposit: { actorUuid: KYRA, copper: 0, items: [{ slug: "Bad Slug", name: "x", quantity: 1 }] } }, w.ctx.next()))).toBe("invalid-item");
  });
});

describe("requirements", () => {
  it("checks the skill rank in the skill used, the level, feats and tools held or worn", () => {
    const walls = TEMPLATE.phases[1]!;
    expect(requirementProblems(walls, crafter(1, false), "crafting")).toEqual(["Needs Expert in Crafting.", "Needs Repair Toolkit, held or worn."]);
    expect(requirementProblems(walls, crafter(2, true), "crafting")).toEqual([]);
    const strict = { ...walls, requirements: [{ type: "level" as const, min: 5 }, { type: "feat" as const, slug: "magical-crafting", name: "Magical Crafting" }] };
    expect(requirementProblems(strict, crafter(2, true), "crafting")).toEqual(["Needs level 5 or higher.", "Needs the feat Magical Crafting."]);
    expect(requirementProblems(strict, { ...crafter(2, true), level: 5, feats: ["magical-crafting"] }, "crafting")).toEqual([]);
  });

  it("lists the requirements a worker does not meet when assigned", () => {
    const w = world();
    finishFoundation(w);
    stock(w);
    w.state = startPhaseInState(w.state, { projectId: w.projectId, phaseId: "walls" }, w.ctx.next()).state;
    const builder = assignWork(w, VALEROS, "walls");
    expect(customProject.eligibility!(planInput(w, builder, null, 0, { actor: crafter(1, false) })).problems).toEqual(["Needs Expert in Crafting.", "Needs Repair Toolkit, held or worn."]);
    expect(customProject.eligibility!(planInput(w, builder, null, 0, { actor: crafter(2, true) })).problems).toEqual([]);
  });
});

describe("templates and stored projects", () => {
  it("keeps a project on the template version it started with", () => {
    const w = world();
    const v2 = { ...structuredClone(TEMPLATE), version: 2, name: "Watchtower II" };
    w.state = saveTemplates(w.state, [v2], w.ctx.next()).state;
    expect(w.state.projects[w.projectId]!.template.version).toBe(1);
    w.state = deleteTemplate(w.state, TEMPLATE.id, w.ctx.next()).state;
    expect(w.state.projects[w.projectId]!.template.name).toBe("Watchtower");
  });

  it("refuses an edited template without a higher version, and GM-only projects", () => {
    const w = world();
    expect(code(() => saveTemplates(w.state, [{ ...structuredClone(TEMPLATE), name: "Renamed" }], w.ctx.next()))).toBe("template-version");
    expect(saveTemplates(w.state, [structuredClone(TEMPLATE)], w.ctx.next()).changed).toBe(false);
    expect(code(() => startProject(w.state, { templateId: TEMPLATE.id, rosterKey: PARTY_A, visibility: "gm" }, w.ctx.next()))).toBe("gm-projects-unsupported");
  });

  it("cancels once; a cancelled project takes no more work", () => {
    const w = world();
    const valeros = assignWork(w, VALEROS, "foundation");
    w.state = cancelProjectInState(w.state, w.projectId, w.ctx.next()).state;
    expect(cancelProjectInState(w.state, w.projectId, w.ctx.next()).changed).toBe(false);
    expect(customProject.eligibility!(planInput(w, valeros, null, 0)).problems).toEqual(["That project is no longer active."]);
  });

  it("rejects an invalid template whole, leaving the world untouched", () => {
    const w = world();
    const before = structuredClone(w.state);
    const cyclic = structuredClone(TEMPLATE);
    cyclic.id = "TESTTEMPLATE0002";
    cyclic.phases[0]!.dependsOn = ["walls"];
    const negative = { ...structuredClone(TEMPLATE), id: "TESTTEMPLATE0003", phases: [{ ...structuredClone(TEMPLATE.phases[0]!), workDays: -5 }] };
    const duplicateMaterial = {
      ...structuredClone(TEMPLATE),
      id: "TESTTEMPLATE0004",
      phases: [{ ...structuredClone(TEMPLATE.phases[0]!), materials: [{ type: "item", slug: "lumber", name: "Lumber", quantity: 1 }, { type: "item", slug: "lumber", name: "Lumber", quantity: 2 }] }],
    };
    const badRequirement = { ...structuredClone(TEMPLATE), id: "TESTTEMPLATE0005", phases: [{ ...structuredClone(TEMPLATE.phases[0]!), requirements: [{ type: "skill-rank", skill: "crafting", rank: 7 }] }] };
    const withCode = { ...structuredClone(TEMPLATE), id: "TESTTEMPLATE0006", onLoad: "() => alert(1)" };
    for (const bad of [cyclic, negative, duplicateMaterial, badRequirement, withCode]) {
      expect(code(() => saveTemplates(w.state, [structuredClone(TEMPLATE), bad], w.ctx.next()))).not.toBe("no-error");
      expect(w.state).toEqual(before);
    }
  });

  it("round-trips through the stored-state parser and export, and rejects a tampered record", () => {
    const w = world();
    finishFoundation(w);
    stock(w);
    const parsed = parseWorldState(JSON.parse(JSON.stringify(w.state)), STATE_SCHEMA_VERSION);
    expect(parsed.projects).toEqual(w.state.projects);
    expect(parsed.projectTemplates).toEqual(w.state.projectTemplates);
    expect(JSON.parse(exportTemplates(Object.values(w.state.projectTemplates))).templates).toEqual([TEMPLATE]);
    const tampered = JSON.parse(JSON.stringify(w.state.projects)) as Record<string, { project: { visibility: string } }>;
    tampered[w.projectId]!.project.visibility = "gm";
    expect(code(() => parseProjectRecords(tampered))).toBe("corrupt-state");
  });

  it("keeps each party's projects to that party", () => {
    const w = world();
    const other = startProject(w.state, { templateId: TEMPLATE.id, rosterKey: PARTY_B, visibility: "public" }, w.ctx.next());
    expect(other.state.projects[other.projectId!]!.project.rosterKey).toBe(PARTY_B);
  });
});

describe("upgrading schema 1 projects", () => {
  const V1 = {
    schema: 1,
    id: "OLDTEMPLATE00001",
    name: "Old wall",
    description: "",
    version: 3,
    houseRule: true,
    phases: [
      { id: "dig", name: "Dig", dependsOn: [], skills: ["athletics"], dc: { type: "gm" }, cadenceDays: 2, progressByDegree: [-1, 0, 2, 4], target: 10, costs: [{ type: "currency", copper: 300 }], rewards: [], requiredContributors: 1 },
      { id: "build", name: "Build", dependsOn: ["dig"], skills: ["crafting"], dc: { type: "fixed", value: 15 }, cadenceDays: 1, progressByDegree: [0, 0, 1, 2], target: 4, costs: [], rewards: [], requiredContributors: 1, maxContributorsPerCheck: 2 },
    ],
  };

  it("converts a template: work-days from the old target, percentages of a success, the same ID and version", () => {
    const result = validateTemplate(V1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.template).toMatchObject({ schema: 2, id: "OLDTEMPLATE00001", version: 3 });
    expect(result.template.phases[0]).toMatchObject({ workDays: 10, checkEvery: 2, workByDegree: [-50, 0, 100, 200], materials: [{ type: "currency", copper: 300 }], requirements: [] });
    expect(result.template.phases[1]).toMatchObject({ workDays: 4, checkEvery: 1, maxWorkers: 2 });
  });

  it("upgrades a stored schema 3 world: templates, the pinned template and the project's progress", () => {
    const v1Project = {
      id: "PROJECT000000001",
      templateId: "OLDTEMPLATE00001",
      templateVersion: 3,
      name: "Old wall",
      houseRule: true,
      rosterKey: PARTY_A,
      visibility: "public",
      phases: { dig: { progress: 5, completed: false, completedAt: null }, build: { progress: 0, completed: false, completedAt: null } },
      contributions: {},
      status: "active",
      rewardsGranted: [],
      revision: 4,
      createdWorldTime: 0,
      updatedWorldTime: 0,
    };
    const raw = { ...JSON.parse(JSON.stringify(emptyState())), schemaVersion: 3, projectTemplates: { OLDTEMPLATE00001: V1 }, projects: { PROJECT000000001: { project: v1Project, template: V1, costsPaid: ["dig"] } } };
    const loaded = loadState(raw);
    expect(loaded).toMatchObject({ status: "migrated", writable: true });
    const rec = loaded.state.projects.PROJECT000000001!;
    expect(rec.template.schema).toBe(2);
    // Half of the old target is half of the work-days; costs paid means started.
    expect(rec.project.phases.dig).toMatchObject({ progress: 500, started: true });
    expect(rec.project.phases.build).toMatchObject({ progress: 0, started: true });
    expect(loaded.state.projectTemplates.OLDTEMPLATE00001!.schema).toBe(2);
  });
});
