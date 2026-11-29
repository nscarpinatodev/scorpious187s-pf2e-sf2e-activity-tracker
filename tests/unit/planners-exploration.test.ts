import { describe, expect, it } from "vitest";
import { STEP_KINDS, type ActivityDefinition, type Assignment, type Degree } from "../../src/domain/types.ts";
import { EXPLORATION_PLANNERS, identifyMagic, refocus, repair, travelChecks, treatWounds, TREAT_WOUNDS_TIERS } from "../../src/rules/exploration.ts";
import { DEGREE_LABELS, PlannerRegistry, type ActorReading, type ItemReading, type PlanInput, type PlannedOutcome } from "../../src/rules/planners.ts";
import { KYRA, makeRegistry, VALEROS } from "../fixtures/helpers.ts";

/*
 * Unit tests for the exploration planners (PF2e Remaster). Pure functions with hand-built readings:
 * nothing here touches Foundry, so these are mock-level tests, not runtime tests.
 */

const registry = makeRegistry("pf2e");
const ITEM = "Actor.VALEROS000000001.Item.SWORD00000000001";
const TREAT_WOUNDS_IMMUNITY = "Compendium.pf2e.feat-effects.Item.Lb4q2bBAgxamtix5";

function def(id: string): ActivityDefinition {
  const definition = registry.get(id);
  if (!definition) throw new Error(`No pf2e definition for ${id}`);
  return definition;
}

function assignment(overrides: Partial<Assignment> = {}): Assignment {
  return {
    id: "ASSIGN0000000001",
    actorUuid: KYRA,
    activityId: "pf2e.treat-wounds",
    mode: "exploration",
    lane: "task",
    inputs: {},
    targetUuids: [],
    plannedStart: null,
    start: 1000,
    due: 1600,
    status: "due",
    revision: 1,
    originUserId: null,
    sourceRule: { publication: "Pathfinder Player Core", remaster: true, compendiumUuid: null },
    visibility: "public",
    operationId: null,
    note: "",
    createdWorldTime: 1000,
    updatedWorldTime: 1000,
    durationSeconds: 600,
    remainingSeconds: null,
    suspendedBy: null,
    overrideReason: null,
    daysWorked: 0,
    job: {},
    outcome: null,
    ...overrides,
  };
}

function item(overrides: Partial<ItemReading> = {}): ItemReading {
  return {
    uuid: "Actor.KYRA000000000001.Item.TOOLKIT000000001",
    name: "Healer's Toolkit",
    slug: "healers-toolkit",
    type: "equipment",
    level: 0,
    rarity: "common",
    hp: null,
    hardness: 0,
    equipped: false,
    held: false,
    identified: true,
    ...overrides,
  };
}

function actor(overrides: Partial<ActorReading> = {}): ActorReading {
  return {
    uuid: KYRA,
    name: "Kyra",
    type: "character",
    level: 5,
    hp: { value: 40, max: 40, temp: 0 },
    dying: 0,
    wounded: 0,
    focus: null,
    skills: {},
    feats: [],
    items: [],
    conModifier: 1,
    traits: ["human", "humanoid"],
    ...overrides,
  };
}

const heldToolkit = item({ held: true });

function healer(medicineRank: number, overrides: Partial<ActorReading> = {}): ActorReading {
  return actor({ skills: { medicine: { rank: medicineRank, label: "Medicine" } }, items: [heldToolkit], ...overrides });
}

function patient(overrides: Partial<ActorReading> = {}): ActorReading {
  return actor({ uuid: VALEROS, name: "Valeros", hp: { value: 10, max: 50, temp: 0 }, wounded: 1, ...overrides });
}

function input(activityId: string, overrides: Partial<PlanInput> = {}): PlanInput {
  return {
    definition: def(activityId),
    assignment: assignment({ activityId }),
    worldTime: 1600,
    actor: actor(),
    targets: [],
    method: "rolled",
    degree: 2,
    check: null,
    secret: false,
    dice: {},
    ...overrides,
  };
}

function treatInput(overrides: Partial<PlanInput> & { inputs?: Record<string, unknown> } = {}): PlanInput {
  const { inputs, ...rest } = overrides;
  return input("pf2e.treat-wounds", {
    assignment: assignment({ activityId: "pf2e.treat-wounds", targetUuids: [VALEROS], inputs: { tier: "trained", fullHour: false, ...inputs } }),
    actor: healer(1),
    targets: [patient()],
    ...rest,
  });
}

/** Invariants every plan must keep, whatever the activity. */
function expectInvariants(plan: PlannedOutcome): void {
  const ids = new Set<string>();
  for (const step of plan.steps) {
    expect(STEP_KINDS).toContain(step.kind);
    expect(step.id).toMatch(/^[a-z0-9-]{1,40}$/);
    expect(ids.has(step.id)).toBe(false);
    ids.add(step.id);
    expect(JSON.parse(JSON.stringify(step.params))).toEqual(step.params);
  }
  if (plan.outcome.secret) {
    expect(plan.outcome.degree).toBeNull();
    for (const label of Object.values(DEGREE_LABELS)) expect(plan.outcome.summary).not.toContain(label);
  }
  if (plan.outcome.resolution === "no-check") expect(plan.outcome.degree).toBeNull();
  // Healing is applied at most once per target.
  const heals = plan.steps.filter((s) => s.kind === "set-actor-hp" && typeof s.params.amount === "number" && s.params.amount > 0);
  expect(new Set(heals.map((s) => s.targetUuid)).size).toBe(heals.length);
}

/* ---------------------------------------- Registration ---------------------------------------- */

