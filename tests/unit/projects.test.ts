import { describe, expect, it } from "vitest";
import {
  availablePhases,
  nextCheckDays,
  openPhases,
  cancelProject,
  contribute,
  createProject,
  parseProject,
  rewardSteps,
  validateTemplate,
  type ContributeInput,
  type Project,
  type ProjectPhase,
  type ProjectTemplate,
} from "../../src/domain/projects.ts";
import { DomainError } from "../../src/domain/types.ts";
import { EXAMPLE_PROJECT_TEMPLATES } from "../../src/rules/project-templates.ts";

const PARTY = "Actor.PARTYAAAAAAAAAAA";
const VALEROS = "Actor.VALEROS000000001";
const KYRA = "Actor.KYRA000000000001";
const OP = "OPERATION0000001";

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return "no-error";
}

function phase(id: string, extra: Partial<ProjectPhase> = {}): ProjectPhase {
  return {
    id,
    name: `Phase ${id}`,
    dependsOn: [],
    skills: ["arcana"],
    description: "",
    dc: { type: "gm" },
    workDays: 5,
    checkEvery: 1,
    workByDegree: [-100, 0, 100, 200],
    materials: [],
    requirements: [],
    rewards: [],
    requiredContributors: 1,
    ...extra,
  };
}

function template(phases: ProjectPhase[], extra: Partial<ProjectTemplate> = {}): ProjectTemplate {
  return { schema: 2, id: "TEMPLATE00000001", name: "Test project", description: "", version: 1, houseRule: true, phases, ...extra };
}

let idCounter = 0;
function nextId(): string {
  idCounter += 1;
  return `C${String(idCounter).padStart(15, "0")}`;
}

function input(extra: Partial<ContributeInput> = {}): ContributeInput {
  return { contributionId: nextId(), phaseId: "a", actorUuid: VALEROS, days: 1, degree: 2, worldTime: 86400, operationId: OP, ...extra };
}

function start(t: ProjectTemplate): Project {
  return createProject(t, { id: "PROJECT000000001", rosterKey: PARTY, visibility: "public", worldTime: 0 });
}

function problemsOf(raw: unknown): string[] {
  const result = validateTemplate(raw);
  return result.ok ? [] : result.problems;
}

describe("createProject", () => {
  it("starts every phase at zero and labels the project a house rule", () => {
    const t = template([phase("a"), phase("b", { dependsOn: ["a"] })]);
    const project = start(t);
    expect(project.houseRule).toBe(true);
    expect(project.status).toBe("active");
    expect(project.phases).toEqual({ a: { progress: 0, completed: false, completedAt: null, started: true }, b: { progress: 0, completed: false, completedAt: null, started: true } });
    expect(project.name).toBe("Test project");
  });

  it("rejects malformed inputs", () => {
    const t = template([phase("a")]);
    expect(code(() => createProject(t, { id: "short", rosterKey: PARTY, visibility: "public", worldTime: 0 }))).toBe("invalid-id");
    expect(code(() => createProject(t, { id: "PROJECT000000001", rosterKey: "nope", visibility: "public", worldTime: 0 }))).toBe("invalid-roster");
    expect(code(() => createProject(t, { id: "PROJECT000000001", rosterKey: PARTY, visibility: "secret" as "gm", worldTime: 0 }))).toBe("invalid-visibility");
    expect(code(() => createProject({ ...t, phases: [] }, { id: "PROJECT000000001", rosterKey: PARTY, visibility: "gm", worldTime: 0 }))).toBe("invalid-template");
  });
});

