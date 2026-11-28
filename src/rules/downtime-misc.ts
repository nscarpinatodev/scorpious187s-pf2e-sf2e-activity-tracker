import type { StepPlan } from "../domain/resolution.ts";
import type { Degree } from "../domain/types.ts";
import { DomainError } from "../domain/types.ts";
import { isDegree, isUuid } from "../domain/validation.ts";
import { formatCopper, learnASpellRow } from "./tables.ts";

/**
 * Small outcome planners for the other downtime activities, checked against the Player Core
 * (Remaster) compendium documents at tag pf2e-8.7.2. They return proposals only: steps the GM
 * approves, and decisions the GM makes. None of them writes a document, and none of them applies a
 * condition, an effect or a character change without the GM confirming it.
 */

/** Plain-language result of a planner. */
export interface MiscOutcome {
  summary: string;
  steps: StepPlan[];
  gmDecisions: string[];
}

function assertDegree(degree: unknown): Degree {
  if (!isDegree(degree)) throw new RangeError("Degree of success must be 0, 1, 2 or 3.");
  return degree;
}

function assertTarget(uuid: string, what: string): void {
  if (!isUuid(uuid)) throw new DomainError("invalid-target", `${what} is malformed.`);
}

/** "Effect: Adverse Subsist Situation" (-2 circumstance to Subsist for 1 week). */
export const ADVERSE_SUBSIST_EFFECT_UUID = "Compendium.pf2e.other-effects.Item.wHWWHkjDXmJl4Ia6";

/**
 * Subsist (`packs/pf2e/actions/skill/subsist.json`, `49y9Ec4bDii8pcD3`).
 *
 * The system's Subsist action only rolls; it applies neither fatigue nor the penalty effect. Here
 * both stay with the GM: fatigue is a decision, and the penalty effect is a step the GM must
 * confirm (`params.requiresConfirmation`). Subsisting after 8 hours or less of exploration takes a
 * -5 penalty; that belongs to the roll, not the outcome.
 */
export function subsistOutcome(degree: Degree, actorUuid: string): MiscOutcome {
  assertTarget(actorUuid, "The character");
  switch (assertDegree(degree)) {
    case 3:
      return {
        summary: "Critical success: the character subsists and can feed one more creature, or lives comfortably alone.",
        steps: [],
        gmDecisions: [],
      };
    case 2:
      return { summary: "Success: the character finds enough to subsist.", steps: [], gmDecisions: [] };
    case 1:
      return {
        summary: "Failure: the character goes without enough food and shelter.",
        steps: [],
        gmDecisions: ["Decide whether to make the character fatigued until they get enough food and shelter."],
      };
    case 0:
      return {
        summary: "Critical failure: the character finds no food and takes a -2 circumstance penalty to Subsist for 1 week.",
        steps: [
          {
            id: "subsist-adverse",
            kind: "apply-effect",
            targetUuid: actorUuid,
            label: "Apply Effect: Adverse Subsist Situation (-2 to Subsist for 1 week) after the GM confirms it.",
            params: { effectUuid: ADVERSE_SUBSIST_EFFECT_UUID, requiresConfirmation: true },
          },
        ],
        gmDecisions: ["The character found no food. Decide what happens if they have none stored and keep failing."],
      };
  }
}

/** "Effect: Treat Disease" (circumstance modifier to the next save against the disease). */
export const TREAT_DISEASE_EFFECT_UUID = "Compendium.pf2e.other-effects.Item.TGGdM7XnjQkkijK7";

/** Circumstance modifier to the patient's next save against the disease, by degree. */
export const TREAT_DISEASE_MODIFIER: Readonly<Record<Degree, number>> = Object.freeze({ 0: -2, 1: 0, 2: 2, 3: 4 });

/**
 * Treat Disease (`packs/pf2e/actions/skill/treat-disease.json`, `TC7OcDa7JlWbqMaN`).
 *
 * The outcome is a modifier to the patient's next saving throw against the disease. It never
 * changes the disease's stage: that happens on the save. The effect item picks its value from
 * the check outcome by itself, so the GM confirms the value it shows.
 */