describe("EXPLORATION_PLANNERS", () => {
  it("registers without conflicts and only for PF2e activities the registry defines", () => {
    const planners = new PlannerRegistry();
    for (const planner of EXPLORATION_PLANNERS) planners.register(planner);
    const ids = EXPLORATION_PLANNERS.flatMap((p) => p.activityIds);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id.startsWith("pf2e.")).toBe(true);
      expect(registry.has(id)).toBe(true);
      expect(planners.has(id)).toBe(true);
    }
    expect(planners.has("sf2e.treat-wounds")).toBe(false);
  });

  it("contains the five exploration planners", () => {
    expect(EXPLORATION_PLANNERS).toEqual([treatWounds, refocus, repair, identifyMagic, travelChecks]);
  });
});

/* ---------------------------------------- Treat Wounds ---------------------------------------- */

describe("Treat Wounds tiers", () => {
  it("uses DC 15/20/30/40 with +0/+10/+30/+50 healing, by Medicine rank", () => {
    expect(TREAT_WOUNDS_TIERS).toEqual({
      trained: { rank: 1, dc: 15, bonus: 0 },
      expert: { rank: 2, dc: 20, bonus: 10 },
      master: { rank: 3, dc: 30, bonus: 30 },
      legendary: { rank: 4, dc: 40, bonus: 50 },
    });
  });

  it("offers every tier on the form, defaulting to trained", () => {
    const tier = treatWounds.fields!.find((f) => f.name === "tier");
    expect(tier).toMatchObject({ kind: "select", default: "trained" });
    expect(tier && "options" in tier ? tier.options.map((o) => o.value) : []).toEqual(["trained", "expert", "master", "legendary"]);
  });
});

describe("Treat Wounds parseInputs", () => {
  it("takes the patient as the target and lasts 10 minutes", () => {
    expect(treatWounds.parseInputs!({ patient: VALEROS, tier: "expert" }, { actor: null })).toEqual({
      inputs: { tier: "expert", fullHour: false },
      targetUuids: [VALEROS],
      durationSeconds: 600,
      problems: [],
    });
  });

  it("lasts 1 hour when treating for a full hour", () => {
    expect(treatWounds.parseInputs!({ patient: VALEROS, fullHour: true }, { actor: null }).durationSeconds).toBe(3600);
  });

  it("only accepts a literal true for the full hour", () => {
    expect(treatWounds.parseInputs!({ patient: VALEROS, fullHour: "true" }, { actor: null }).inputs.fullHour).toBe(false);
  });

  it("falls back to the trained tier for an unknown tier", () => {
    expect(treatWounds.parseInputs!({ patient: VALEROS, tier: "mythic" }, { actor: null }).inputs.tier).toBe("trained");
  });

  // Own keys only (fixed): inherited keys must not pass as a tier.
  it("rejects inherited object keys as a tier", () => {
    for (const tier of ["__proto__", "toString", "constructor"]) {
      expect(treatWounds.parseInputs!({ patient: VALEROS, tier }, { actor: null }).inputs.tier).toBe("trained");
      expect(treatWounds.suggest!(treatInput({ inputs: { tier } })).dc).toBe(15);
    }
  });

  it("needs a patient", () => {
    const parsed = treatWounds.parseInputs!({ patient: "not a uuid" }, { actor: null });
    expect(parsed.targetUuids).toEqual([]);
    expect(parsed.problems).toEqual(["Choose a patient."]);
  });
});