describe("contribute", () => {
  const t = template([phase("a", { workDays: 10, workByDegree: [-100, 0, 200, 300] })]);

  it("adds two workers' days at the same world time, each scaled by its degree", () => {
    const project = start(t);
    const first = contribute(project, t, input({ actorUuid: VALEROS, degree: 2 }));
    const second = contribute(first.project, t, input({ actorUuid: KYRA, degree: 3 }));
    expect(first.progressAdded).toBe(200);
    expect(second.progressAdded).toBe(300);
    expect(second.project.phases.a!.progress).toBe(500);
    expect(Object.keys(second.project.contributions)).toHaveLength(2);
    expect(second.project.revision).toBe(2);
    // The input is never mutated.
    expect(project.phases.a!.progress).toBe(0);
    expect(project.contributions).toEqual({});
  });

  it("applies every degree's increment", () => {
    const base = contribute(start(t), t, input({ degree: 3 })).project;
    expect(contribute(base, t, input({ degree: 0, worldTime: 2 })).progressAdded).toBe(-100);
    expect(contribute(base, t, input({ degree: 1, worldTime: 2 })).progressAdded).toBe(0);
    expect(contribute(base, t, input({ degree: 2, worldTime: 2 })).progressAdded).toBe(200);
  });

  it("does not duplicate progress when the same contribution is replayed", () => {
    const once = input();
    const first = contribute(start(t), t, once);
    const replay = contribute(first.project, t, once);
    expect(replay.project).toBe(first.project);
    expect(replay.progressAdded).toBe(0);
    expect(replay.project.phases.a!.progress).toBe(200);
  });

  it("refuses a contribution ID reused for different work", () => {
    const once = input();
    const first = contribute(start(t), t, once);
    expect(code(() => contribute(first.project, t, { ...once, degree: 3 }))).toBe("contribution-id-reused");
  });

  it("caps progress at the work-days and floors it at zero", () => {
    const capped = template([phase("a", { workDays: 3, workByDegree: [-500, 0, 200, 500] })]);
    const setback = contribute(start(capped), capped, input({ degree: 0 }));
    expect(setback.project.phases.a!.progress).toBe(0);
    expect(setback.progressAdded).toBe(0);
    const big = contribute(setback.project, capped, input({ degree: 3, worldTime: 2 }));
    expect(big.project.phases.a!.progress).toBe(300);
    expect(big.progressAdded).toBe(300);
    expect(big.project.contributions[Object.keys(big.project.contributions)[1]!]!.progress).toBe(300);
  });

  it("locks a dependent phase until its dependency completes", () => {
    const chained = template([phase("a", { workDays: 2 }), phase("b", { dependsOn: ["a"] })]);
    let project = start(chained);
    expect(availablePhases(project, chained).map((p) => p.id)).toEqual(["a"]);
    expect(code(() => contribute(project, chained, input({ phaseId: "b" })))).toBe("phase-locked");
    const done = contribute(project, chained, input({ phaseId: "a", degree: 3 }));
    expect(done.phaseCompleted).toBe(true);
    project = done.project;
    expect(availablePhases(project, chained).map((p) => p.id)).toEqual(["b"]);
    expect(code(() => contribute(project, chained, input({ phaseId: "a", worldTime: 9 })))).toBe("phase-completed");
    expect(contribute(project, chained, input({ phaseId: "b" })).progressAdded).toBe(100);
  });

  it("completes deterministically: the phase when the target is reached, the project when all phases are", () => {
    const two = template([phase("a", { workDays: 2 }), phase("b", { workDays: 2 })]);
    const run = () => {
      let project = start(two);
      const steps = [
        { phaseId: "a", degree: 2 as const, contributionId: "C000000000000101" },
        { phaseId: "b", degree: 3 as const, contributionId: "C000000000000102" },
        { phaseId: "a", degree: 2 as const, contributionId: "C000000000000103", worldTime: 172800 },
      ];
      const flags: [boolean, boolean][] = [];
      for (const s of steps) {
        const r = contribute(project, two, input(s));
        flags.push([r.phaseCompleted, r.projectCompleted]);
        project = r.project;
      }
      return { project, flags };
    };
    const a = run();
    const b = run();
    expect(a.flags).toEqual([
      [false, false],
      [true, false],
      [true, true],
    ]);
    expect(a.project).toEqual(b.project);
    expect(a.project.status).toBe("completed");
    expect(a.project.phases.a).toEqual({ progress: 200, completed: true, completedAt: 172800, started: true });
    expect(availablePhases(a.project, two)).toEqual([]);
    expect(code(() => contribute(a.project, two, input({ phaseId: "a", worldTime: 999 })))).toBe("project-not-active");
  });

  it("waits for the required number of distinct contributors", () => {
    const group = template([phase("a", { workDays: 2, requiredContributors: 2 })]);
    const first = contribute(start(group), group, input({ actorUuid: VALEROS, degree: 3 }));
    expect(first.project.phases.a!.progress).toBe(200);
    expect(first.phaseCompleted).toBe(false);
    const second = contribute(first.project, group, input({ actorUuid: KYRA, degree: 1 }));
    expect(second.phaseCompleted).toBe(true);
  });

  it("covers checkEvery work-days per check, or what is left", () => {
    const weekly = template([phase("a", { checkEvery: 7, workDays: 8 })]);
    const project = start(weekly);
    expect(code(() => contribute(project, weekly, input({ days: 1 })))).toBe("invalid-days");
    expect(code(() => contribute(project, weekly, input({ days: 7.5 })))).toBe("invalid-days");
    expect(code(() => contribute(project, weekly, input({ days: 8 })))).toBe("invalid-days");
    expect(code(() => contribute(project, weekly, input({ days: 7, degree: 4 as 3 })))).toBe("invalid-degree");
    const first = contribute(project, weekly, input({ days: 7 })).project;
    expect(first.phases.a!.progress).toBe(700);
    // One work-day left: a one-day check finishes it. The same character may check again.
    const last = contribute(first, weekly, input({ days: 1 }));
    expect(last).toMatchObject({ progressAdded: 100, phaseCompleted: true });
    expect(code(() => contribute(first, weekly, input({ days: 7, phaseId: "zzz" })))).toBe("unknown-phase");
    expect(code(() => contribute(first, weekly, input({ days: 7, phaseId: "constructor" })))).toBe("unknown-phase");
  });

  it("refuses work on a phase with materials until it is started", () => {
    const stocked = template([phase("a", { materials: [{ type: "currency", copper: 100 }] })]);
    const project = start(stocked);
    expect(project.phases.a!.started).toBe(false);
    expect(code(() => contribute(project, stocked, input()))).toBe("phase-not-started");
  });

  it("refuses a project from another template version", () => {
    const project = start(t);
    expect(code(() => contribute(project, { ...t, version: 2 }, input()))).toBe("template-mismatch");
  });
});

