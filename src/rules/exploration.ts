import type { CooldownInput, StepPlan } from "../domain/resolution.ts";
import type { Degree } from "../domain/types.ts";
import { isUuid } from "../domain/validation.ts";
import { DEGREE_LABELS, type ActivityPlanner, type ActorReading, type ItemReading, type ParsedInputs, type PlanInput, type PlannedOutcome } from "./planners.ts";
import { levelBasedDC, SIMPLE_DC, isRarity } from "./tables.ts";

/**
 * Exploration rules: Treat Wounds, Refocus, Repair, Identify Magic and the checks made during
 * travel. PF2e (Remaster) only: SF2e versions stay track-only until they are audited and tested
 * on their own (AGENTS.md).
 *
 * Rules sources (paraphrased; Player Core via the pf2e 8.7.2 compendium, docs/RULES-TRACEABILITY.md):
 *  - Treat Wounds: trained Medicine, healer's toolkit worn or held, 10 minutes, one injured living
 *    creature. DC 15 (trained), 20 (expert, +10 HP), 30 (master, +30 HP), 40 (legendary, +50 HP).
 *    Critical success 4d8 + bonus and wounded removed; success 2d8 + bonus and wounded removed;
 *    failure nothing; critical failure 1d8 damage. The patient is immune to Treat Wounds for 1 hour,
 *    counted from the start of treatment, whatever the result. Treating for a full hour doubles the
 *    Hit Points regained.
 *  - Refocus: 10 minutes, focus pool required, restores 1 Focus Point.
 *  - Repair: repair toolkit worn or held, 10 minutes, damaged (not destroyed) item, Crafting check.
 *    Critical success 10 + 10 per proficiency rank HP; success 5 + 5 per rank; critical failure
 *    2d6 damage to the item minus its Hardness.
 *  - Identify Magic: secret check, 10 minutes. Failure: cannot try again for 1 day. Critical failure:
 *    false information, which is the GM's narrative call.
 *
 * What the system already does and the module therefore does NOT repeat: nothing. The system's own
 * Treat Wounds action only posts chat cards (audit: medicine/treat-wounds.ts), so applying healing
 * here does not double anything — and the module never calls that action as well.
 */

export const TREAT_WOUNDS_IMMUNITY = "Compendium.pf2e.feat-effects.Item.Lb4q2bBAgxamtix5";
const HEALERS_TOOLKITS = ["healers-toolkit", "healers-toolkit-expanded"];
const REPAIR_TOOLKITS = ["repair-toolkit", "repair-toolkit-superb"];
const HOUR = 3600;
const DAY = 86_400;

export const TREAT_WOUNDS_TIERS = {
  trained: { rank: 1, dc: SIMPLE_DC[1], bonus: 0 },
  expert: { rank: 2, dc: SIMPLE_DC[2], bonus: 10 },
  master: { rank: 3, dc: SIMPLE_DC[3], bonus: 30 },
  legendary: { rank: 4, dc: SIMPLE_DC[4], bonus: 50 },
} as const;
export type TreatWoundsTier = keyof typeof TREAT_WOUNDS_TIERS;

const RANK_NAMES = ["untrained", "trained", "expert", "master", "legendary"];

function holdsOrWears(actor: ActorReading | null, slugs: readonly string[]): boolean {
  return Boolean(actor?.items.some((item) => item.slug !== null && slugs.includes(item.slug) && (item.equipped || item.held)));
}

function rankOf(actor: ActorReading | null, skill: string): number {
  return actor?.skills[skill]?.rank ?? 0;
}

function isActorReading(target: ActorReading | ItemReading | null | undefined): target is ActorReading {
  return Boolean(target && "skills" in target);
}

function isItemReading(target: ActorReading | ItemReading | null | undefined): target is ItemReading {
  return Boolean(target && !("skills" in target) && "hardness" in target);
}

/** GM decisions for feats the module does not automate but the GM should know are in play. */
function featNotes(actor: ActorReading | null, feats: Record<string, string>): string[] {
  return Object.entries(feats)
    .filter(([slug]) => actor?.feats.includes(slug))
    .map(([, note]) => note);
}

