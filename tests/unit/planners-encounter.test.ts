import { describe, expect, it } from "vitest";
import { STEP_KINDS, type Assignment, type AssignmentStatus } from "../../src/domain/types.ts";
import { INCREDIBLE_SCOUT_EFFECT, planHandoff, planRestore, RAISE_A_SHIELD_EFFECT, SCOUTING_EFFECT, type HandoffMember, type HandoffPlan } from "../../src/rules/encounter.ts";
import type { ActorReading, ItemReading } from "../../src/rules/planners.ts";
import type { StepPlan } from "../../src/domain/resolution.ts";
import { EZREN, KYRA, MERISIEL, VALEROS } from "../fixtures/helpers.ts";

/*
 * Unit tests for the encounter handoff (PF2e Remaster). Pure functions with hand-built readings:
 * mock-level tests only. The handoff must never roll, reveal or infer anything.
 */

function actor(uuid: string, name: string, overrides: Partial<ActorReading> = {}): ActorReading {
  return {
    uuid,
    name,
    type: "character",
    level: 3,
    hp: { value: 30, max: 30, temp: 0 },
    dying: 0,
    wounded: 0,
    focus: null,
    skills: {},
    feats: [],
    items: [],
    conModifier: 1,
    traits: ["humanoid"],
    initiativeStatistic: "perception",
    effects: [],
    ...overrides,
  };
}

function shield(overrides: Partial<ItemReading> = {}): ItemReading {
  return {
    uuid: `${VALEROS}.Item.SHIELD0000000001`,
    name: "Steel Shield",
    slug: "steel-shield",
    type: "shield",
    level: 0,
    rarity: "common",
    hp: { value: 20, max: 20, brokenThreshold: 10 },
    hardness: 5,
    equipped: true,
    held: true,
    identified: true,
    ...overrides,
  };
}

function travel(actorUuid: string, activityId: string, status: AssignmentStatus = "active"): Assignment {
  return {
    id: "ASSIGN0000000001",
    actorUuid,
    activityId,
    mode: "exploration",
    lane: "travel",
    inputs: {},
    targetUuids: [],
    plannedStart: null,
    start: 0,
    due: null,
    status,
    revision: 0,
    originUserId: null,
    sourceRule: { publication: "Pathfinder Player Core", remaster: true, compendiumUuid: null },
    visibility: "public",
    operationId: null,
    note: "",
    createdWorldTime: 0,
    updatedWorldTime: 0,
    durationSeconds: null,
    remainingSeconds: null,
    suspendedBy: null,
    overrideReason: null,
    daysWorked: 0,
    job: {},
    outcome: null,
  };
}

const valeros = actor(VALEROS, "Valeros");
const kyra = actor(KYRA, "Kyra");
const merisiel = actor(MERISIEL, "Merisiel");
const ezren = actor(EZREN, "Ezren");

function member(reading: ActorReading, activityId: string | null, status: AssignmentStatus = "active"): HandoffMember {
  return { actor: reading, travel: activityId ? travel(reading.uuid, activityId, status) : null };
}

function expectValidSteps(steps: readonly StepPlan[]): void {
  const ids = new Set<string>();
  for (const step of steps) {
    expect(STEP_KINDS).toContain(step.kind);
    // The handoff only prepares the party's side: never HP, coins, identification or the clock.
    expect(["set-initiative-statistic", "apply-effect"]).toContain(step.kind);
    expect(step.id).toMatch(/^[a-z0-9-]{1,40}$/);
    expect(ids.has(step.id)).toBe(false);
    ids.add(step.id);
    expect(JSON.parse(JSON.stringify(step.params))).toEqual(step.params);
  }
}

function lineFor(plan: HandoffPlan, name: string): string | undefined {
  return plan.lines.find((l) => l.actorName === name)?.text;
}