describe("rewards", () => {
  const t = template([
    phase("a", {
      workDays: 1,
      rewards: [
        { type: "currency", copper: 250 },
        { type: "item", itemUuid: "Compendium.pf2e.equipment-srd.Item.abcdefghijklmnop", quantity: 2 },
        { type: "note", text: "A favour from the guild." },
      ],
    }),
  ]);

  it("grants a completed phase's rewards exactly once", () => {
    const project = start(t);
    expect(code(() => rewardSteps(project, t, "a", VALEROS))).toBe("phase-not-completed");
    const done = contribute(project, t, input()).project;
    const first = rewardSteps(done, t, "a", VALEROS);
    expect(first.steps.map((s) => s.kind)).toEqual(["add-coins", "create-item", "manual"]);
    expect(first.steps[0]!.params).toEqual({ copper: 250, reason: "project-reward" });
    expect(first.steps[1]!.params).toEqual({ itemUuid: "Compendium.pf2e.equipment-srd.Item.abcdefghijklmnop", quantity: 2 });
    expect(first.steps[2]!.label).toBe("A favour from the guild.");
    const ids = first.steps.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]{1,40}$/);
    expect(first.project.rewardsGranted).toEqual(["a"]);
    expect(done.rewardsGranted).toEqual([]);
    const second = rewardSteps(first.project, t, "a", VALEROS);
    expect(second.steps).toEqual([]);
    expect(second.project).toBe(first.project);
  });

  it("keeps step IDs short for long phase IDs", () => {
    const long = "p".repeat(40);
    const lt = template([phase(long, { workDays: 1, rewards: [{ type: "note", text: "x" }, { type: "note", text: "y" }] })]);
    const done = contribute(start(lt), lt, input({ phaseId: long })).project;
    const ids = rewardSteps(done, lt, long, VALEROS).steps.map((s) => s.id);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]{1,40}$/);
  });
});

