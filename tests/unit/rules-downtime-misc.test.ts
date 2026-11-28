import { describe, expect, it } from "vitest";
import {
  ADVERSE_SUBSIST_EFFECT_UUID,
  CREATE_FORGERY_DEFAULT_DC,
  TREAT_DISEASE_EFFECT_UUID,
  createForgeryOutcome,
  learnASpellOutcome,
  longTermRestHealing,
  retrainingChecklist,
  subsistOutcome,
  treatDiseaseOutcome,
} from "../../src/rules/downtime-misc.ts";

const ACTOR = "Actor.abcdefghijklmnop";

describe("subsistOutcome", () => {
  it("has no steps on a success or critical success", () => {
    expect(subsistOutcome(3, ACTOR).steps).toEqual([]);
    expect(subsistOutcome(2, ACTOR).steps).toEqual([]);
    expect(subsistOutcome(2, ACTOR).gmDecisions).toEqual([]);
  });

  it("leaves fatigue to the GM on a failure", () => {
    const r = subsistOutcome(1, ACTOR);
    expect(r.steps).toEqual([]);
    expect(r.gmDecisions.join()).toMatch(/fatigued/);
  });

  it("proposes the penalty effect for confirmation on a critical failure", () => {
    const r = subsistOutcome(0, ACTOR);
    expect(r.steps).toEqual([
      expect.objectContaining({
        kind: "apply-effect",
        targetUuid: ACTOR,
        params: { effectUuid: ADVERSE_SUBSIST_EFFECT_UUID, requiresConfirmation: true },
      }),
    ]);
    expect(ADVERSE_SUBSIST_EFFECT_UUID).toBe("Compendium.pf2e.other-effects.Item.wHWWHkjDXmJl4Ia6");
  });

  it("rejects bad input", () => {
    expect(() => subsistOutcome(4 as never, ACTOR)).toThrow(RangeError);
    expect(() => subsistOutcome(2, "nope")).toThrow();
  });
});

describe("treatDiseaseOutcome", () => {
  it("gives +4, +2, 0 and -2 to the next save", () => {
    expect(treatDiseaseOutcome(3, ACTOR).modifier).toBe(4);
    expect(treatDiseaseOutcome(2, ACTOR).modifier).toBe(2);
    expect(treatDiseaseOutcome(1, ACTOR).modifier).toBe(0);
    expect(treatDiseaseOutcome(0, ACTOR).modifier).toBe(-2);
  });

  it("proposes the effect for confirmation, except on a failure", () => {
    for (const degree of [3, 2, 0] as const) {
      const [step] = treatDiseaseOutcome(degree, ACTOR).steps;
      expect(step).toMatchObject({ kind: "apply-effect", targetUuid: ACTOR, params: { effectUuid: TREAT_DISEASE_EFFECT_UUID, requiresConfirmation: true } });
    }
    expect(treatDiseaseOutcome(1, ACTOR).steps).toEqual([]);
    expect(TREAT_DISEASE_EFFECT_UUID).toBe("Compendium.pf2e.other-effects.Item.TGGdM7XnjQkkijK7");
  });

  it("never touches the affliction stage", () => {
    for (const degree of [0, 1, 2, 3] as const) {
      expect(treatDiseaseOutcome(degree, ACTOR).steps.every((s) => s.kind === "apply-effect")).toBe(true);
    }
  });
});

describe("createForgeryOutcome", () => {
  it("returns GM-only text and no steps for every degree", () => {
    for (const degree of [0, 1, 2, 3] as const) {
      const r = createForgeryOutcome(degree);
      expect(r.secret).toBe(true);
      expect(r.steps).toEqual([]);
      expect(r.gmDecisions.join()).toMatch(String(CREATE_FORGERY_DEFAULT_DC));
    }
  });

  it("treats a critical success as a success and a critical failure as a failure", () => {
    expect(createForgeryOutcome(3).gmSummary).toBe(createForgeryOutcome(2).gmSummary);
    expect(createForgeryOutcome(0).gmSummary).toBe(createForgeryOutcome(1).gmSummary);
    expect(createForgeryOutcome(2).gmSummary).not.toBe(createForgeryOutcome(1).gmSummary);
  });
});

describe("learnASpellOutcome", () => {
  it("charges half rounded up on a critical success and adds the spell by hand", () => {
    const r = learnASpellOutcome({ degree: 3, spellRank: 3, actorUuid: ACTOR });
    expect(r.costCopper).toBe(800);
    expect(r.steps.map((s) => s.kind)).toEqual(["remove-coins", "manual"]);
    expect(r.steps[0]!.params).toEqual({ copper: 800, reason: "learn-a-spell" });
  });

  it("charges the full price on a success", () => {
    const r = learnASpellOutcome({ degree: 2, spellRank: 10, actorUuid: ACTOR });
    expect(r.costCopper).toBe(700000);
    expect(r.steps.map((s) => s.kind)).toEqual(["remove-coins", "manual"]);
  });

  it("charges nothing on a failure and allows a retry after a level", () => {
    const r = learnASpellOutcome({ degree: 1, spellRank: 1, actorUuid: ACTOR });
    expect(r.costCopper).toBe(0);
    expect(r.steps).toEqual([]);
    expect(r.gmDecisions.join()).toMatch(/gaining a level/);
  });

  it("charges half on a critical failure and learns nothing", () => {
    const r = learnASpellOutcome({ degree: 0, spellRank: "cantrip", actorUuid: ACTOR });
    expect(r.costCopper).toBe(100);
    expect(r.steps.map((s) => s.kind)).toEqual(["remove-coins"]);
  });

  it("refuses ranks outside the table", () => {
    expect(() => learnASpellOutcome({ degree: 2, spellRank: 11, actorUuid: ACTOR })).toThrow(RangeError);
  });
});

describe("longTermRestHealing", () => {
  it("is max(Con, 1) × 2 × level", () => {
    expect(longTermRestHealing({ conModifier: 3, level: 5 })).toBe(30);
    expect(longTermRestHealing({ conModifier: 0, level: 5 })).toBe(10);
    expect(longTermRestHealing({ conModifier: -2, level: 4 })).toBe(8);
    expect(() => longTermRestHealing({ conModifier: 1.5, level: 4 })).toThrow(RangeError);
    expect(() => longTermRestHealing({ conModifier: 1, level: -1 })).toThrow(RangeError);
  });
});

describe("retrainingChecklist", () => {
  it("takes a week for feats and skills", () => {
    for (const kind of ["feat", "skill-increase", "initial-skill"] as const) {
      const r = retrainingChecklist(kind, ACTOR);
      expect(r.days).toBe(7);
      expect(r.steps.length).toBeGreaterThan(0);
      expect(r.steps.every((s) => s.kind === "manual")).toBe(true);
    }
  });

  it("leaves a class feature's time to the GM", () => {
    const r = retrainingChecklist("class-feature");
    expect(r.days).toBeNull();
    expect(r.gmDecisions[0]).toMatch(/month/);
    expect(r.steps.every((s) => s.kind === "manual" && s.targetUuid === null)).toBe(true);
  });

  it("uses unique step IDs", () => {
    const ids = retrainingChecklist("feat").steps.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => /^[a-z0-9-]{1,40}$/.test(id))).toBe(true);
  });
});
