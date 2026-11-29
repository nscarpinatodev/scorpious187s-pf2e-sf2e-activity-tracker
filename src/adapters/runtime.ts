import type { CheckRequest } from "../app/controller.ts";
import { normalizeCompendiumUuid } from "../domain/validation.ts";
import type { Degree } from "../domain/types.ts";
import { isDegree } from "../domain/validation.ts";
import type { ActorReading, CheckResult, DiceRequest, ItemReading } from "../rules/planners.ts";
import { secretChatCards } from "../settings.ts";
import { resolveActor } from "./pf2e.ts";

/**
 * Live readings and the system's own rollers, on the GM's client.
 *
 * Verified against the PF2e 8.7.2 source (docs/API-AUDIT.md, "Checks and rolls"):
 *  - `actor.skills[slug]` / `actor.perception` are Statistics; `Statistic#roll(params)` takes
 *    `{ dc, label, extraRollOptions, traits, skipDialog, createMessage, messageMode }` and returns a
 *    CheckRoll with `total`, `degreeOfSuccess` (0–3, computed by the system with its own
 *    adjustments) and `naturalResult`, or null if cancelled.
 *  - `createMessage: false` rolls without posting anything, so a secret check rolled on the GM's
 *    client is never broadcast. A secret check rolled on a player's client would put the DC and
 *    outcome into that player's data, so the module never does that.
 */

type AnyRecord = Record<string, unknown>;
type StatisticLike = { slug?: string; label?: string; rank?: number; roll(params: AnyRecord): Promise<unknown> };
type ActorLike = FoundryActor & {
  level?: number;
  skills?: Record<string, StatisticLike>;
  perception?: StatisticLike;
  traits?: Set<string>;
  getCondition?(slug: string): { value: number | null } | null;
  itemTypes?: { feat?: { slug: string | null }[]; effect?: { _stats?: { compendiumSource?: string | null } }[] };
};
type ItemLike = {
  uuid: string;
  name: string;
  slug?: string | null;
  type: string;
  level?: number;
  rarity?: string;
  isWorn?: boolean;
  isHeld?: boolean;
  isIdentified?: boolean;
  system: AnyRecord;
};

const PHYSICAL = new Set(["ammo", "armor", "backpack", "book", "consumable", "equipment", "shield", "treasure", "weapon"]);

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function readItem(item: ItemLike): ItemReading {
  const hp = (item.system.hp ?? null) as { value?: unknown; max?: unknown } | null;
  const max = num(hp?.max);
  return {
    uuid: item.uuid,
    name: item.name,
    slug: item.slug ?? null,
    type: item.type,
    level: num(item.level),
    rarity: typeof item.rarity === "string" ? item.rarity : "common",
    hp: max > 0 ? { value: num(hp?.value), max, brokenThreshold: Math.floor(max / 2) } : null,
    hardness: num(item.system.hardness),
    equipped: item.isWorn === true,
    held: item.isHeld === true,
    identified: item.isIdentified !== false,
    quantity: Math.max(0, Math.trunc(num(item.system.quantity, 1))),
    ...priceOf(item),
  };
}

const COPPER = { pp: 1000, gp: 100, sp: 10, cp: 1 } as const;

/** Price in copper and how many items it buys (system.price.{value,per}), for crafting. */
function priceOf(item: ItemLike): { priceCopper?: number; pricePer?: number; traits?: string[] } {
  const price = item.system.price as { value?: Record<string, unknown>; per?: unknown } | undefined;
  const traits = ((item.system.traits as { value?: unknown } | undefined)?.value ?? []) as unknown[];
  const result: { priceCopper?: number; pricePer?: number; traits?: string[] } = { traits: traits.filter((t): t is string => typeof t === "string") };
  if (price?.value) {
    result.priceCopper = (Object.keys(COPPER) as (keyof typeof COPPER)[]).reduce((sum, d) => sum + Math.trunc(num(price.value?.[d])) * COPPER[d], 0);
    result.pricePer = Math.max(1, Math.trunc(num(price.per, 1)));
  }
  return result;
}

export function readActor(uuid: string): ActorReading | null {
  const actor = resolveActor(uuid) as ActorLike | null;
  if (!actor) return null;
  const system = actor.system as AnyRecord;
  const attributes = (system.attributes ?? {}) as AnyRecord;
  const hp = attributes.hp as { value?: unknown; max?: unknown; temp?: unknown } | undefined;
  const focus = ((system.resources ?? {}) as AnyRecord).focus as { value?: unknown; max?: unknown } | undefined;
  const skills: ActorReading["skills"] = {};
  for (const [slug, statistic] of Object.entries(actor.skills ?? {})) {
    skills[slug] = { rank: num(statistic.rank), label: statistic.label ?? slug };
  }
  if (actor.perception) skills.perception = { rank: num(actor.perception.rank), label: actor.perception.label ?? "Perception" };
  const abilities = (system.abilities ?? {}) as Record<string, { mod?: unknown } | undefined>;
  return {
    uuid: actor.uuid,
    name: actor.name,
    type: actor.type,
    level: num(actor.level),
    hp: hp ? { value: num(hp.value), max: num(hp.max), temp: num(hp.temp) } : null,
    dying: num(actor.getCondition?.("dying")?.value),
    wounded: num(actor.getCondition?.("wounded")?.value),
    focus: focus && num(focus.max) > 0 ? { value: num(focus.value), max: num(focus.max) } : null,
    skills,
    feats: (actor.itemTypes?.feat ?? []).map((f) => f.slug).filter((s): s is string => typeof s === "string"),
    items: actor.items.contents.filter((i) => PHYSICAL.has(i.type)).map((i) => readItem(i as unknown as ItemLike)),
    conModifier: abilities.con && typeof abilities.con.mod === "number" ? abilities.con.mod : null,
    traits: actor.traits ? [...actor.traits] : [],
    // Effects still running: pf2e keeps an expired effect until it is removed (EffectPF2e#isExpired).
    effects: (actor.itemTypes?.effect ?? [])
      .filter((e) => (e as { isExpired?: boolean }).isExpired !== true)
      .map((e) => e._stats?.compendiumSource)
      .filter((s): s is string => typeof s === "string")
      .map(normalizeCompendiumUuid),
    initiativeStatistic: typeof (system.initiative as AnyRecord | undefined)?.statistic === "string" ? ((system.initiative as AnyRecord).statistic as string) : null,
  };
}