describe("Treat Wounds eligibility", () => {
  it("allows a trained healer holding a toolkit to treat an injured living patient", () => {
    expect(treatWounds.eligibility!(treatInput())).toEqual({ problems: [], warnings: [], gmDecisions: [] });
  });

  it("needs trained Medicine", () => {
    expect(treatWounds.eligibility!(treatInput({ actor: healer(0) })).problems).toContain("The healer must be trained in Medicine.");
    expect(treatWounds.eligibility!(treatInput({ actor: actor({ items: [heldToolkit] }) })).problems).toContain("The healer must be trained in Medicine.");
  });

  it.each([
    ["expert", 1, "expert", "trained"],
    ["master", 2, "master", "expert"],
    ["legendary", 3, "legendary", "master"],
  ])("needs the rank for the %s DC", (tier, rank, needed, has) => {
    const result = treatWounds.eligibility!(treatInput({ actor: healer(rank), inputs: { tier } }));
    expect(result.problems).toEqual([`This DC needs ${needed} Medicine; the healer is ${has}.`]);
  });

  it("allows a higher tier at the right rank", () => {
    expect(treatWounds.eligibility!(treatInput({ actor: healer(4), inputs: { tier: "legendary" } })).problems).toEqual([]);
    expect(treatWounds.eligibility!(treatInput({ actor: healer(3), inputs: { tier: "expert" } })).problems).toEqual([]);
  });

  it("needs a healer's toolkit worn or held, not just carried", () => {
    const toolkit = "The healer must wear or hold a healer's toolkit.";
    expect(treatWounds.eligibility!(treatInput({ actor: healer(1, { items: [] }) })).problems).toEqual([toolkit]);
    expect(treatWounds.eligibility!(treatInput({ actor: healer(1, { items: [item()] }) })).problems).toEqual([toolkit]);
    expect(treatWounds.eligibility!(treatInput({ actor: healer(1, { items: [item({ equipped: true })] }) })).problems).toEqual([]);
    expect(treatWounds.eligibility!(treatInput({ actor: healer(1, { items: [item({ slug: "healers-toolkit-expanded", held: true })] }) })).problems).toEqual([]);
    expect(treatWounds.eligibility!(treatInput({ actor: healer(1, { items: [item({ slug: "repair-toolkit", held: true })] }) })).problems).toEqual([toolkit]);
    expect(treatWounds.eligibility!(treatInput({ actor: healer(1, { items: [item({ slug: null, held: true })] }) })).problems).toEqual([toolkit]);
  });

  it("reports a patient that no longer resolves", () => {
    expect(treatWounds.eligibility!(treatInput({ targets: [null] })).problems).toEqual(["The patient no longer exists."]);
    expect(treatWounds.eligibility!(treatInput({ targets: [item()] })).problems).toEqual(["The patient no longer exists."]);
  });

  it("refuses an uninjured patient but allows one that is only wounded", () => {
    expect(treatWounds.eligibility!(treatInput({ targets: [patient({ hp: { value: 50, max: 50, temp: 0 }, wounded: 0 })] })).problems).toEqual([
      "The patient is not injured.",
    ]);
    expect(treatWounds.eligibility!(treatInput({ targets: [patient({ hp: { value: 50, max: 50, temp: 0 }, wounded: 2 })] })).problems).toEqual([]);
  });

  it("refuses a patient without Hit Points", () => {
    expect(treatWounds.eligibility!(treatInput({ targets: [patient({ hp: null })] })).problems).toContain("The patient has no Hit Points.");
  });

  it.each(["construct", "undead"])("refuses a %s patient (not a living creature)", (trait) => {
    expect(treatWounds.eligibility!(treatInput({ targets: [patient({ traits: [trait] })] })).problems).toContain("Treat Wounds works on living creatures.");
  });

  it("warns, without blocking, when the patient is dying", () => {
    const result = treatWounds.eligibility!(treatInput({ targets: [patient({ dying: 1, hp: { value: 0, max: 50, temp: 0 } })] }));
    expect(result.problems).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/dying/);
  });

  it("turns feats it does not automate into GM decisions", () => {
    const feats = ["continual-recovery", "ward-medic", "risky-surgery", "natural-medicine", "mortal-healing", "assurance"];
    const result = treatWounds.eligibility!(treatInput({ actor: healer(1, { feats }) }));
    expect(result.gmDecisions).toHaveLength(feats.length);
    expect(result.problems).toEqual([]);
    expect(treatWounds.eligibility!(treatInput({ actor: healer(1, { feats: ["battle-medicine"] }) })).gmDecisions).toEqual([]);
  });

  // Natural Medicine (Player Core): Nature may be used instead of Medicine.
  it("lets a healer with Natural Medicine and trained Nature start Treat Wounds", () => {
    const naturalist = actor({ skills: { nature: { rank: 1, label: "Nature" } }, feats: ["natural-medicine"], items: [heldToolkit] });
    expect(treatWounds.eligibility!(treatInput({ actor: naturalist })).problems).toEqual([]);
  });
});

describe("Treat Wounds suggest", () => {
  it.each([
    ["trained", 15],
    ["expert", 20],
    ["master", 30],
    ["legendary", 40],
  ])("suggests the %s DC (%i), public, Medicine first", (tier, dc) => {
    const suggestion = treatWounds.suggest!(treatInput({ inputs: { tier } }));
    expect(suggestion).toMatchObject({ dc, secret: false });
    expect(suggestion.statistics[0]).toBe("medicine");
  });
});

describe("Treat Wounds dice", () => {
  const dice = (degree: Degree | null, tier = "trained") => treatWounds.dice!(treatInput({ degree, inputs: { tier } }));

  it("rolls 4d8 plus the tier bonus on a critical success", () => {
    expect(dice(3)).toEqual([{ key: "healing", formula: "4d8", label: "Treat Wounds: critical success", purpose: "healing" }]);
    expect(dice(3, "expert")[0]!.formula).toBe("4d8+10");
    expect(dice(3, "master")[0]!.formula).toBe("4d8+30");
    expect(dice(3, "legendary")[0]!.formula).toBe("4d8+50");
  });

  it("rolls 2d8 plus the tier bonus on a success", () => {
    expect(dice(2)).toEqual([{ key: "healing", formula: "2d8", label: "Treat Wounds: success", purpose: "healing" }]);
    expect(dice(2, "expert")[0]!.formula).toBe("2d8+10");
    expect(dice(2, "legendary")[0]!.formula).toBe("2d8+50");
  });

  it("rolls 1d8 damage on a critical failure, as damage for the GM to apply", () => {
    expect(dice(0, "legendary")).toEqual([{ key: "damage", formula: "1d8", label: "Treat Wounds: critical failure damage", purpose: "damage" }]);
  });

  it("rolls nothing on a failure or without a degree", () => {
    expect(dice(1)).toEqual([]);
    expect(dice(null)).toEqual([]);
  });
});

