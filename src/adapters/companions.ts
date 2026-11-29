import type { Companions } from "../rules/planners.ts";

/**
 * Other modules that already do part of what this module does, better. When one is active (and,
 * where it has one, its feature switch is on), the module leaves that part to it instead of doing
 * it twice. Every check here reads only public module and setting data; nothing is required.
 *
 * Audited against the installed versions (docs/COMPATIBILITY.md):
 *  - PF2e Automations 1.4.13: a "Treat Wounds" handler on any skill-check chat card with the
 *    `action:treat-wounds` roll option applies the Treat Wounds immunity effect to the targeted
 *    token (all targets with Ward Medic), shortened to 10 minutes with Continual Recovery. It
 *    needs a chat card and a target, works only outside combat, and does not heal or remove
 *    wounded. The resolve flow therefore checks that the immunity really appeared before leaving it.
 *  - PF2e Avoid Notice 14.0.2: with its world setting `raiseShields` on, it raises the held shields
 *    of characters with the Defend exploration activity when combat starts. It does not set a
 *    character's initiative skill; it compares Stealth initiative results with Perception DCs.
 *  - PF2e Toolbelt 3.62.0: its Identify tool (world setting `identify.enabled`) manages
 *    identification of party items and tracks failed attempts on the item.
 */

function moduleTitle(id: string): string | null {
  const module = game.modules.get(id);
  return module?.active ? (module.title ?? id) : null;
}

function settingOn(namespace: string, key: string): boolean {
  if (!game.settings.settings.has(`${namespace}.${key}`)) return false;
  try {
    return game.settings.get(namespace, key) === true;
  } catch {
    return false;
  }
}

export function detectCompanions(): Companions {
  const automations = moduleTitle("pf2e-automations");
  const avoidNotice = moduleTitle("pf2e-avoid-notice");
  const toolbelt = moduleTitle("pf2e-toolbelt");
  return {
    treatWoundsImmunity: automations,
    raiseShields: avoidNotice && settingOn("pf2e-avoid-notice", "raiseShields") ? avoidNotice : null,
    avoidNoticeResults: avoidNotice,
    identify: toolbelt && settingOn("pf2e-toolbelt", "identify.enabled") ? toolbelt : null,
  };
}

/**
 * Targets the one token of an actor on the viewed scene for the length of a roll, so a module that
 * reads the roll's targets (PF2e Automations) sees the patient. Uses the public
 * `TokenLayer#setTargets` (Foundry 14.371, client/canvas/layers/tokens.mjs). Returns a function
 * that puts the GM's previous targets back, or null when there is not exactly one such token.
 */
export function targetForRoll(actorUuid: string): (() => void) | null {
  const layer = canvas?.tokens as { setTargets?: (ids: string[], options: { mode: "replace" }) => void; placeables?: unknown[] } | undefined;
  if (!layer?.setTargets) return null;
  const tokens = (layer.placeables ?? []).filter((t) => (t as { actor?: { uuid?: string } }).actor?.uuid === actorUuid) as { id: string }[];
  if (tokens.length !== 1) return null;
  const previous = [...game.user.targets].map((t) => (t as { id: string }).id);
  layer.setTargets([tokens[0]!.id], { mode: "replace" });
  return () => layer.setTargets!(previous, { mode: "replace" });
}