function outcome(input: PlanInput, summary: string, steps: StepPlan[], extra: Partial<PlannedOutcome> = {}): PlannedOutcome {
  return {
    outcome: {
      resolution: input.method,
      degree: input.secret || input.method === "no-check" ? null : input.degree,
      secret: input.secret,
      summary: input.secret ? "Resolved by the GM." : summary,
    },
    steps,
    cooldowns: [],
    warnings: [],
    gmDecisions: [],
    keepOpen: false,
    ...extra,
  };
}

function readTier(raw: unknown): TreatWoundsTier {
  // Own keys only: "toString" or "__proto__" must not pass as a tier.
  return typeof raw === "string" && Object.hasOwn(TREAT_WOUNDS_TIERS, raw) ? (raw as TreatWoundsTier) : "trained";
}

/**
 * The skill a healer treats wounds with: Medicine, or Nature for a healer with Natural Medicine
 * (Player Core), whichever is ranked higher.
 */
function healingSkill(actor: ActorReading | null): { skill: "medicine" | "nature"; rank: number } {
  const medicine = rankOf(actor, "medicine");
  const nature = actor?.feats.includes("natural-medicine") ? rankOf(actor, "nature") : 0;
  return nature > medicine ? { skill: "nature", rank: nature } : { skill: "medicine", rank: medicine };
}

/* ---------------------------------------- Treat Wounds ---------------------------------------- */