describe("planHandoff", () => {
  it("changes nothing for characters with no relevant activity, and rolls nothing", () => {
    const plan = planHandoff([member(valeros, null), member(kyra, "pf2e.hustle")]);
    expect(plan.steps).toEqual([]);
    expect(plan.lines).toEqual([
      { actorName: "Valeros", activityId: null, text: "Perception for initiative" },
      { actorName: "Kyra", activityId: "pf2e.hustle", text: "Perception for initiative" },
    ]);
    expect(plan.gmDecisions).toEqual(["Initiative is rolled by the players and the GM as usual. The module rolls nothing."]);
    expect(plan.summary).toBe("Encounter handoff for 2 characters.");
  });

  it("uses the singular for one character, and handles an empty party", () => {
    expect(planHandoff([member(valeros, null)]).summary).toBe("Encounter handoff for 1 character.");
    const empty = planHandoff([]);
    expect(empty.steps).toEqual([]);
    expect(empty.summary).toBe("Encounter handoff for 0 characters.");
  });

  describe("Avoid Notice", () => {
    it("switches initiative to Stealth, recording the previous skill", () => {
      const plan = planHandoff([member(merisiel, "pf2e.avoid-notice")]);
      expectValidSteps(plan.steps);
      expect(plan.steps).toEqual([
        {
          id: expect.stringMatching(/^init-merisiel00000001-[0-9a-z]{1,6}$/),
          kind: "set-initiative-statistic",
          targetUuid: MERISIEL,
          label: "Merisiel: roll Stealth for initiative",
          params: { to: "stealth", from: "perception" },
        },
      ]);
      expect(lineFor(plan, "Merisiel")).toBe("Stealth for initiative");
    });

    it("records the actual previous skill, or Perception when it is unknown", () => {
      expect(planHandoff([member(actor(MERISIEL, "Merisiel", { initiativeStatistic: "survival" }), "pf2e.avoid-notice")]).steps[0]!.params).toEqual({ to: "stealth", from: "survival" });
      expect(planHandoff([member(actor(MERISIEL, "Merisiel", { initiativeStatistic: null }), "pf2e.avoid-notice")]).steps[0]!.params).toEqual({ to: "stealth", from: "perception" });
      expect(planHandoff([member(actor(MERISIEL, "Merisiel", { initiativeStatistic: undefined }), "pf2e.avoid-notice")]).steps[0]!.params).toEqual({ to: "stealth", from: "perception" });
    });

    it("does nothing when the character already rolls Stealth", () => {
      const plan = planHandoff([member(actor(MERISIEL, "Merisiel", { initiativeStatistic: "stealth" }), "pf2e.avoid-notice")]);
      expect(plan.steps).toEqual([]);
      expect(lineFor(plan, "Merisiel")).toBe("Already rolls Stealth for initiative");
    });

    it("ignores a travel activity that is not running", () => {
      for (const status of ["paused", "cancelled", "resolved", "proposed"] as const) {
        const plan = planHandoff([member(merisiel, "pf2e.avoid-notice", status)]);
        expect(plan.steps).toEqual([]);
        expect(plan.lines[0]!.activityId).toBeNull();
      }
    });
  });

  describe("Scout", () => {
    it("gives every character, the scout included, the system's Scouting effect", () => {
      const plan = planHandoff([member(kyra, "pf2e.scout"), member(valeros, null), member(ezren, "pf2e.avoid-notice")]);
      expectValidSteps(plan.steps);
      const scouting = plan.steps.filter((s) => s.kind === "apply-effect");
      expect(scouting.map((s) => s.targetUuid)).toEqual([KYRA, VALEROS, EZREN]);
      for (const step of scouting) expect(step.params).toEqual({ effectUuid: SCOUTING_EFFECT });
      expect(scouting[0]!.label).toBe("Kyra: Scouting bonus to initiative (+1 circumstance)");
      expect(lineFor(plan, "Ezren")).toBe("Stealth for initiative; +1 initiative from Scout");
    });

    it("applies the bonus only once per character with several scouts", () => {
      const plan = planHandoff([member(kyra, "pf2e.scout"), member(valeros, "pf2e.scout")]);
      expectValidSteps(plan.steps);
      expect(plan.steps).toHaveLength(2);
    });

    it("uses the +2 Incredible Scout effect when a scout has the feat", () => {
      const plan = planHandoff([member(actor(KYRA, "Kyra", { feats: ["incredible-scout"] }), "pf2e.scout"), member(valeros, "pf2e.scout")]);
      expect(plan.steps.map((s) => s.params.effectUuid)).toEqual([INCREDIBLE_SCOUT_EFFECT, INCREDIBLE_SCOUT_EFFECT]);
      expect(plan.steps[1]!.label).toBe("Valeros: Scouting bonus to initiative (+2 circumstance)");
    });

    it("ignores the feat on a character who is not scouting", () => {
      const plan = planHandoff([member(kyra, "pf2e.scout"), member(actor(VALEROS, "Valeros", { feats: ["incredible-scout"] }), null)]);
      expect(plan.steps.every((s) => s.params.effectUuid === SCOUTING_EFFECT)).toBe(true);
    });

    it("skips a character who already has either Scouting effect", () => {
      const plan = planHandoff([
        member(actor(KYRA, "Kyra", { effects: [SCOUTING_EFFECT] }), "pf2e.scout"),
        member(actor(VALEROS, "Valeros", { effects: [INCREDIBLE_SCOUT_EFFECT] }), null),
        member(merisiel, null),
      ]);
      expect(plan.steps.map((s) => s.targetUuid)).toEqual([MERISIEL]);
      expect(lineFor(plan, "Kyra")).toBe("Already has a Scouting bonus");
    });

    it("gives no bonus when the scout's activity is not running", () => {
      expect(planHandoff([member(kyra, "pf2e.scout", "paused"), member(valeros, null)]).steps).toEqual([]);
    });
  });

  describe("Defend", () => {
    it("raises a held, unbroken shield through the system's effect", () => {
      const plan = planHandoff([member(actor(VALEROS, "Valeros", { items: [shield()] }), "pf2e.defend")]);
      expectValidSteps(plan.steps);
      expect(plan.steps).toEqual([
        { id: expect.stringMatching(/^shield-valeros000000001-[0-9a-z]{1,6}$/), kind: "apply-effect", targetUuid: VALEROS, label: "Valeros: Raise a Shield", params: { effectUuid: RAISE_A_SHIELD_EFFECT } },
      ]);
      expect(lineFor(plan, "Valeros")).toBe("Shield raised");
    });

    it("raises a held shield that has no Hit Points to read", () => {
      expect(planHandoff([member(actor(VALEROS, "Valeros", { items: [shield({ hp: null })] }), "pf2e.defend")]).steps).toHaveLength(1);
    });

    it.each([
      ["broken (at its Broken Threshold)", shield({ hp: { value: 10, max: 20, brokenThreshold: 10 } })],
      ["destroyed", shield({ hp: { value: 0, max: 20, brokenThreshold: 10 } })],
      ["worn but not held", shield({ held: false })],
      ["not a shield", shield({ type: "weapon" })],
    ])("raises nothing for a shield that is %s", (_label, item) => {
      const plan = planHandoff([member(actor(VALEROS, "Valeros", { items: [item] }), "pf2e.defend")]);
      expect(plan.steps).toEqual([]);
      expect(lineFor(plan, "Valeros")).toBe("Defend, but no usable shield is held: nothing applied");
    });

    it("raises nothing for a shield held by someone who is not defending", () => {
      expect(planHandoff([member(actor(VALEROS, "Valeros", { items: [shield()] }), null)]).steps).toEqual([]);
    });
  });

  describe("Search", () => {
    it("notes a possible free Seek for the GM and reveals nothing", () => {
      const plan = planHandoff([member(ezren, "pf2e.search"), member(kyra, "pf2e.search")]);
      expect(plan.steps).toEqual([]);
      expect(lineFor(plan, "Ezren")).toBe("Searching: the GM may call for a free secret Seek");
      expect(plan.gmDecisions).toHaveLength(2);
      expect(plan.gmDecisions[0]).toMatch(/^Search:/);
      expect(plan.gmDecisions.at(-1)).toMatch(/rolls nothing/);
    });
  });

  it("combines every activity in one party with unique, valid step IDs", () => {
    const plan = planHandoff([
      member(actor(MERISIEL, "Merisiel"), "pf2e.avoid-notice"),
      member(kyra, "pf2e.scout"),
      member(actor(VALEROS, "Valeros", { items: [shield()] }), "pf2e.defend"),
      member(ezren, "pf2e.search"),
    ]);
    expectValidSteps(plan.steps);
    expect(plan.steps.map((s) => s.id.replace(/-[0-9a-z]{1,6}$/, ""))).toEqual(["init-merisiel00000001","scout-merisiel00000001","scout-kyra000000000001","scout-valeros000000001","shield-valeros000000001","scout-ezren00000000001"]);
    expect(plan.lines.map((l) => l.activityId)).toEqual(["pf2e.avoid-notice", "pf2e.scout", "pf2e.defend", "pf2e.search"]);
  });

  it("derives step IDs from the last UUID segment, for token actors too", () => {
    const token = actor("Scene.SCENE00000000001.Token.TOKEN00000000001.Actor.SYNTH00000000001", "Goblin Ally");
    const plan = planHandoff([member(token, "pf2e.avoid-notice")]);
    expectValidSteps(plan.steps);
    expect(plan.steps[0]!.id).toMatch(/^init-synth00000000001-[0-9a-z]{1,6}$/);
  });

  // Fixed: IDs that differ only in case get different step IDs (a hash of the full UUID).
  it("keeps step IDs unique for actor IDs that differ only in case for actor IDs that differ only in case", () => {
    const plan = planHandoff([member(actor("Actor.AbCdEfGhIjKlMnOp", "A"), "pf2e.avoid-notice"), member(actor("Actor.abcdefghijklmnop", "B"), "pf2e.avoid-notice")]);
    expect(new Set(plan.steps.map((s) => s.id)).size).toBe(plan.steps.length);
  });
});