describe("Treat Wounds plan", () => {
  it("heals once and removes wounded on a success", () => {
    const plan = treatWounds.plan(treatInput({ degree: 2, dice: { healing: 12 } }));
    expectInvariants(plan);
    expect(plan.steps.map((s) => [s.id, s.kind])).toEqual([
      ["heal", "set-actor-hp"],
      ["wounded", "remove-condition"],
      ["immunity", "apply-effect"],
    ]);
    expect(plan.steps[0]).toMatchObject({ targetUuid: VALEROS, params: { amount: 12 } });
    expect(plan.steps[1]).toMatchObject({ targetUuid: VALEROS, params: { slug: "wounded" } });
    expect(plan.outcome).toEqual({ resolution: "rolled", degree: 2, secret: false, summary: "Success: 12 Hit Points." });
    expect(plan.keepOpen).toBe(false);
    expect(plan.warnings).toEqual([]);
  });

  it("heals the rolled total on a critical success (the bonus is already in the formula)", () => {
    const plan = treatWounds.plan(treatInput({ degree: 3, dice: { healing: 28 }, inputs: { tier: "expert" } }));
    expectInvariants(plan);
    expect(plan.steps[0]).toMatchObject({ kind: "set-actor-hp", params: { amount: 28 } });
    expect(plan.outcome.summary).toBe("Critical success: 28 Hit Points.");
  });

  it("doubles the Hit Points regained for a full hour of treatment", () => {
    const plan = treatWounds.plan(treatInput({ degree: 2, dice: { healing: 12 }, inputs: { fullHour: true } }));
    expectInvariants(plan);
    expect(plan.steps.filter((s) => s.kind === "set-actor-hp")).toHaveLength(1);
    expect(plan.steps[0]!.params.amount).toBe(24);
    expect(plan.outcome.summary).toBe("Success: 24 Hit Points (doubled for a full hour).");
  });

  it("does not double the critical failure damage for a full hour", () => {
    const plan = treatWounds.plan(treatInput({ degree: 0, dice: { damage: 5 }, inputs: { fullHour: true } }));
    expect(plan.steps[0]!.params.amount).toBe(5);
  });

  it("leaves critical failure damage as a manual step, never applied by the module", () => {
    const plan = treatWounds.plan(treatInput({ degree: 0, dice: { damage: 5 } }));
    expectInvariants(plan);
    expect(plan.steps.map((s) => [s.id, s.kind])).toEqual([
      ["damage", "manual"],
      ["immunity", "apply-effect"],
    ]);
    expect(plan.steps[0]).toMatchObject({ targetUuid: VALEROS, params: { amount: 5 } });
    expect(plan.steps.some((s) => s.kind === "set-actor-hp" || s.kind === "remove-condition")).toBe(false);
    expect(plan.outcome.summary).toBe("Critical failure: 5 damage.");
  });

  it("changes nothing but the immunity on a failure", () => {
    const plan = treatWounds.plan(treatInput({ degree: 1 }));
    expectInvariants(plan);
    expect(plan.steps.map((s) => s.id)).toEqual(["immunity"]);
    expect(plan.outcome.summary).toBe("Failure: no healing.");
  });

  it.each([0, 1, 2, 3] as const)("starts 1 hour of immunity from the start of treatment on degree %i", (degree) => {
    const plan = treatWounds.plan(treatInput({ degree, dice: { healing: 10, damage: 3 }, worldTime: 1600 }));
    const immunity = plan.steps.find((s) => s.id === "immunity");
    expect(immunity).toEqual({
      id: "immunity",
      kind: "apply-effect",
      targetUuid: VALEROS,
      label: "Treat Wounds immunity for 1 hour from the start of treatment",
      params: { effectUuid: TREAT_WOUNDS_IMMUNITY, start: 1000 },
    });
    expect(plan.cooldowns).toEqual([{ activityId: "pf2e.treat-wounds", targetUuid: VALEROS, start: 1000, expires: 4600 }]);
  });

  it("counts the immunity from world time when the assignment has no start", () => {
    const base = treatInput({ degree: 1 });
    const plan = treatWounds.plan({ ...base, assignment: { ...base.assignment, start: null }, worldTime: 2000 });
    expect(plan.cooldowns).toEqual([{ activityId: "pf2e.treat-wounds", targetUuid: VALEROS, start: 2000, expires: 5600 }]);
  });

  it("hands healing to the system's own tools when the patient is dying", () => {
    const plan = treatWounds.plan(treatInput({ degree: 2, dice: { healing: 9 }, targets: [patient({ dying: 2, hp: { value: 0, max: 50, temp: 0 } })] }));
    expectInvariants(plan);
    expect(plan.steps[0]).toMatchObject({ id: "heal", kind: "manual", params: { amount: 9 } });
    expect(plan.steps.some((s) => s.kind === "set-actor-hp")).toBe(false);
    expect(plan.warnings).toHaveLength(1);
  });

  it("treats a patient at 0 Hit Points as dying even without the condition", () => {
    const plan = treatWounds.plan(treatInput({ degree: 2, dice: { healing: 9 }, targets: [patient({ hp: { value: 0, max: 50, temp: 0 } })] }));
    expect(plan.steps[0]!.kind).toBe("manual");
  });

  // The system heals a dying patient (raising wounded); the module removes wounded only after that.
  // Steps run strictly in order, and a manual step holds back everything after it until the GM has done it.
  it("removes wounded only after the system's own healing of a dying patient", () => {
    const plan = treatWounds.plan(treatInput({ degree: 2, dice: { healing: 9 }, targets: [patient({ dying: 1, hp: { value: 0, max: 50, temp: 0 } })] }));
    const ids = plan.steps.map((s) => s.id);
    expect(plan.steps[0]).toMatchObject({ id: "heal", kind: "manual" });
    expect(ids.indexOf("wounded")).toBeGreaterThan(ids.indexOf("heal"));
  });

  it("asks the GM to choose a patient when there is none, and records nothing", () => {
    const base = treatInput({ degree: 2, dice: { healing: 9 } });
    const plan = treatWounds.plan({ ...base, assignment: { ...base.assignment, targetUuids: [] }, targets: [] });
    expect(plan.steps).toEqual([]);
    expect(plan.cooldowns).toEqual([]);
    expect(plan.gmDecisions).toHaveLength(1);
  });

  it("still targets the stored patient UUID when the reading is missing", () => {
    const plan = treatWounds.plan(treatInput({ degree: 2, dice: { healing: 9 }, targets: [null] }));
    expect(plan.steps.every((s) => s.targetUuid === VALEROS)).toBe(true);
    expect(plan.steps[0]!.kind).toBe("set-actor-hp");
  });

  it("heals 0 when the healing roll is missing rather than inventing a number", () => {
    const plan = treatWounds.plan(treatInput({ degree: 2, dice: {} }));
    expect(plan.steps[0]!.params.amount).toBe(0);
  });

  it("records a GM decision without a degree", () => {
    const plan = treatWounds.plan(treatInput({ method: "manual", degree: null }));
    expectInvariants(plan);
    expect(plan.outcome).toMatchObject({ resolution: "manual", degree: null, summary: "Decided by the GM." });
    expect(plan.steps.map((s) => s.id)).toEqual(["immunity"]);
  });

  it("hides the degree and the summary of a secret check", () => {
    const plan = treatWounds.plan(treatInput({ degree: 3, dice: { healing: 20 }, secret: true }));
    expectInvariants(plan);
    expect(plan.outcome).toEqual({ resolution: "rolled", degree: null, secret: true, summary: "Resolved by the GM." });
  });
});