export const treatWounds: ActivityPlanner = {
  activityIds: ["pf2e.treat-wounds"],
  fields: [
    { name: "patient", kind: "member", labelKey: "PF2EAM.Field.patient", required: true },
    {
      name: "tier",
      kind: "select",
      labelKey: "PF2EAM.Field.tier",
      default: "trained",
      options: (Object.keys(TREAT_WOUNDS_TIERS) as TreatWoundsTier[]).map((value) => ({ value, labelKey: `PF2EAM.Field.tier-${value}` })),
    },
    { name: "fullHour", kind: "checkbox", labelKey: "PF2EAM.Field.fullHour", default: false },
  ],
  parseInputs(raw): ParsedInputs {
    const problems: string[] = [];
    const patient = raw.patient;
    if (!isUuid(patient)) problems.push("Choose a patient.");
    const tier = readTier(raw.tier);
    const fullHour = raw.fullHour === true;
    return { inputs: { tier, fullHour }, targetUuids: isUuid(patient) ? [patient] : [], durationSeconds: fullHour ? HOUR : 600, problems };
  },
  eligibility({ actor, targets, assignment, companions, handledElsewhere }) {
    const problems: string[] = [];
    const warnings: string[] = [];
    const tier = TREAT_WOUNDS_TIERS[readTier(assignment.inputs.tier)];
    const { skill, rank } = healingSkill(actor);
    const skillName = skill === "nature" ? "Nature" : "Medicine";
    if (rank < 1) problems.push(actor?.feats.includes("natural-medicine") ? "The healer must be trained in Medicine or Nature." : "The healer must be trained in Medicine.");
    else if (rank < tier.rank) problems.push(`This DC needs ${RANK_NAMES[tier.rank]} ${skillName}; the healer is ${RANK_NAMES[rank]}.`);
    if (!holdsOrWears(actor, HEALERS_TOOLKITS)) problems.push("The healer must wear or hold a healer's toolkit.");
    const patient = targets[0];
    if (assignment.targetUuids.length > 0 && !isActorReading(patient)) problems.push("The patient no longer exists.");
    if (isActorReading(patient)) {
      if (!patient.hp) problems.push("The patient has no Hit Points.");
      else if (patient.hp.value >= patient.hp.max && patient.wounded === 0) problems.push("The patient is not injured.");
      if (patient.traits.some((t) => t === "construct" || t === "undead")) problems.push("Treat Wounds works on living creatures.");
      if (patient.dying > 0) warnings.push("The patient is dying. Healing a dying creature follows the system's own rules; the module will not apply it.");
      // An immunity another module gave during this very check is this treatment's own, not a bar to it.
      if (patient.effects?.includes(TREAT_WOUNDS_IMMUNITY) && !handledElsewhere?.includes("treat-wounds-immunity")) {
        problems.push("The patient is still immune to Treat Wounds.");
      }
    }
    const automations = companions?.treatWoundsImmunity ?? null;
    const gmDecisions = featNotes(actor, {
      "continual-recovery": automations
        ? `The healer has Continual Recovery: ${automations} shortens the immunity when it applies it.`
        : "The healer has Continual Recovery (shorter immunity). Not automated: adjust the immunity by hand.",
      "ward-medic": automations
        ? `The healer has Ward Medic: ${automations} gives every targeted patient the immunity. Healing is still one Treat Wounds per patient here.`
        : "The healer has Ward Medic (several patients). Not automated: assign one Treat Wounds per patient.",
      "risky-surgery": "The healer has Risky Surgery. Not automated: decide whether it was used.",
      "natural-medicine": "The healer has Natural Medicine and may use Nature instead of Medicine. In the wilderness the GM may grant a circumstance bonus; not applied automatically.",
      "mortal-healing": "The healer has Mortal Healing. The system applies it only through its own Treat Wounds card; adjudicate the degree.",
      "assurance": "The healer has an Assurance feat. If it covers Medicine and is used, enter the result by hand.",
    });
    return { problems, warnings, gmDecisions };
  },
  suggest({ assignment, actor }) {
    const tier = TREAT_WOUNDS_TIERS[readTier(assignment.inputs.tier)];
    const first = healingSkill(actor).skill;
    return { statistics: [first, ...["medicine", "nature", "crafting"].filter((s) => s !== first)], dc: tier.dc, dcNote: `Treat Wounds, ${readTier(assignment.inputs.tier)} tier`, secret: false };
  },
  dice(input) {
    if (input.degree === null) return [];
    const tier = TREAT_WOUNDS_TIERS[readTier(input.assignment.inputs.tier)];
    const bonus = tier.bonus ? `+${tier.bonus}` : "";
    if (input.degree === 3) return [{ key: "healing", formula: `4d8${bonus}`, label: "Treat Wounds: critical success", purpose: "healing" }];
    if (input.degree === 2) return [{ key: "healing", formula: `2d8${bonus}`, label: "Treat Wounds: success", purpose: "healing" }];
    if (input.degree === 0) return [{ key: "damage", formula: "1d8", label: "Treat Wounds: critical failure damage", purpose: "damage" }];
    return [];
  },
  plan(input) {
    const patientUuid = input.assignment.targetUuids[0] ?? null;
    const patient = input.targets[0];
    const start = input.assignment.start ?? input.worldTime;
    const steps: StepPlan[] = [];
    const warnings: string[] = [];
    let summary: string;
    if (!patientUuid) {
      return outcome(input, "No patient was chosen.", [], { gmDecisions: ["Choose a patient before resolving Treat Wounds."] });
    }
    const degree = input.degree;
    if (degree === 2 || degree === 3) {
      const rolled = input.dice.healing ?? 0;
      const healed = input.assignment.inputs.fullHour === true ? rolled * 2 : rolled;
      const dying = isActorReading(patient) && (patient.dying > 0 || (patient.hp?.value ?? 1) <= 0);
      if (dying) {
        steps.push({ id: "heal", kind: "manual", targetUuid: patientUuid, label: `Heal ${healed} HP with the system's own tools (the patient is dying)`, params: { amount: healed } });
        warnings.push("The patient is dying: apply the healing from the chat card so the system's dying rules apply.");
      } else {
        steps.push({ id: "heal", kind: "set-actor-hp", targetUuid: patientUuid, label: `Restore ${healed} Hit Points`, params: { amount: healed } });
      }
      steps.push({ id: "wounded", kind: "remove-condition", targetUuid: patientUuid, label: "Remove the wounded condition", params: { slug: "wounded" } });
      summary = `${DEGREE_LABELS[degree]}: ${healed} Hit Points${input.assignment.inputs.fullHour === true ? " (doubled for a full hour)" : ""}.`;
    } else if (degree === 0) {
      const damage = input.dice.damage ?? 0;
      steps.push({ id: "damage", kind: "manual", targetUuid: patientUuid, label: `Apply ${damage} damage from the chat card with the system's own buttons`, params: { amount: damage } });
      summary = `Critical failure: ${damage} damage.`;
    } else if (degree === 1) {
      summary = "Failure: no healing.";
    } else {
      summary = "Decided by the GM.";
    }
    // PF2e Automations already gave the immunity when it saw the targeted check (with Continual
    // Recovery's shorter duration): leave it to that module, and do not record a 1-hour wait here.
    const automations = input.companions?.treatWoundsImmunity ?? null;
    if (automations && input.handledElsewhere?.includes("treat-wounds-immunity")) {
      return outcome(input, summary, steps, {
        warnings,
        gmDecisions: [`${automations} applies the Treat Wounds immunity from the check's chat card.`],
      });
    }
    // The immunity applies whatever the result, from the start of treatment.
    steps.push({
      id: "immunity",
      kind: "apply-effect",
      targetUuid: patientUuid,
      label: "Treat Wounds immunity for 1 hour from the start of treatment",
      params: { effectUuid: TREAT_WOUNDS_IMMUNITY, start },
    });
    return outcome(input, summary, steps, {
      warnings,
      cooldowns: [{ activityId: input.definition.id, targetUuid: patientUuid, start, expires: start + HOUR }],
    });
  },
};