describe("cancelProject", () => {
  it("cancels an active project once and refuses a completed one", () => {
    const t = template([phase("a", { workDays: 1 })]);
    const project = start(t);
    const cancelled = cancelProject(project, 10);
    expect(cancelled.status).toBe("cancelled");
    expect(project.status).toBe("active");
    expect(cancelProject(cancelled, 11)).toBe(cancelled);
    expect(code(() => contribute(cancelled, t, input()))).toBe("project-not-active");
    const done = contribute(project, t, input()).project;
    expect(code(() => cancelProject(done, 12))).toBe("project-completed");
  });
});

describe("parseProject", () => {
  it("round-trips a stored project and rejects tampering", () => {
    const t = template([phase("a", { workDays: 3 })]);
    const project = contribute(start(t), t, input()).project;
    expect(parseProject(JSON.parse(JSON.stringify(project)))).toEqual(project);
    expect(code(() => parseProject({ ...project, extra: 1 }))).toBe("corrupt-state");
    expect(code(() => parseProject({ ...project, houseRule: false }))).toBe("corrupt-state");
    expect(code(() => parseProject({ ...project, phases: { a: { progress: -1, completed: false, completedAt: null, started: true } } }))).toBe("corrupt-state");
  });
});

describe("validateTemplate", () => {
  const good = template([phase("a"), phase("b", { dependsOn: ["a"] })]);

  it("accepts a valid template and returns a copy", () => {
    const result = validateTemplate(good);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.template).toEqual(good);
      expect(result.template).not.toBe(good);
    }
  });

  it("strips control characters from strings", () => {
    const result = validateTemplate({ ...good, name: "Bad\u0000name\u0007" });
    expect(result.ok && result.template.name).toBe("Bad name");
  });

  it("rejects a two-phase cycle", () => {
    const problems = problemsOf(template([phase("a", { dependsOn: ["b"] }), phase("b", { dependsOn: ["a"] })]));
    expect(problems.filter((p) => p.endsWith("cycle"))).toHaveLength(2);
  });

  it("rejects a self-dependency", () => {
    expect(problemsOf(template([phase("a", { dependsOn: ["a"] })]))).toEqual(["template.phases[0].dependsOn: cycle"]);
  });

  it("rejects a longer cycle but not a diamond", () => {
    expect(problemsOf(template([phase("a", { dependsOn: ["c"] }), phase("b", { dependsOn: ["a"] }), phase("c", { dependsOn: ["b"] })])).length).toBe(3);
    expect(problemsOf(template([phase("a"), phase("b", { dependsOn: ["a"] }), phase("c", { dependsOn: ["a"] }), phase("d", { dependsOn: ["b", "c"] })]))).toEqual([]);
  });

  it("rejects an unknown dependency", () => {
    expect(problemsOf(template([phase("a", { dependsOn: ["ghost"] })]))).toEqual(["template.phases[0].dependsOn: unknown-dependency"]);
  });

  it("rejects duplicate phase IDs and reserved phase IDs", () => {
    expect(problemsOf(template([phase("a"), phase("a")]))).toContain("template.phases[1].id: duplicate-id");
    expect(problemsOf(template([phase("constructor")]))).toContain("template.phases[0].id: reserved-id");
  });

  it("rejects negative, non-integer and non-finite numbers", () => {
    expect(problemsOf(template([phase("a", { workDays: -5 })]))).toEqual(["template.phases[0].workDays: out-of-range"]);
    expect(problemsOf(template([phase("a", { workDays: 2.5 })]))).toEqual(["template.phases[0].workDays: expected-integer"]);
    expect(problemsOf(template([phase("a", { checkEvery: Number.NaN })]))).toEqual(["template.phases[0].checkEvery: expected-integer"]);
    expect(problemsOf(template([phase("a", { workByDegree: [0, 0, Infinity, 1] })]))).toEqual(["template.phases[0].workByDegree[2]: expected-integer"]);
    expect(problemsOf(template([phase("a", { workByDegree: [0, 0, 100, 900] })]))).toEqual(["template.phases[0].workByDegree[3]: out-of-range"]);
    expect(problemsOf(template([phase("a", { materials: [{ type: "currency", copper: -1 }] })]))).toEqual(["template.phases[0].materials[0].copper: out-of-range"]);
    expect(problemsOf(template([phase("a", { workByDegree: [0, 1, 2] as unknown as [number, number, number, number] })]))).toEqual([
      "template.phases[0].workByDegree: too-few",
    ]);
    expect(problemsOf(template([phase("a", { requiredContributors: 3, maxWorkers: 2 })]))).toEqual(["template.phases[0].maxWorkers: below-required-contributors"]);
  });

  it("rejects unknown material, requirement and reward types and malformed items", () => {
    const bad = (entry: unknown) => template([phase("a", { materials: [entry as never] })]);
    expect(problemsOf(bad({ type: "macro", script: "game.actors.forEach(a => a.delete())" }))).toEqual(["template.phases[0].materials[0].type: unknown-type"]);
    expect(problemsOf(bad({ type: "item", slug: "Not A Slug", name: "x", quantity: 1 }))).toEqual(["template.phases[0].materials[0].slug: invalid-id"]);
    expect(problemsOf(bad({ type: "item", slug: "lumber", name: "Lumber", quantity: 0 }))).toEqual(["template.phases[0].materials[0].quantity: out-of-range"]);
    expect(problemsOf(template([phase("a", { requirements: [{ type: "spell", slug: "x" } as never] })]))).toEqual(["template.phases[0].requirements[0].type: unknown-type"]);
    expect(problemsOf(template([phase("a", { requirements: [{ type: "level", min: 40 }] })]))).toEqual(["template.phases[0].requirements[0].min: out-of-range"]);
    expect(problemsOf(template([phase("a", { rewards: [{ type: "item", itemUuid: "not a uuid", quantity: 1 }] })]))).toEqual(["template.phases[0].rewards[0].itemUuid: invalid-uuid"]);
    expect(problemsOf(template([phase("a", { rewards: [{ type: "xp", amount: 10 } as never] })]))).toEqual(["template.phases[0].rewards[0].type: unknown-type"]);
  });

  it("rejects unknown keys at every level", () => {
    expect(problemsOf({ ...good, onComplete: "x" })).toEqual(["template.onComplete: unknown-key"]);
    expect(problemsOf(template([{ ...phase("a"), script: "x" } as ProjectPhase]))).toEqual(["template.phases[0].script: unknown-key"]);
    expect(problemsOf(template([phase("a", { dc: { type: "fixed", value: 15, formula: "1d20" } as never })]))).toEqual(["template.phases[0].dc.formula: unknown-key"]);
    expect(problemsOf(template([phase("a", { materials: [{ type: "note", text: "x", html: "<b>" } as never] })]))).toEqual(["template.phases[0].materials[0].html: unknown-key"]);
  });

  it("rejects function values, class instances and accessors without calling them", () => {
    let called = false;
    const fn = () => {
      called = true;
      return "x";
    };
    expect(problemsOf({ ...good, name: fn })).toEqual(["template.name: expected-string"]);
    expect(problemsOf(template([phase("a", { dc: new (class Dc { type = "gm"; })() as never })]))).toEqual(["template.phases[0].dc: expected-object"]);
    expect(problemsOf(fn)).toEqual(["template: expected-object"]);
    const sneaky = { ...good };
    Object.defineProperty(sneaky, "description", { get: fn, enumerable: true });
    expect(problemsOf(sneaky)).toEqual(["template.description: accessor-property"]);
    expect(called).toBe(false);
  });

  it("treats a string that looks like code as plain text", () => {
    const result = validateTemplate({ ...good, description: "${process.exit()} <script>alert(1)</script>" });
    expect(result.ok).toBe(true);
  });

  it("rejects a __proto__ key", () => {
    const raw: unknown = JSON.parse(JSON.stringify(good).replace('"schema":2', '"__proto__":{"houseRule":true},"schema":2'));
    expect(problemsOf(raw)).toEqual(["template.__proto__: unknown-key"]);
  });

  it("rejects oversized and empty strings", () => {
    expect(problemsOf({ ...good, name: "x".repeat(101) })).toEqual(["template.name: too-long"]);
    expect(problemsOf({ ...good, description: "x".repeat(2001) })).toEqual(["template.description: too-long"]);
    expect(problemsOf(template([phase("a", { rewards: [{ type: "note", text: "x".repeat(501) }] })]))).toEqual(["template.phases[0].rewards[0].text: too-long"]);
    expect(problemsOf({ ...good, name: " \u0000 " })).toEqual(["template.name: empty"]);
  });

  it("rejects too many or too few phases and bad skills", () => {
    const many = Array.from({ length: 51 }, (_, i) => phase(`p${i}`));
    expect(problemsOf(template(many))).toEqual(["template.phases: too-many"]);
    expect(problemsOf(template([]))).toEqual(["template.phases: too-few"]);
    expect(problemsOf(template([phase("a", { skills: [] })]))).toEqual(["template.phases[0].skills: too-few"]);
    expect(problemsOf(template([phase("a", { skills: ["Arcana"] })]))).toEqual(["template.phases[0].skills[0]: invalid-id"]);
    expect(problemsOf(template([phase("a", { skills: ["arcana", "arcana"] })]))).toEqual(["template.phases[0].skills: duplicate"]);
  });

  it("requires the house-rule label, the schema and a valid ID", () => {
    expect(problemsOf({ ...good, houseRule: false })).toEqual(["template.houseRule: must-be-house-rule"]);
    expect(problemsOf({ ...good, schema: 3 })).toEqual(["template.schema: unsupported-schema"]);
    expect(problemsOf({ ...good, id: "../../etc" })).toEqual(["template.id: invalid-id"]);
    expect(problemsOf({ ...good, version: 0 })).toEqual(["template.version: out-of-range"]);
  });

  it("validates DC descriptions", () => {
    expect(problemsOf(template([phase("a", { dc: { type: "level", level: 26, adjustment: "normal" } })]))).toEqual(["template.phases[0].dc.level: out-of-range"]);
    expect(problemsOf(template([phase("a", { dc: { type: "level", level: 3, adjustment: "brutal" as "hard" } })]))).toEqual(["template.phases[0].dc.adjustment: unknown-adjustment"]);
    expect(problemsOf(template([phase("a", { dc: { type: "roll" } as never })]))).toEqual(["template.phases[0].dc.type: unknown-type"]);
  });
});