/* ---------------------------------------- Refocus ---------------------------------------- */

describe("Refocus", () => {
  const focusActor = (value: number, max: number) => actor({ focus: { value, max } });

  it("needs a focus pool that is not full", () => {
    expect(refocus.eligibility!(input("pf2e.refocus", { actor: actor() })).problems).toEqual(["The character has no focus pool."]);
    expect(refocus.eligibility!(input("pf2e.refocus", { actor: null })).problems).toEqual(["The character has no focus pool."]);
    expect(refocus.eligibility!(input("pf2e.refocus", { actor: focusActor(2, 2) })).problems).toEqual(["The focus pool is already full."]);
    expect(refocus.eligibility!(input("pf2e.refocus", { actor: focusActor(0, 2) })).problems).toEqual([]);
  });

  it("restores 1 Focus Point to the character", () => {
    const plan = refocus.plan(input("pf2e.refocus", { method: "no-check", degree: null, actor: focusActor(0, 3) }));
    expectInvariants(plan);
    expect(plan.steps).toEqual([{ id: "focus", kind: "set-focus", targetUuid: KYRA, label: "Restore 1 Focus Point (up to the maximum)", params: { amount: 1 } }]);
    expect(plan.outcome).toEqual({ resolution: "no-check", degree: null, secret: false, summary: "Restored 1 Focus Point." });
  });

  it("never records a degree for a no-check activity", () => {
    const plan = refocus.plan(input("pf2e.refocus", { method: "no-check", degree: 3, actor: focusActor(0, 1) }));
    expect(plan.outcome.degree).toBeNull();
  });

  it("restores nothing without a pool or with a full pool", () => {
    expect(refocus.plan(input("pf2e.refocus", { method: "no-check", degree: null, actor: actor() })).steps).toEqual([]);
    expect(refocus.plan(input("pf2e.refocus", { method: "no-check", degree: null, actor: focusActor(1, 1) })).steps).toEqual([]);
    expect(refocus.plan(input("pf2e.refocus", { method: "no-check", degree: null, actor: null })).steps).toEqual([]);
  });
});

/* ---------------------------------------- Repair ---------------------------------------- */