/* ---------------------------------------- Refocus ---------------------------------------- */

export const refocus: ActivityPlanner = {
  activityIds: ["pf2e.refocus"],
  eligibility({ actor }) {
    const problems: string[] = [];
    if (!actor?.focus) problems.push("The character has no focus pool.");
    else if (actor.focus.value >= actor.focus.max) problems.push("The focus pool is already full.");
    return { problems, warnings: [], gmDecisions: [] };
  },
  plan(input) {
    if (!input.actor?.focus) return outcome(input, "No focus pool: nothing restored.", []);
    if (input.actor.focus.value >= input.actor.focus.max) return outcome(input, "The focus pool was already full.", []);
    return outcome(input, "Restored 1 Focus Point.", [
      { id: "focus", kind: "set-focus", targetUuid: input.actor.uuid, label: "Restore 1 Focus Point (up to the maximum)", params: { amount: 1 } },
    ]);
  },
};

/* ---------------------------------------- Repair ---------------------------------------- */

export const repair: ActivityPlanner = {
  activityIds: ["pf2e.repair"],
  fields: [{ name: "item", kind: "item", labelKey: "PF2EAM.Field.item", required: true, filter: "damaged" }],
  parseInputs(raw): ParsedInputs {
    const item = raw.item;
    return { inputs: {}, targetUuids: isUuid(item) ? [item] : [], durationSeconds: null, problems: isUuid(item) ? [] : ["Choose an item to repair."] };
  },
  eligibility({ actor, targets, assignment }) {
    const problems: string[] = [];
    if (!holdsOrWears(actor, REPAIR_TOOLKITS)) problems.push("The character must wear or hold a repair toolkit.");
    const item = targets[0];
    if (assignment.targetUuids.length > 0) {
      if (!isItemReading(item)) problems.push("The item no longer exists.");
      else if (!item.hp) problems.push("This item has no Hit Points, so it cannot be repaired by the module.");
      else if (item.hp.value <= 0) problems.push("A destroyed item cannot be repaired.");
      else if (item.hp.value >= item.hp.max) problems.push("The item is not damaged.");
    }
    const gmDecisions = featNotes(actor, { "quick-repair": "The character has Quick Repair (faster Repair). Not automated: shorten the task by hand if it applies." });
    return { problems, warnings: [], gmDecisions };
  },
  suggest({ targets }) {
    const item = targets[0];
    const dc = isItemReading(item) ? levelBasedDC(Math.max(-1, Math.min(25, item.level)), isRarity(item.rarity) ? item.rarity : "common") : null;
    return { statistics: ["crafting"], dc, dcNote: isItemReading(item) ? `Item level ${item.level} (GM may adjust)` : "Set by the GM", secret: false };
  },
  dice(input) {
    return input.degree === 0 ? [{ key: "damage", formula: "2d6", label: "Repair: critical failure damage to the item", purpose: "other" }] : [];
  },
  plan(input) {
    const itemUuid = input.assignment.targetUuids[0] ?? null;
    const item = input.targets[0];
    if (!itemUuid || !isItemReading(item) || !item.hp) {
      return outcome(input, "The item could not be read.", [], { gmDecisions: ["The item is missing or has no Hit Points; resolve by hand."] });
    }
    const rank = rankOf(input.actor, "crafting");
    if (input.degree === 3 || input.degree === 2) {
      const amount = input.degree === 3 ? 10 + 10 * rank : 5 + 5 * rank;
      const restored = Math.min(amount, item.hp.max - item.hp.value);
      return outcome(input, `${DEGREE_LABELS[input.degree]}: ${restored} Hit Points restored to ${item.name}.`, [
        { id: "repair", kind: "set-item-hp", targetUuid: itemUuid, label: `Restore ${amount} Hit Points to ${item.name} (up to its maximum)`, params: { amount } },
      ]);
    }
    if (input.degree === 0) {
      const rolled = input.dice.damage ?? 0;
      const damage = Math.max(0, rolled - item.hardness);
      const steps: StepPlan[] = damage > 0 ? [{ id: "damage", kind: "set-item-hp", targetUuid: itemUuid, label: `Deal ${damage} damage to ${item.name} (${rolled} minus Hardness ${item.hardness})`, params: { amount: -damage } }] : [];
      return outcome(input, `Critical failure: ${damage} damage to ${item.name}.`, steps, {
        warnings: damage >= item.hp.value ? ["This would destroy the item. Check before applying."] : [],
      });
    }
    return outcome(input, input.degree === 1 ? "Failure: no repair." : "Decided by the GM.", []);
  },
};