export function treatDiseaseOutcome(degree: Degree, patientUuid: string): MiscOutcome & { modifier: number } {
  assertTarget(patientUuid, "The patient");
  const d = assertDegree(degree);
  const modifier = TREAT_DISEASE_MODIFIER[d];
  const retry = "No new attempt to treat this disease until after the patient's next save against it.";
  if (modifier === 0) {
    return { modifier, summary: "Failure: no effect on the patient's next save.", steps: [], gmDecisions: [retry] };
  }
  const signed = modifier > 0 ? `+${modifier}` : `${modifier}`;
  const name = d === 3 ? "Critical success" : d === 2 ? "Success" : "Critical failure";
  return {
    modifier,
    summary: `${name}: ${signed} circumstance ${modifier > 0 ? "bonus" : "penalty"} to the patient's next save against the disease.`,
    steps: [
      {
        id: "treat-disease-effect",
        kind: "apply-effect",
        targetUuid: patientUuid,
        label: `Apply Effect: Treat Disease (${signed} to the next save against the disease) after the GM confirms it.`,
        params: { effectUuid: TREAT_DISEASE_EFFECT_UUID, modifier, requiresConfirmation: true },
      },
    ],
    gmDecisions: [`Check that the effect shows ${signed}.`, retry],
  };
}

/** Default DC of the secret Society check for Create Forgery. */
export const CREATE_FORGERY_DEFAULT_DC = 20;

export interface ForgeryOutcome {
  /** Always true: nothing here may be shown to players. */
  secret: true;
  /** GM-only text. */
  gmSummary: string;
  gmDecisions: string[];
  /** Always empty. A public step could reveal the result. */
  steps: [];
}

/**
 * Create Forgery (`packs/pf2e/actions/skill/create-forgery.json`, `ftG89SjTSa9DYDOD`), a secret
 * check.
 *
 * The book lists only success and failure, so a critical success counts as a success and a
 * critical failure as a failure. Everything returned is for the GM only, and there are no steps.
 *
 * Do NOT use the system's native callback (`createForgeryCallback` in
 * `action-macros/society/create-forgery.ts`): it creates a "Forged Document" item on the player's
 * actor holding the DC and roll total, and document permissions send all of it to the owner.
 */
export function createForgeryOutcome(degree: Degree): ForgeryOutcome {
  const d = assertDegree(degree);
  const gmDecisions = [
    `The default DC is ${CREATE_FORGERY_DEFAULT_DC}. Adjust it if needed: copying a specific person's handwriting needs a sample, and having seen a similar document can give up to a +4 circumstance bonus.`,
    "Note the forger's Society DC: anyone who examines the forgery closely rolls against it.",
  ];
  const gmSummary =
    d >= 2
      ? "Success: passive observers cannot spot the forgery. Close examination still uses the forger's Society DC."
      : "Failure: the forgery has obvious flaws. A passive observer spots it unless the check result is higher than the observer's Perception DC or Society DC, whichever is higher.";
  return { secret: true, gmSummary, gmDecisions, steps: [] };
}

/**
 * Learn a Spell (`packs/pf2e/actions/skill/learn-a-spell.json`, `Q5iIYCFdqJFM31GW`). In the
 * Remaster it is an exploration activity of 1 hour per spell rank, not a downtime day.
 *
 * Cost by degree: critical success half the table price (rounded up), success the full price,
 * failure nothing, critical failure half. Adding the spell is always a manual step: the module
 * never edits a spellbook or repertoire.
 */
