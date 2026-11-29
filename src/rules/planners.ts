import type { CooldownInput, OutcomeInput, StepPlan } from "../domain/resolution.ts";
import type { ProjectCosts, ProjectRecord, ProjectWork } from "../domain/project-state.ts";
import type { ActivityDefinition, Assignment, Degree } from "../domain/types.ts";

/**
 * Outcome planners: pure functions that turn "what happened" into "what should change".
 *
 * A planner never touches a document. It reads snapshots taken by the adapters, and returns the
 * steps the GM will be shown and asked to confirm. Dice are rolled by the adapter beforehand,
 * through the system's own roller, and handed in as numbers: planners stay deterministic.
 */

export interface ItemReading {
  uuid: string;
  name: string;
  slug: string | null;
  type: string;
  level: number;
  rarity: string;
  /** Null for items without hit points. */
  hp: { value: number; max: number; brokenThreshold: number } | null;
  hardness: number;
  equipped: boolean;
  held: boolean;
  identified: boolean;
}

export interface ActorReading {
  uuid: string;
  name: string;
  type: string;
  level: number;
  /** Null when the actor has no hit points (for example a party or loot actor). */
  hp: { value: number; max: number; temp: number } | null;
  /** Condition values; 0 when absent. */
  dying: number;
  wounded: number;
  /** Null when the actor has no focus pool. */
  focus: { value: number; max: number } | null;
  /** Keyed by statistic slug (e.g. "medicine"), with proficiency rank 0–4. */
  skills: Record<string, { rank: number; label: string }>;
  /** Slugs of the actor's feats. */
  feats: string[];
  /** Physical items the actor carries, with their equip and hold state. */
  items: ItemReading[];
  conModifier: number | null;
  /** Compendium sources of the actor's effect items, to avoid stacking a second copy. */
  effects?: string[];
  /** The skill the actor rolls for initiative (system.initiative.statistic). */
  initiativeStatistic?: string | null;
  /** The system's trait list for the actor (e.g. "undead", "construct"), for "living creature" checks. */
  traits: string[];
}

export interface CheckResult {
  statistic: string;
  dc: number | null;
  total: number | null;
  natural: number | null;
  /** The system's degree of success, including its own adjustments; null when no DC was set. */
  degree: Degree | null;
  secret: boolean;
  /**
   * Set when this is the result of a reroll (a Hero Point, a Mythic Point, or another reroll the
   * system offers). `resource` is what was spent, or null. A check is rerolled at most once.
   */
  reroll?: { resource: string | null };
}

/**
 * Other modules that already handle part of an activity. Each value is the module's title when it
 * is active (and its feature is switched on), or null. Where one is set, the planners leave that
 * part to it. Detected by src/adapters/companions.ts.
 */
export interface Companions {
  /** PF2e Automations: applies the Treat Wounds immunity from the check's chat card. */
  treatWoundsImmunity: string | null;
  /** PF2e Avoid Notice with "Raise PC shields when Defending" on. */
  raiseShields: string | null;
  /** PF2e Avoid Notice: compares Stealth initiative with enemies' Perception at combat start. */
  avoidNoticeResults: string | null;
  /** PF2e Toolbelt with its Identify tool on. */
  identify: string | null;
}

export const NO_COMPANIONS: Companions = Object.freeze({ treatWoundsImmunity: null, raiseShields: null, avoidNoticeResults: null, identify: null });

export interface PlanInput {
  definition: ActivityDefinition;
  assignment: Assignment;
  worldTime: number;
  actor: ActorReading | null;
  /** Readings for assignment.targetUuids, in the same order; null where a target no longer resolves. */
  targets: (ActorReading | ItemReading | null)[];
  /** How the result was decided. */
  method: "no-check" | "manual" | "rolled";
  degree: Degree | null;
  check: CheckResult | null;
  secret: boolean;
  /** Totals of the dice the planner asked for, keyed by the same keys. */
  dice: Record<string, number>;
  /** The custom project the assignment works on, with its pinned template. */
  project?: ProjectRecord | null;
  /** Modules that handle part of this activity; the planner leaves that part to them. */
  companions?: Companions;
  /**
   * Parts of this outcome another module already took care of during the roll (for example
   * "treat-wounds-immunity" when PF2e Automations saw the targeted check).
   */
  handledElsewhere?: readonly string[];
}

export interface PlannedOutcome {
  outcome: OutcomeInput;
  steps: StepPlan[];
  cooldowns: CooldownInput[];
  /** Replacement job data for the assignment, if the planner keeps any. */
  job?: Record<string, unknown>;
  /** Shown to the GM before anything is applied. */
  warnings: string[];
  /** Questions the module will not answer for the GM (feats, edge cases). Shown with the preview. */
  gmDecisions: string[];
  /** True when the check does not end the assignment. */
  keepOpen: boolean;
  /** GM-only detail for a secret outcome, saved to the GM-only store and never to world state. */
  secretNote?: string;
  /** A custom project check, recorded in the same write as the outcome. */
  projectWork?: ProjectWork;
  /** A custom project phase's costs being charged, recorded in the same write. */
  projectCosts?: ProjectCosts;
}