describe("planRestore", () => {
  it("puts back the previous initiative skill", () => {
    const steps = planRestore([{ actor: actor(MERISIEL, "Merisiel", { initiativeStatistic: "stealth" }), from: "perception", to: "stealth" }]);
    expectValidSteps(steps);
    expect(steps).toEqual([
      { id: expect.stringMatching(/^restore-merisiel00000001-[0-9a-z]{1,6}$/), kind: "set-initiative-statistic", targetUuid: MERISIEL, label: "Merisiel: back to perception for initiative", params: { to: "perception" } },
    ]);
  });

  it("leaves alone a character whose initiative skill was changed since the handoff", () => {
    expect(planRestore([{ actor: actor(MERISIEL, "Merisiel", { initiativeStatistic: "survival" }), from: "perception", to: "stealth" }])).toEqual([]);
    expect(planRestore([{ actor: actor(MERISIEL, "Merisiel", { initiativeStatistic: undefined }), from: "perception", to: "stealth" }])).toEqual([]);
  });

  it("restores only the characters still on the handoff's skill", () => {
    const steps = planRestore([
      { actor: actor(MERISIEL, "Merisiel", { initiativeStatistic: "stealth" }), from: "perception", to: "stealth" },
      { actor: actor(EZREN, "Ezren", { initiativeStatistic: "perception" }), from: "survival", to: "stealth" },
      { actor: actor(KYRA, "Kyra", { initiativeStatistic: "stealth" }), from: "survival", to: "stealth" },
    ]);
    expectValidSteps(steps);
    expect(steps.map((s) => [s.targetUuid, s.params.to])).toEqual([
      [MERISIEL, "perception"],
      [KYRA, "survival"],
    ]);
  });

  it("round-trips a handoff", () => {
    const before = actor(MERISIEL, "Merisiel", { initiativeStatistic: "society" });
    const step = planHandoff([member(before, "pf2e.avoid-notice")]).steps[0]!;
    const after = { ...before, initiativeStatistic: String(step.params.to) };
    expect(planRestore([{ actor: after, from: String(step.params.from), to: String(step.params.to) }])[0]!.params).toEqual({ to: "society" });
  });

  it("returns nothing for nothing changed", () => {
    expect(planRestore([])).toEqual([]);
  });
});