describe("Repair", () => {
  const sword = (overrides: Partial<ItemReading> = {}) =>
    item({ uuid: ITEM, name: "Longsword", slug: "longsword", type: "weapon", level: 3, hp: { value: 10, max: 20, brokenThreshold: 10 }, hardness: 5, ...overrides });
  const toolkit = item({ name: "Repair Toolkit", slug: "repair-toolkit", held: true });
  const crafter = (rank: number, overrides: Partial<ActorReading> = {}) =>
    actor({ skills: rank > 0 ? { crafting: { rank, label: "Crafting" } } : {}, items: [toolkit], ...overrides });
  const repairInput = (overrides: Partial<PlanInput> = {}) =>
    input("pf2e.repair", { assignment: assignment({ activityId: "pf2e.repair", targetUuids: [ITEM] }), actor: crafter(1), targets: [sword()], ...overrides });

  it("parses the item to repair", () => {
    expect(repair.parseInputs!({ item: ITEM }, { actor: null })).toEqual({ inputs: {}, targetUuids: [ITEM], durationSeconds: null, problems: [] });
    expect(repair.parseInputs!({}, { actor: null })).toMatchObject({ targetUuids: [], problems: ["Choose an item to repair."] });
  });

  it("needs a repair toolkit worn or held", () => {
    expect(repair.eligibility!(repairInput()).problems).toEqual([]);
    expect(repair.eligibility!(repairInput({ actor: crafter(1, { items: [] }) })).problems).toEqual(["The character must wear or hold a repair toolkit."]);
    expect(repair.eligibility!(repairInput({ actor: crafter(1, { items: [item({ slug: "repair-toolkit" })] }) })).problems).toEqual([
      "The character must wear or hold a repair toolkit.",
    ]);
    expect(repair.eligibility!(repairInput({ actor: crafter(1, { items: [item({ slug: "repair-toolkit-superb", equipped: true })] }) })).problems).toEqual([]);
    expect(repair.eligibility!(repairInput({ actor: crafter(1, { items: [heldToolkit] }) })).problems).toEqual(["The character must wear or hold a repair toolkit."]);
  });

  it("needs a damaged item that is not destroyed", () => {
    expect(repair.eligibility!(repairInput({ targets: [null] })).problems).toEqual(["The item no longer exists."]);
    expect(repair.eligibility!(repairInput({ targets: [patient()] })).problems).toEqual(["The item no longer exists."]);
    expect(repair.eligibility!(repairInput({ targets: [sword({ hp: null })] })).problems).toEqual(["This item has no Hit Points, so it cannot be repaired by the module."]);
    expect(repair.eligibility!(repairInput({ targets: [sword({ hp: { value: 0, max: 20, brokenThreshold: 10 } })] })).problems).toEqual([
      "A destroyed item cannot be repaired.",
    ]);
    expect(repair.eligibility!(repairInput({ targets: [sword({ hp: { value: 20, max: 20, brokenThreshold: 10 } })] })).problems).toEqual(["The item is not damaged."]);
  });

  it("allows repairing a broken (not destroyed) item", () => {
    expect(repair.eligibility!(repairInput({ targets: [sword({ hp: { value: 4, max: 20, brokenThreshold: 10 } })] })).problems).toEqual([]);
  });

  it("flags Quick Repair for the GM", () => {
    expect(repair.eligibility!(repairInput({ actor: crafter(2, { feats: ["quick-repair"] }) })).gmDecisions).toHaveLength(1);
    expect(repair.eligibility!(repairInput()).gmDecisions).toEqual([]);
  });

  it("suggests the item's level-based DC, adjusted for rarity", () => {
    expect(repair.suggest!(repairInput())).toMatchObject({ statistics: ["crafting"], dc: 18, secret: false });
    expect(repair.suggest!(repairInput({ targets: [sword({ rarity: "uncommon" })] })).dc).toBe(20);
    expect(repair.suggest!(repairInput({ targets: [sword({ level: 30 })] })).dc).toBe(50);
    expect(repair.suggest!(repairInput({ targets: [sword({ level: -5 })] })).dc).toBe(13);
    expect(repair.suggest!(repairInput({ targets: [sword({ rarity: "weird" })] })).dc).toBe(18);
    expect(repair.suggest!(repairInput({ targets: [null] }))).toMatchObject({ dc: null, dcNote: "Set by the GM" });
  });

  it("rolls 2d6 only on a critical failure", () => {
    expect(repair.dice!(repairInput({ degree: 0 }))).toEqual([{ key: "damage", formula: "2d6", label: "Repair: critical failure damage to the item", purpose: "other" }]);
    for (const degree of [1, 2, 3, null] as const) expect(repair.dice!(repairInput({ degree }))).toEqual([]);
  });

  it.each([
    [0, 2, 5],
    [1, 2, 10],
    [2, 2, 15],
    [3, 2, 20],
    [4, 2, 25],
    [0, 3, 10],
    [1, 3, 20],
    [2, 3, 30],
    [3, 3, 40],
    [4, 3, 50],
  ] as const)("restores 5 + 5 × rank on a success, 10 + 10 × rank on a critical success (rank %i, degree %i → %i)", (rank, degree, amount) => {
    const plan = repair.plan(repairInput({ degree, actor: crafter(rank), targets: [sword({ hp: { value: 1, max: 100, brokenThreshold: 50 } })] }));
    expectInvariants(plan);
    expect(plan.steps).toEqual([
      { id: "repair", kind: "set-item-hp", targetUuid: ITEM, label: `Restore ${amount} Hit Points to Longsword (up to its maximum)`, params: { amount } },
    ]);
    expect(plan.outcome.summary).toBe(`${DEGREE_LABELS[degree]}: ${amount} Hit Points restored to Longsword.`);
  });

  it("reports only the Hit Points actually missing in the summary", () => {
    const plan = repair.plan(repairInput({ degree: 2, actor: crafter(2), targets: [sword({ hp: { value: 18, max: 20, brokenThreshold: 10 } })] }));
    expect(plan.outcome.summary).toBe("Success: 2 Hit Points restored to Longsword.");
    expect(plan.steps[0]!.params.amount).toBe(15);
  });

  it("deals 2d6 minus Hardness to the item on a critical failure", () => {
    const plan = repair.plan(repairInput({ degree: 0, dice: { damage: 9 } }));
    expectInvariants(plan);
    expect(plan.steps).toEqual([
      { id: "damage", kind: "set-item-hp", targetUuid: ITEM, label: "Deal 4 damage to Longsword (9 minus Hardness 5)", params: { amount: -4 } },
    ]);
    expect(plan.outcome.summary).toBe("Critical failure: 4 damage to Longsword.");
    expect(plan.warnings).toEqual([]);
  });

  it("deals no damage when Hardness absorbs it all", () => {
    const plan = repair.plan(repairInput({ degree: 0, dice: { damage: 5 } }));
    expect(plan.steps).toEqual([]);
    expect(plan.outcome.summary).toBe("Critical failure: 0 damage to Longsword.");
  });

  it("warns when the damage would destroy the item", () => {
    const plan = repair.plan(repairInput({ degree: 0, dice: { damage: 12 }, targets: [sword({ hp: { value: 7, max: 20, brokenThreshold: 10 } })] }));
    expect(plan.steps[0]!.params.amount).toBe(-7);
    expect(plan.warnings).toEqual(["This would destroy the item. Check before applying."]);
  });

  it("changes nothing on a failure", () => {
    const plan = repair.plan(repairInput({ degree: 1 }));
    expect(plan.steps).toEqual([]);
    expect(plan.outcome.summary).toBe("Failure: no repair.");
  });

  it("hands an unreadable item to the GM", () => {
    for (const targets of [[null], [sword({ hp: null })], [patient()]]) {
      const plan = repair.plan(repairInput({ degree: 3, targets }));
      expect(plan.steps).toEqual([]);
      expect(plan.gmDecisions).toHaveLength(1);
    }
  });
});