export function learnASpellOutcome(input: { degree: Degree; spellRank: number | "cantrip"; actorUuid: string }): MiscOutcome & { costCopper: number } {
  assertTarget(input.actorUuid, "The character");
  const d = assertDegree(input.degree);
  const price = learnASpellRow(input.spellRank).costCopper;
  const half = Math.ceil(price / 2);
  const costCopper = d === 2 ? price : d === 1 ? 0 : half;
  const learned = d >= 2;
  const steps: StepPlan[] = [];
  if (costCopper > 0) {
    steps.push({
      id: "learn-a-spell-cost",
      kind: "remove-coins",
      targetUuid: input.actorUuid,
      label: `Remove ${formatCopper(costCopper)} from the character for the materials spent learning the spell.`,
      params: { copper: costCopper, reason: "learn-a-spell" },
    });
  }
  if (learned) {
    steps.push({
      id: "learn-a-spell-add",
      kind: "manual",
      targetUuid: input.actorUuid,
      label: "Add the spell to the character's spellbook or repertoire by hand.",
      params: {},
    });
  }
  const summaries: Record<Degree, string> = {
    3: "Critical success: the character learns the spell and spends half the materials.",
    2: "Success: the character learns the spell and spends all the materials.",
    1: "Failure: the character does not learn the spell and spends no materials.",
    0: "Critical failure: the character does not learn the spell and spends half the materials.",
  };
  return {
    costCopper,
    summary: summaries[d],
    steps,
    gmDecisions: learned ? [] : ["The character can try to learn this spell again after gaining a level."],
  };
}

/**
 * Hit Points regained by a Long-Term Rest (`packs/pf2e/actions/downtime/long-term-rest.json`,
 * `DXIZ4DHGxhZiWNWb`): max(Constitution modifier, 1) × 2 × level. The caller caps it at the
 * character's missing HP.
 *
 * This is NOT the system's `restForTheNight`, which also recharges spells and resources, lowers
 * conditions and deletes temporary items. That helper must not be called for this.
 */
export function longTermRestHealing(input: { conModifier: number; level: number }): number {
  if (!Number.isSafeInteger(input.conModifier)) throw new RangeError("The Constitution modifier must be a whole number.");
  if (!Number.isSafeInteger(input.level) || input.level < 0) throw new RangeError("Level must be a whole number of 0 or more.");
  return Math.max(input.conModifier, 1) * 2 * input.level;
}

export type RetrainingKind = "feat" | "skill-increase" | "initial-skill" | "class-feature";

/**
 * Retraining (`packs/pf2e/actions/downtime/retraining.json`, `24PSsn1SKpUwYA1X`). No check.
 *
 * A feat, a skill increase or an initial trained skill takes 1 week. A class feature takes a time
 * the GM sets (a week for small changes such as one repertoire spell, at least a month for larger
 * ones), so its days are null. The checklist is manual: the module never deletes a feat or
 * changes a class feature.
 */
export function retrainingChecklist(kind: RetrainingKind, actorUuid: string | null = null): { days: number | null; steps: StepPlan[]; gmDecisions: string[] } {
  if (actorUuid !== null) assertTarget(actorUuid, "The character");
  const manual = (id: string, label: string): StepPlan => ({ id, kind: "manual", targetUuid: actorUuid, label, params: {} });
  const what: Record<RetrainingKind, string> = {
    feat: "Swap the feat for another of the same type on the character sheet by hand.",
    "skill-increase": "Swap the skill increase on the character sheet by hand. The new rank cannot be higher than the rank given up.",
    "initial-skill": "Swap the initial trained skill on the character sheet by hand.",
    "class-feature": "Change the class feature choice on the character sheet by hand.",
  };
  if (!(kind in what)) throw new RangeError(`Unknown retraining kind: ${String(kind)}.`);
  const steps = [
    manual("retrain-teacher", "Confirm the character has a teacher, if needed, and has paid any fee."),
    manual("retrain-valid", "Confirm the new choice is one the character could have made at that level, with its prerequisites met then."),
    manual("retrain-change", what[kind]),
    manual("retrain-dependents", "Check every choice that depended on the old one, and retrain those in order if needed."),
  ];
  const gmDecisions = ["The character cannot do any other downtime activity while retraining. Ancestry, heritage, background, class and attribute modifiers cannot be retrained."];
  if (kind === "class-feature") {
    gmDecisions.unshift("Set how long this takes: about a week for a small change such as one repertoire spell, at least a month for a larger one.");
    return { days: null, steps, gmDecisions };
  }
  return { days: 7, steps, gmDecisions };
}