describe("planHandoff with PF2e Avoid Notice active", () => {
  const companions = { treatWoundsImmunity: null, raiseShields: "PF2e Avoid Notice", avoidNoticeResults: "PF2e Avoid Notice", identify: null };

  it("leaves Raise a Shield to PF2e Avoid Notice when its shield setting is on", () => {
    const plan = planHandoff([member(actor(VALEROS, "Valeros", { items: [shield()] }), "pf2e.defend")], companions);
    expect(plan.steps).toEqual([]);
    expect(lineFor(plan, "Valeros")).toBe("PF2e Avoid Notice raises the shield at combat start");
  });

  it("still switches initiative to Stealth, which PF2e Avoid Notice does not do for characters, and says who compares the results", () => {
    const plan = planHandoff([member(valeros, "pf2e.avoid-notice")], companions);
    expect(plan.steps.map((s) => s.kind)).toEqual(["set-initiative-statistic"]);
    expect(plan.gmDecisions.join(" ")).toContain("PF2e Avoid Notice compares the Stealth initiative results");
  });

  it("raises the shield itself when only the results comparison is in use", () => {
    const plan = planHandoff([member(actor(VALEROS, "Valeros", { items: [shield()] }), "pf2e.defend")], { ...companions, raiseShields: null });
    expect(plan.steps.map((s) => s.params)).toEqual([{ effectUuid: RAISE_A_SHIELD_EFFECT }]);
  });
});