/* ---------------------------------------- Identify Magic ---------------------------------------- */

describe("Identify Magic", () => {
  const wand = (overrides: Partial<ItemReading> = {}) => item({ uuid: ITEM, name: "Strange Wand", slug: null, type: "consumable", identified: false, ...overrides });
  const identifyInput = (overrides: Partial<PlanInput> = {}) =>
    input("pf2e.identify-magic", { assignment: assignment({ activityId: "pf2e.identify-magic", targetUuids: [ITEM] }), targets: [wand()], secret: true, ...overrides });

  it("parses an optional item", () => {
    expect(identifyMagic.parseInputs!({ item: ITEM }, { actor: null })).toEqual({ inputs: {}, targetUuids: [ITEM], durationSeconds: null, problems: [] });
    expect(identifyMagic.parseInputs!({}, { actor: null })).toEqual({ inputs: {}, targetUuids: [], durationSeconds: null, problems: [] });
  });

  it("suggests a secret check with a DC the GM sets", () => {
    expect(identifyMagic.suggest!(identifyInput())).toEqual({
      statistics: ["arcana", "nature", "occultism", "religion"],
      dc: null,
      dcNote: "Set by the GM from the item or effect",
      secret: true,
    });
  });

  it.each([2, 3] as const)("marks the item identified on degree %i, keeping the result GM-only", (degree) => {
    const plan = identifyMagic.plan(identifyInput({ degree }));
    expectInvariants(plan);
    expect(plan.steps).toEqual([{ id: "identify", kind: "set-identified", targetUuid: ITEM, label: "Mark Strange Wand as identified", params: {} }]);
    expect(plan.outcome).toEqual({ resolution: "rolled", degree: null, secret: true, summary: "Resolved by the GM." });
    expect(plan.secretNote).toBe(`${DEGREE_LABELS[degree]}: the character identifies it.`);
    expect(plan.cooldowns).toEqual([]);
  });

  it("is secret even when the check was not marked secret", () => {
    const plan = identifyMagic.plan(identifyInput({ degree: 1, secret: false }));
    expectInvariants(plan);
    expect(plan.outcome).toMatchObject({ degree: null, secret: true, summary: "Resolved by the GM." });
    expect(plan.secretNote).toMatch(/^Failure/);
  });

  it("does not identify an item twice", () => {
    expect(identifyMagic.plan(identifyInput({ degree: 3, targets: [wand({ identified: true })] })).steps).toEqual([]);
  });

  it("identifies nothing when no item was chosen", () => {
    const plan = identifyMagic.plan(identifyInput({ degree: 2, assignment: assignment({ activityId: "pf2e.identify-magic" }), targets: [] }));
    expect(plan.steps).toEqual([]);
    expect(plan.cooldowns).toEqual([]);
  });

  it("records a 1-day wait on a failure", () => {
    const plan = identifyMagic.plan(identifyInput({ degree: 1, worldTime: 5000 }));
    expectInvariants(plan);
    expect(plan.steps).toEqual([]);
    expect(plan.cooldowns).toEqual([{ activityId: "pf2e.identify-magic", targetUuid: ITEM, start: 5000, expires: 5000 + 86_400 }]);
    expect(plan.secretNote).toBe("Failure: not identified; no new attempt for 1 day.");
    expect(plan.gmDecisions).toEqual([]);
  });

  it("leaves the false information of a critical failure to the GM", () => {
    const plan = identifyMagic.plan(identifyInput({ degree: 0, worldTime: 5000 }));
    expectInvariants(plan);
    expect(plan.steps).toEqual([]);
    expect(plan.gmDecisions).toHaveLength(1);
    expect(plan.secretNote).toMatch(/^Critical failure/);
    expect(plan.secretNote).toMatch(/1 day/);
    // The character believes they succeeded: no public wait may give the failure away.
    expect(plan.cooldowns).toEqual([]);
  });

  it("records no wait without an item", () => {
    const plan = identifyMagic.plan(identifyInput({ degree: 1, assignment: assignment({ activityId: "pf2e.identify-magic" }), targets: [] }));
    expect(plan.cooldowns).toEqual([]);
  });

  it("keeps the public outcome identical whatever the degree", () => {
    const outcomes = ([0, 1, 2, 3, null] as const).map((degree) => identifyMagic.plan(identifyInput({ degree })).outcome);
    for (const outcome of outcomes) expect(outcome).toEqual(outcomes[0]);
    expect(identifyMagic.plan(identifyInput({ degree: null })).secretNote).toBe("Decided by the GM.");
  });

  // A critical failure must look like a success to players: no public wait (fixed).
  it("does not leave a public trace that tells a failure from a success", () => {
    const success = identifyMagic.plan(identifyInput({ degree: 2, targets: [wand({ identified: true })] }));
    const criticalFailure = identifyMagic.plan(identifyInput({ degree: 0 }));
    expect(criticalFailure.cooldowns).toEqual(success.cooldowns);
  });
});

/* ---------------------------------------- Travel checks ---------------------------------------- */