export function readItemByUuid(uuid: string): ItemReading | null {
  try {
    const item = fromUuidSync(uuid, { strict: false }) as ItemLike | null;
    return item && PHYSICAL.has(item.type) ? readItem(item) : null;
  } catch {
    return null;
  }
}

/** Resolves compendium items too (they are not loaded synchronously). */
export async function readItemAsync(uuid: string): Promise<ItemReading | null> {
  try {
    const item = (await fromUuid(uuid)) as ItemLike | null;
    return item && PHYSICAL.has(item.type) ? readItem(item) : null;
  } catch {
    return null;
  }
}

export const readings = { actor: readActor, item: readItemByUuid, itemAsync: readItemAsync };

/* ---------------------------------------- Checks ---------------------------------------- */

function statisticFor(actor: ActorLike, slug: string): StatisticLike | null {
  if (slug === "perception") return actor.perception ?? null;
  return actor.skills?.[slug] ?? null;
}

export const checks = {
  async roll(request: CheckRequest): Promise<CheckResult> {
    if (!game.user.isGM) throw new Error("Checks are rolled on a GM's client.");
    const actor = resolveActor(request.actorUuid) as ActorLike | null;
    if (!actor) throw new Error("missing-actor");
    const statistic = statisticFor(actor, request.statistic);
    if (!statistic) throw new Error("missing-statistic");
    // A secret check posts nothing unless the world opted in to the system's blind card.
    const createMessage = !request.secret || secretChatCards();
    const roll = (await statistic.roll({
      dc: request.dc === null ? undefined : { value: request.dc },
      label: request.label,
      extraRollOptions: request.rollOptions,
      traits: request.secret ? ["secret"] : [],
      skipDialog: true,
      createMessage,
      ...(request.secret && createMessage ? { messageMode: "blind" } : {}),
    })) as { total?: unknown; degreeOfSuccess?: unknown; naturalResult?: unknown } | null;
    if (!roll) throw new Error("roll-cancelled");
    const degree: Degree | null = isDegree(roll.degreeOfSuccess) ? roll.degreeOfSuccess : null;
    return {
      statistic: request.statistic,
      dc: request.dc,
      total: typeof roll.total === "number" ? roll.total : null,
      natural: typeof roll.naturalResult === "number" ? roll.naturalResult : null,
      degree,
      secret: request.secret,
    };
  },
};

/* ---------------------------------------- Dice ---------------------------------------- */

type RollLike = { total: number; evaluate(): Promise<RollLike>; toMessage(data: AnyRecord, options?: AnyRecord): Promise<unknown> };
type RollClass = new (formula: string) => RollLike;

/**
 * Healing and damage dice, rolled with the system's DamageRoll where available so the chat card
 * carries the system's own apply buttons. Damage is never applied by the module: the GM applies it
 * from the card, which keeps the system's rules for damage, resistances and dying in charge.
 */
export const dice = {
  async roll(request: DiceRequest, options: { secret: boolean; actorUuid: string | null }): Promise<number> {
    const rolls = (globalThis as { CONFIG?: { Dice?: { rolls?: RollClass[] } } }).CONFIG?.Dice?.rolls ?? [];
    const DamageRoll = rolls.find((r) => r.name === "DamageRoll");
    const CoreRoll = (globalThis as { Roll?: RollClass }).Roll;
    const Klass = request.purpose === "other" ? CoreRoll : (DamageRoll ?? CoreRoll);
    if (!Klass) throw new Error("No dice roller available.");
    const formula = request.purpose === "healing" && DamageRoll && Klass === DamageRoll ? `(${request.formula})[healing]` : request.formula;
    const roll = await new Klass(formula).evaluate();
    if (!options.secret) {
      const actor = options.actorUuid ? resolveActor(options.actorUuid) : null;
      await roll.toMessage({ flavor: request.label, ...(actor ? { speaker: { actor: actor.id, alias: actor.name } } : {}) });
    }
    return roll.total;
  },
};

/* ---------------------------------------- Clock ---------------------------------------- */

export const clock = {
  async advance(seconds: number): Promise<void> {
    await (game.time as unknown as { advance(s: number): Promise<unknown> }).advance(seconds);
  },
};