describe("example templates", () => {
  it("all validate, are house rules, and say so", () => {
    expect(EXAMPLE_PROJECT_TEMPLATES).toHaveLength(4);
    for (const example of EXAMPLE_PROJECT_TEMPLATES) {
      const result = validateTemplate(example);
      expect(result.ok, JSON.stringify(result)).toBe(true);
      expect(example.houseRule).toBe(true);
      expect(example.description).toContain("Example house-rule project, not rules as written.");
    }
    expect(new Set(EXAMPLE_PROJECT_TEMPLATES.map((t) => t.id)).size).toBe(4);
  });

  it("include a construction project with dependent phases that can run to completion", () => {
    const construction = EXAMPLE_PROJECT_TEMPLATES.find((t) => t.id === "pf2eamExBuild001")!;
    expect(construction.phases.length).toBeGreaterThanOrEqual(2);
    let project = start(construction);
    let time = 0;
    while (project.status === "active") {
      // A phase with materials is started first (as if the stockpile held them).
      for (const open of openPhases(project, construction)) if (!project.phases[open.id]!.started) project = { ...project, phases: { ...project.phases, [open.id]: { ...project.phases[open.id]!, started: true } } };
      const [next] = availablePhases(project, construction);
      expect(next).toBeDefined();
      for (const actor of [VALEROS, KYRA]) {
        if (project.phases[next!.id]!.completed) break;
        project = contribute(project, construction, input({ phaseId: next!.id, actorUuid: actor, days: nextCheckDays(project, next!), degree: 3, worldTime: time })).project;
      }
      time += 86400;
      expect(time).toBeLessThan(86400 * 100);
    }
    expect(project.status).toBe("completed");
  });
});