/* ---------------------------------------- Identify Magic and secret checks ---------------------------------------- */

const IDENTIFY_SKILLS = ["arcana", "nature", "occultism", "religion"] as const;

export const identifyMagic: ActivityPlanner = {
  activityIds: ["pf2e.identify-magic"],
  fields: [{ name: "item", kind: "item", labelKey: "PF2EAM.Field.itemOptional", required: false, filter: "unidentified" }],
  parseInputs(raw): ParsedInputs {
    const item = raw.item;
    return { inputs: {}, targetUuids: isUuid(item) ? [item] : [], durationSeconds: null, problems: [] };
  },
  eligibility({ actor }) {
    const trained = IDENTIFY_SKILLS.some((skill) => rankOf(actor, skill) >= 1);
    return { problems: trained ? [] : ["Identify Magic needs training in Arcana, Nature, Occultism or Religion."], warnings: [], gmDecisions: [] };
  },
  suggest({ actor }) {
    const statistics = [...IDENTIFY_SKILLS].sort((a, b) => rankOf(actor, b) - rankOf(actor, a));
    return { statistics, dc: null, dcNote: "Set by the GM from the item or effect", secret: true };
  },
  plan(input) {
    const itemUuid = input.assignment.targetUuids[0] ?? null;
    const item = input.targets[0];
    const degree: Degree | null = input.degree;
    const steps: StepPlan[] = [];
    const gmDecisions: string[] = [];
    const cooldowns: CooldownInput[] = [];
    let secretNote: string;
    const toolbelt = input.companions?.identify ?? null;
    if (toolbelt) {
      // The item side (identifying it, remembering a failed attempt) is left to the other module.
      secretNote = degree === null ? "Decided by the GM." : `${DEGREE_LABELS[degree]}. Record it in ${toolbelt}'s Identify tool.`;
      if (degree === 0) gmDecisions.push("Critical failure: tell the player something false about the magic. The module never invents it.");
      gmDecisions.push(`${toolbelt} manages identification: mark the result in its Identify tool. It keeps failed attempts on the item, where the item's owner can see them.`);
      return { outcome: { resolution: input.method, degree: null, secret: true, summary: "Resolved by the GM." }, steps, cooldowns, warnings: [], gmDecisions, keepOpen: false, secretNote };
    }
    if (degree === 2 || degree === 3) {
      secretNote = `${DEGREE_LABELS[degree]}: the character identifies it.`;
      if (itemUuid && isItemReading(item) && !item.identified) {
        steps.push({ id: "identify", kind: "set-identified", targetUuid: itemUuid, label: `Mark ${item.name} as identified`, params: {} });
      }
    } else if (degree === 1) {
      secretNote = "Failure: not identified; no new attempt for 1 day.";
      if (itemUuid) cooldowns.push({ activityId: input.definition.id, targetUuid: itemUuid, start: input.worldTime, expires: input.worldTime + DAY });
    } else if (degree === 0) {
      // The character believes they succeeded, so nothing public may differ from a success: no
      // public waiting period (it would show players the attempt failed). The wait is GM-only.
      secretNote = "Critical failure: the character believes false information. They cannot try again for 1 day (not shown to players).";
      gmDecisions.push("Critical failure: tell the player something false about the magic. The module never invents it.");
    } else {
      secretNote = "Decided by the GM.";
    }
    return {
      outcome: { resolution: input.method, degree: null, secret: true, summary: "Resolved by the GM." },
      steps,
      cooldowns,
      warnings: [],
      gmDecisions,
      keepOpen: false,
      secretNote,
    };
  },
};