export interface DiceRequest {
  key: string;
  /** A formula for the system's roller, e.g. "2d8+10". */
  formula: string;
  /** Public label for the roll's chat card. */
  label: string;
  /** Damage dice are posted for the GM to apply with the system's own tools, never applied by the module. */
  purpose: "healing" | "damage" | "other";
}

/** One input on the assign or action form. Labels are localization keys. */
export type FieldSpec =
  | { name: string; kind: "member"; labelKey: string; required: boolean }
  | { name: string; kind: "item"; labelKey: string; required: boolean; filter: "any" | "damaged" | "unidentified" }
  | { name: string; kind: "select"; labelKey: string; options: { value: string; labelKey: string }[]; default: string }
  | { name: string; kind: "number"; labelKey: string; min: number; max: number; default: number }
  | { name: string; kind: "checkbox"; labelKey: string; default: boolean }
  | { name: string; kind: "uuid"; labelKey: string; required: boolean };

export interface ParsedInputs {
  inputs: Record<string, unknown>;
  targetUuids: string[];
  durationSeconds: number | null;
  problems: string[];
}

export interface CheckSuggestion {
  /** Statistic slugs the GM can choose from, most likely first. Empty means any skill. */
  statistics: string[];
  dc: number | null;
  /** Why this DC (shown next to it). */
  dcNote: string;
  secret: boolean;
  /** False when the result shows anyway (an Earn Income job's rate), so the check cannot be secret. */
  secretAllowed?: boolean;
}

export interface PlannerAction {
  id: string;
  labelKey: string;
  /** True when the action needs a check (rolled or decided by hand) before it is planned. */
  needsCheck: boolean;
}

export interface ActivityPlanner {
  /** Form fields the GM fills in when assigning the activity. */
  fields?: FieldSpec[];
  /** Validates and converts form values. Pure. */
  parseInputs?(raw: Record<string, unknown>, context: { actor: ActorReading | null }): ParsedInputs;
  /** Default statistic, DC and secrecy for the resolve form. */
  suggest?(input: Omit<PlanInput, "method" | "degree" | "check" | "secret" | "dice">): CheckSuggestion;
  /** Steps of ongoing work offered as buttons (e.g. "Pay out", "Deliver"). */
  actions?(input: Omit<PlanInput, "method" | "degree" | "check" | "secret" | "dice">): PlannerAction[];
  planAction?(input: PlanInput, actionId: string): PlannedOutcome;
  /** Activity IDs this planner handles (both systems' IDs, where the rule is the same). */
  activityIds: readonly string[];
  /** Problems that block starting the activity. Re-checked before resolution. */
  eligibility?(input: Omit<PlanInput, "method" | "degree" | "check" | "secret" | "dice">): { problems: string[]; warnings: string[]; gmDecisions: string[] };
  /** Dice the planner needs once the degree is known. */
  dice?(input: PlanInput): DiceRequest[];
  plan(input: PlanInput): PlannedOutcome;
  /** For downtime work: new job data after `days` more days worked (for example accrued income). Pure. */
  accrue?(assignment: Assignment, days: number): Record<string, unknown> | undefined;
  /**
   * False when Resolve settles the activity without a check (for example finishing an Earn Income
   * job whose check was already made). The resolve form then asks for no roll. Defaults to true.
   */
  resolveNeedsCheck?(assignment: Assignment): boolean;
  /**
   * After downtime days are worked: what follows from them without a GM decision, such as paying
   * income already earned or handing over an item that is finished. Null when there is nothing.
   * `closes` is true when this finishes the activity.
   */
  settle?(input: Omit<PlanInput, "method" | "degree" | "check" | "secret" | "dice">): Settlement | null;
}

export interface Settlement {
  steps: StepPlan[];
  job: Record<string, unknown>;
  summary: string;
  closes: boolean;
}

export const DEGREE_LABELS: Readonly<Record<Degree, string>> = {
  0: "Critical failure",
  1: "Failure",
  2: "Success",
  3: "Critical success",
};

/**
 * Fallback for activities without their own planner: records the outcome and changes nothing.
 * Every track-only activity uses this.
 */
export const RECORD_ONLY: ActivityPlanner = {
  activityIds: [],
  plan(input) {
    const degreeText = !input.secret && input.degree !== null ? DEGREE_LABELS[input.degree] : null;
    const summary =
      input.method === "no-check" ? "Finished." : input.secret ? "Resolved by the GM." : degreeText ? `${degreeText}.` : "Decided by the GM.";
    return {
      outcome: {
        resolution: input.method,
        degree: input.secret || input.method === "no-check" ? null : input.degree,
        secret: input.secret,
        summary,
      },
      steps: [],
      cooldowns: [],
      warnings: [],
      gmDecisions: [],
      keepOpen: input.definition.kind === "continuous" || input.definition.kind === "trigger",
    };
  },
};

export class PlannerRegistry {
  readonly #planners = new Map<string, ActivityPlanner>();

  register(planner: ActivityPlanner): void {
    for (const id of planner.activityIds) {
      if (this.#planners.has(id)) throw new Error(`A planner for ${id} is already registered.`);
      this.#planners.set(id, planner);
    }
  }

  for(activityId: string): ActivityPlanner {
    return this.#planners.get(activityId) ?? RECORD_ONLY;
  }

  /** True when the activity has its own planner (i.e. more than track-only). */
  has(activityId: string): boolean {
    return this.#planners.has(activityId);
  }
}
