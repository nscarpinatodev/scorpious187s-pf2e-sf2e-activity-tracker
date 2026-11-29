import type { StepPlan } from "../domain/resolution.ts";
import type { Assignment } from "../domain/types.ts";
import { NO_COMPANIONS, type ActorReading, type Companions } from "./planners.ts";

/**
 * Encounter handoff: what each character's exploration activity means when an encounter starts.
 *
 * Always an explicit, previewed GM action. The module never rolls initiative (for anyone), never
 * rolls detection, never reveals tokens, and never infers cover. It prepares the party's own side:
 *  - Avoid Notice: the character rolls Stealth for initiative. PF2e reads the initiative skill from
 *    `system.initiative.statistic` and never changes it from exploration activities itself (audit),
 *    so the handoff sets it, recording the previous value so it can be put back.
 *  - Scout: +1 circumstance bonus to the party's initiative, through the system's own effect
 *    ("Effect: Scouting", which removes itself after the initiative roll). Applied once per
 *    character even with several scouts; skipped for anyone who already has it. Incredible Scout
 *    uses the system's +2 version instead.
 *  - Defend: the benefits of Raise a Shield before the first turn, through the system's own effect,
 *    only for a character holding a shield that is not broken.
 * Everything else needs nothing at handoff; Search gets a note that the GM may call for a free Seek.
 */

export const SCOUTING_EFFECT = "Compendium.pf2e.other-effects.Item.EMqGwUi3VMhCjTlF";
export const INCREDIBLE_SCOUT_EFFECT = "Compendium.pf2e.feat-effects.Item.la8rWwUtReElgTS6";
export const RAISE_A_SHIELD_EFFECT = "Compendium.pf2e.equipment-effects.Item.2YgXoHvJfrDHucMr";

export interface HandoffMember {
  actor: ActorReading;
  /** The character's running travel activity, if any. */
  travel: Assignment | null;
}

export interface HandoffPlan {
  steps: StepPlan[];
  /** One line per character, for the preview. */
  lines: { actorName: string; activityId: string | null; text: string }[];
  gmDecisions: string[];
  summary: string;
}

function slugFor(uuid: string, prefix: string): string {
  // Step IDs must be short lower-case slugs, but document IDs are case-sensitive: a hash of the
  // full UUID keeps two IDs that differ only in case apart.
  const id = uuid.split(".").at(-1)!.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 20);
  let hash = 5381;
  for (let i = 0; i < uuid.length; i++) hash = ((hash * 33) ^ uuid.charCodeAt(i)) >>> 0;
  return `${prefix}-${id}-${hash.toString(36).slice(0, 6)}`;
}

function holdsUsableShield(actor: ActorReading): boolean {
  return actor.items.some((item) => item.type === "shield" && item.held && (!item.hp || item.hp.value > item.hp.brokenThreshold));
}

export function planHandoff(members: readonly HandoffMember[], companions: Companions = NO_COMPANIONS): HandoffPlan {
  const steps: StepPlan[] = [];
  const lines: HandoffPlan["lines"] = [];
  const gmDecisions: string[] = [];
  const activity = (m: HandoffMember) => m.travel?.status === "active" ? m.travel.activityId : null;

  const scouts = members.filter((m) => activity(m) === "pf2e.scout");
  const incredible = scouts.some((m) => m.actor.feats.includes("incredible-scout"));
  const scoutingEffect = incredible ? INCREDIBLE_SCOUT_EFFECT : SCOUTING_EFFECT;

  for (const member of members) {
    const { actor } = member;
    const id = activity(member);
    const notes: string[] = [];
    if (id === "pf2e.avoid-notice") {
      if (actor.initiativeStatistic !== "stealth") {
        steps.push({
          id: slugFor(actor.uuid, "init"),
          kind: "set-initiative-statistic",
          targetUuid: actor.uuid,
          label: `${actor.name}: roll Stealth for initiative`,
          params: { to: "stealth", from: actor.initiativeStatistic ?? "perception" },
        });
        notes.push("Stealth for initiative");
      } else {
        notes.push("Already rolls Stealth for initiative");
      }
    }
    if (scouts.length > 0) {
      const has = (actor.effects ?? []).some((source) => source === SCOUTING_EFFECT || source === INCREDIBLE_SCOUT_EFFECT);
      if (!has) {
        steps.push({
          id: slugFor(actor.uuid, "scout"),
          kind: "apply-effect",
          targetUuid: actor.uuid,
          label: `${actor.name}: Scouting bonus to initiative (+${incredible ? 2 : 1} circumstance)`,
          params: { effectUuid: scoutingEffect },
        });
        notes.push(`+${incredible ? 2 : 1} initiative from Scout`);
      } else {
        notes.push("Already has a Scouting bonus");
      }
    }
    if (id === "pf2e.defend") {
      if (companions.raiseShields) {
        notes.push(`${companions.raiseShields} raises the shield at combat start`);
      } else if (holdsUsableShield(actor)) {
        steps.push({ id: slugFor(actor.uuid, "shield"), kind: "apply-effect", targetUuid: actor.uuid, label: `${actor.name}: Raise a Shield`, params: { effectUuid: RAISE_A_SHIELD_EFFECT } });
        notes.push("Shield raised");
      } else {
        notes.push("Defend, but no usable shield is held: nothing applied");
      }
    }
    if (id === "pf2e.search") notes.push("Searching: the GM may call for a free secret Seek");
    lines.push({ actorName: actor.name, activityId: id, text: notes.join("; ") || "Perception for initiative" });
  }
  if (members.some((m) => activity(m) === "pf2e.search")) {
    gmDecisions.push("Search: decide whether a free secret Seek applies. Nothing is revealed automatically.");
  }
  if (companions.avoidNoticeResults && members.some((m) => activity(m) === "pf2e.avoid-notice")) {
    gmDecisions.push(`${companions.avoidNoticeResults} compares the Stealth initiative results with the enemies' Perception when combat starts.`);
  }
  gmDecisions.push("Initiative is rolled by the players and the GM as usual. The module rolls nothing.");
  return { steps, lines, gmDecisions, summary: `Encounter handoff for ${members.length} character${members.length === 1 ? "" : "s"}.` };
}

/** Puts back the initiative skills a handoff changed, where nobody has changed them since. */
export function planRestore(changed: readonly { actor: ActorReading; from: string; to: string }[]): StepPlan[] {
  return changed
    .filter(({ actor, to }) => actor.initiativeStatistic === to)
    .map(({ actor, from }) => ({
      id: slugFor(actor.uuid, "restore"),
      kind: "set-initiative-statistic",
      targetUuid: actor.uuid,
      label: `${actor.name}: back to ${from} for initiative`,
      params: { to: from },
    }));
}