/**
 * Checks made during ongoing travel or on a GM's call: Search, Investigate, Avoid Notice (for
 * detection), Sense Direction. The module records that a check happened and keeps its details
 * GM-only when secret. It never reveals hidden creatures or objects, and never rolls against every
 * token: the GM decides when a check applies and what it finds.
 */
export const travelChecks: ActivityPlanner = {
  activityIds: ["pf2e.search", "pf2e.investigate", "pf2e.sense-direction", "pf2e.cover-tracks", "pf2e.track", "pf2e.avoid-notice"],
  suggest({ definition }) {
    const map: Record<string, { statistics: string[]; secret: boolean; note: string }> = {
      "pf2e.search": { statistics: ["perception"], secret: true, note: "The GM's DC for what could be found" },
      "pf2e.investigate": { statistics: ["arcana", "crafting", "lore", "medicine", "nature", "occultism", "religion", "society"], secret: true, note: "Recall Knowledge DC set by the GM" },
      "pf2e.sense-direction": { statistics: ["survival"], secret: true, note: "Set by the GM from the terrain" },
      "pf2e.cover-tracks": { statistics: ["survival"], secret: false, note: "Set by the GM" },
      "pf2e.track": { statistics: ["survival"], secret: false, note: "Set by the GM from the trail" },
      "pf2e.avoid-notice": { statistics: ["stealth"], secret: true, note: "Observers' Perception DCs, decided by the GM per observer" },
    };
    const entry = map[definition.id] ?? { statistics: [], secret: definition.secrecy !== "public", note: "Set by the GM" };
    return { statistics: entry.statistics, dc: null, dcNote: entry.note, secret: entry.secret };
  },
  plan(input) {
    const degree = input.degree;
    const text = degree === null ? "Check recorded." : `${DEGREE_LABELS[degree]}.`;
    return {
      outcome: { resolution: input.method, degree: input.secret ? null : degree, secret: input.secret, summary: input.secret ? "Check made by the GM." : text },
      steps: [],
      cooldowns: [],
      warnings: [],
      gmDecisions: input.definition.id === "pf2e.search" ? ["Decide what, if anything, is found. Nothing is revealed automatically."] : [],
      keepOpen: true,
      secretNote: input.secret ? text : undefined,
    };
  },
};

export const EXPLORATION_PLANNERS: readonly ActivityPlanner[] = [treatWounds, refocus, repair, identifyMagic, travelChecks];