describe("travel checks", () => {
  it("covers the checks made while travelling", () => {
    expect([...travelChecks.activityIds].sort()).toEqual(["pf2e.avoid-notice", "pf2e.cover-tracks", "pf2e.investigate", "pf2e.search", "pf2e.sense-direction", "pf2e.track"]);
  });

  it.each([
    ["pf2e.search", "perception", true],
    ["pf2e.investigate", "arcana", true],
    ["pf2e.sense-direction", "survival", true],
    ["pf2e.cover-tracks", "survival", false],
    ["pf2e.track", "survival", false],
    ["pf2e.avoid-notice", "stealth", true],
  ])("suggests %s with %s, secret %s, and never a DC", (id, statistic, secret) => {
    const suggestion = travelChecks.suggest!(input(id));
    expect(suggestion.statistics[0]).toBe(statistic);
    expect(suggestion.secret).toBe(secret);
    expect(suggestion.dc).toBeNull();
  });

  it("falls back to the definition's secrecy for other activities", () => {
    const other = { ...def("pf2e.search"), id: "pf2e.other-check" };
    expect(travelChecks.suggest!(input("pf2e.search", { definition: { ...other, secrecy: "public" } }))).toMatchObject({ statistics: [], secret: false });
    expect(travelChecks.suggest!(input("pf2e.search", { definition: { ...other, secrecy: "gm-decides" } }))).toMatchObject({ secret: true });
  });

  it("keeps a secret check's degree GM-only and the assignment open", () => {
    const plan = travelChecks.plan(input("pf2e.search", { degree: 3, secret: true }));
    expectInvariants(plan);
    expect(plan.outcome).toEqual({ resolution: "rolled", degree: null, secret: true, summary: "Check made by the GM." });
    expect(plan.secretNote).toBe("Critical success.");
    expect(plan.keepOpen).toBe(true);
    expect(plan.steps).toEqual([]);
    expect(plan.gmDecisions).toHaveLength(1);
  });

  it("records a public check openly", () => {
    const plan = travelChecks.plan(input("pf2e.track", { degree: 1 }));
    expectInvariants(plan);
    expect(plan.outcome).toEqual({ resolution: "rolled", degree: 1, secret: false, summary: "Failure." });
    expect(plan.secretNote).toBeUndefined();
    expect(plan.gmDecisions).toEqual([]);
    expect(plan.keepOpen).toBe(true);
  });

  it("records a check without a degree", () => {
    const plan = travelChecks.plan(input("pf2e.sense-direction", { method: "manual", degree: null }));
    expect(plan.outcome.summary).toBe("Check recorded.");
  });

  it("never reveals anything or changes a document", () => {
    for (const id of travelChecks.activityIds) {
      for (const degree of [0, 1, 2, 3] as const) {
        expect(travelChecks.plan(input(id, { degree, secret: true })).steps).toEqual([]);
      }
    }
  });
});

describe("deferring to other modules", () => {
  const none = { treatWoundsImmunity: null, raiseShields: null, avoidNoticeResults: null, identify: null };
  const automations = { ...none, treatWoundsImmunity: "PF2e Automations" };

  it("leaves the Treat Wounds immunity to PF2e Automations when it saw the targeted check, and keeps healing", () => {
    const plan = treatWounds.plan(treatInput({ degree: 2, dice: { healing: 9 }, companions: automations, handledElsewhere: ["treat-wounds-immunity"] }));
    expect(plan.steps.map((s) => s.id)).toEqual(["heal", "wounded"]);
    expect(plan.cooldowns).toEqual([]);
    expect(plan.gmDecisions.join(" ")).toContain("PF2e Automations applies the Treat Wounds immunity");
  });

  it("applies the immunity itself when PF2e Automations could not see the check (no target, secret or entered result)", () => {
    const plan = treatWounds.plan(treatInput({ degree: 2, dice: { healing: 9 }, companions: automations, handledElsewhere: [] }));
    expect(plan.steps.map((s) => s.id)).toContain("immunity");
    expect(plan.cooldowns).toHaveLength(1);
  });

  it("refuses a patient who is still immune, whichever module gave the immunity", () => {
    const immune = patient({ effects: [TREAT_WOUNDS_IMMUNITY] });
    expect(treatWounds.eligibility!(treatInput({ targets: [immune] })).problems).toContain("The patient is still immune to Treat Wounds.");
    // Not when the immunity is the one PF2e Automations gave for this very check.
    expect(treatWounds.eligibility!(treatInput({ targets: [immune], handledElsewhere: ["treat-wounds-immunity"] })).problems).not.toContain("The patient is still immune to Treat Wounds.");
  });

  it("points Continual Recovery and Ward Medic to PF2e Automations when it is active", () => {
    const feats = healer(1, { feats: ["continual-recovery", "ward-medic"] });
    const notes = treatWounds.eligibility!(treatInput({ actor: feats, companions: automations })).gmDecisions.join(" ");
    expect(notes).toContain("PF2e Automations shortens the immunity");
    expect(notes).toContain("PF2e Automations gives every targeted patient the immunity");
  });

  it("leaves identifying the item to PF2e Toolbelt, still secret and with no public trace", () => {
    for (const degree of [0, 1, 2, 3] as const) {
      const plan = identifyMagic.plan(
        input("pf2e.identify-magic", { degree, secret: true, assignment: assignment({ activityId: "pf2e.identify-magic", targetUuids: [ITEM] }), companions: { ...none, identify: "PF2e Toolbelt" } }),
      );
      expect(plan.steps).toEqual([]);
      expect(plan.cooldowns).toEqual([]);
      expect(plan.outcome).toMatchObject({ degree: null, secret: true, summary: "Resolved by the GM." });
      expect(plan.secretNote).toContain("PF2e Toolbelt's Identify tool");
    }
  });
});
