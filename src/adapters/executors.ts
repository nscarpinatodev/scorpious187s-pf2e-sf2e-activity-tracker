import type { StepOutcome } from "../app/controller.ts";
import { normalizeCompendiumUuid } from "../domain/validation.ts";
import { MODULE_ID } from "../constants.ts";
import { currency } from "../domain/money.ts";
import { addCredits, removeCredits, type CreditActor } from "./credits.ts";
import type { Operation, OperationStep } from "../domain/types.ts";

/**
 * Performs operation steps on documents.
 *
 * Exactly-once rule: every mutating step leaves a RECEIPT on the document it changes, written in
 * the SAME document update as the change itself. Foundry applies one document update atomically
 * (one database batch on the server), so the change and its receipt land together or not at all.
 * Before acting, each executor looks for its receipt: if it is there, the change already happened
 * and the step is reported done without touching anything. That is what makes "continue applying"
 * after an interruption safe.
 *
 * Steps that cannot carry a receipt are either idempotent (removing a condition, identifying an
 * item) or are left to the GM as manual steps.
 *
 * Data paths used here are from the PF2e 8.7.2 source audit (docs/API-AUDIT.md):
 *  - HP: system.attributes.hp.{value,max}; dying/wounded via actor.getCondition / decreaseCondition.
 *  - Focus: system.resources.focus.{value,max}.
 *  - Item HP: system.hp.{value,max}, system.hardness.
 *  - Coins: treasure items with system.category "coin"; denomination is the one non-zero key of
 *    system.price.value; count is system.quantity. Compendium sources in COIN_SOURCES.
 *  - Initiative skill: system.initiative.statistic.
 *  - Physical items: system.quantity; matched by the item's slug (ItemPF2e#slug).
 */

type Doc = {
  uuid: string;
  id: string;
  name: string;
  type: string;
  flags: Record<string, Record<string, unknown> | undefined>;
  system: Record<string, unknown>;
  update(data: Record<string, unknown>): Promise<unknown>;
};

type ActorDoc = Doc & {
  items: { contents: ItemDoc[]; get(id: string): ItemDoc | undefined };
  getCondition?(slug: string): { value: number | null } | null;
  hasCondition?(...slugs: string[]): boolean;
  decreaseCondition?(slug: string, options?: { forceRemove?: boolean }): Promise<void>;
  createEmbeddedDocuments(type: "Item", data: Record<string, unknown>[]): Promise<ItemDoc[]>;
  updateEmbeddedDocuments(type: "Item", updates: Record<string, unknown>[]): Promise<unknown>;
};

type ItemDoc = Doc & {
  parent?: ActorDoc | null;
  isIdentified?: boolean;
  setIdentificationStatus?(status: "identified" | "unidentified"): Promise<void>;
};

/** PF2e 8.7.2 equipment compendium coin documents (audit: build/lib/compendium-pack.ts slugs). */
export const COIN_SOURCES = {
  pp: "Compendium.pf2e.equipment-srd.Item.JuNPeK5Qm1w6wpb4",
  gp: "Compendium.pf2e.equipment-srd.Item.B6B7tBWJSqOBz5zz",
  sp: "Compendium.pf2e.equipment-srd.Item.5Ew82vBF9YfaiY9f",
  cp: "Compendium.pf2e.equipment-srd.Item.lzJ8AVhRcbFul5fh",
} as const;
export type Denomination = keyof typeof COIN_SOURCES;
export const COIN_VALUE: Readonly<Record<Denomination, number>> = { pp: 1000, gp: 100, sp: 10, cp: 1 };
const ASCENDING: readonly Denomination[] = ["cp", "sp", "gp", "pp"];

function resolve<T>(uuid: string | null): T | null {
  if (!uuid) return null;
  try {
    return (fromUuidSync(uuid, { strict: false }) as T | null) ?? null;
  } catch {
    return null;
  }
}

function receipts(doc: { flags: Doc["flags"] }): Record<string, unknown> {
  const value = doc.flags?.[MODULE_ID]?.receipts;
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function hasReceipt(doc: { flags: Doc["flags"] }, key: string): boolean {
  return Object.hasOwn(receipts(doc), key);
}

function receiptUpdate(key: string, value: unknown): Record<string, unknown> {
  return { [`flags.${MODULE_ID}.receipts.${key}`]: value };
}

function keyOf(operation: Operation, step: OperationStep, suffix = ""): string {
  return `${operation.id}-${step.id}${suffix ? `-${suffix}` : ""}`;
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function intParam(step: OperationStep, name: string): number {
  const value = step.params[name];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error(`Step parameter ${name} is not a whole number.`);
  return value;
}

/* ---------------------------------------- Coins ---------------------------------------- */

function denominationOf(item: ItemDoc): Denomination | null {
  if (item.type !== "treasure" || (item.system as { category?: unknown }).category !== "coin") return null;
  const value = ((item.system as { price?: { value?: Record<string, unknown> } }).price?.value ?? {}) as Record<string, unknown>;
  const present = (Object.keys(COIN_SOURCES) as Denomination[]).filter((d) => num(value[d]) > 0);
  return present.length === 1 ? present[0]! : null;
}

function coinStacks(actor: ActorDoc): Map<Denomination, ItemDoc[]> {
  const stacks = new Map<Denomination, ItemDoc[]>();
  for (const item of actor.items.contents) {
    const denomination = denominationOf(item);
    if (!denomination) continue;
    stacks.set(denomination, [...(stacks.get(denomination) ?? []), item]);
  }
  return stacks;
}

function quantity(item: ItemDoc): number {
  return Math.max(0, Math.trunc(num((item.system as { quantity?: unknown }).quantity)));
}

/** gp / sp / cp breakdown of a copper amount (no platinum, as the system's own normalisation). */
export function normalize(copper: number): Record<Denomination, number> {
  const gp = Math.floor(copper / 100);
  const sp = Math.floor((copper % 100) / 10);
  return { pp: 0, gp, sp, cp: copper % 10 };
}

/**
 * Coins to take from each denomination to pay `amount`, smallest coins first, breaking one larger
 * coin when needed; and the change that breaking it produces. Pure; exported for tests.
 */
export function planPayment(holdings: Record<Denomination, number>, amount: number): { take: Record<Denomination, number>; change: Record<Denomination, number> } | null {
  const total = ASCENDING.reduce((sum, d) => sum + holdings[d] * COIN_VALUE[d], 0);
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > total) return null;
  const take: Record<Denomination, number> = { pp: 0, gp: 0, sp: 0, cp: 0 };
  let remaining = amount;
  for (const d of ASCENDING) {
    const use = Math.min(holdings[d], Math.floor(remaining / COIN_VALUE[d]));
    take[d] += use;
    remaining -= use * COIN_VALUE[d];
  }
  let change: Record<Denomination, number> = { pp: 0, gp: 0, sp: 0, cp: 0 };
  if (remaining > 0) {
    // Break the smallest coin still held that covers what is left.
    const breaker = ASCENDING.find((d) => holdings[d] - take[d] > 0 && COIN_VALUE[d] > remaining);
    if (!breaker) {
      // Only possible when the remainder must come from several coins of a larger kind; take them.
      for (const d of ASCENDING) {
        while (remaining > 0 && holdings[d] - take[d] > 0) {
          take[d] += 1;
          remaining -= COIN_VALUE[d];
        }
      }
      change = normalize(-remaining);
    } else {
      take[breaker] += 1;
      change = normalize(COIN_VALUE[breaker] - remaining);
    }
  }
  return { take, change };
}

async function addToStack(actor: ActorDoc, denomination: Denomination, count: number, key: string, at: number): Promise<void> {
  if (count <= 0) return;
  if (actor.items.contents.some((item) => hasReceipt(item, key))) return;
  const stack = coinStacks(actor).get(denomination)?.[0];
  if (stack) {
    await stack.update({ "system.quantity": quantity(stack) + count, ...receiptUpdate(key, at) });
    return;
  }
  const source = await sourceFromUuid(COIN_SOURCES[denomination]);
  if (!source) throw new Error(`Coin document ${denomination} could not be loaded.`);
  setDeep(source, ["system", "quantity"], count);
  setDeep(source, ["flags", MODULE_ID, "receipts", key], at);
  await actor.createEmbeddedDocuments("Item", [source]);
}

async function addCoins(actor: ActorDoc, operation: Operation, step: OperationStep, at: number): Promise<StepOutcome> {
  const copper = intParam(step, "copper");
  if (copper < 0) return { status: "failed", error: "negative-amount" };
  const split = normalize(copper);
  // One receipt per denomination: each stack change is its own atomic update.
  for (const d of ["gp", "sp", "cp"] as const) await addToStack(actor, d, split[d], keyOf(operation, step, d), at);
  return { status: "done" };
}

async function removeCoins(actor: ActorDoc, operation: Operation, step: OperationStep, at: number): Promise<StepOutcome> {
  const copper = intParam(step, "copper");
  if (copper < 0) return { status: "failed", error: "negative-amount" };
  const key = keyOf(operation, step);
  const paidOn = actor.items.contents.find((item) => hasReceipt(item, key));
  let change: Record<Denomination, number>;
  if (paidOn) {
    // Payment already happened; the change still owed is recorded in its receipt.
    const receipt = receipts(paidOn)[key] as { change?: Record<string, unknown> } | undefined;
    change = { pp: 0, gp: num(receipt?.change?.gp), sp: num(receipt?.change?.sp), cp: num(receipt?.change?.cp) };
  } else {
    const stacks = coinStacks(actor);
    const holdings = { pp: 0, gp: 0, sp: 0, cp: 0 } as Record<Denomination, number>;
    for (const [d, items] of stacks) holdings[d] = items.reduce((sum, item) => sum + quantity(item), 0);
    const plan = planPayment(holdings, copper);
    if (!plan) return { status: "failed", error: "insufficient-funds" };
    change = plan.change;
    const updates: Record<string, unknown>[] = [];
    for (const d of ASCENDING) {
      let toTake = plan.take[d];
      for (const item of stacks.get(d) ?? []) {
        if (toTake <= 0) break;
        const use = Math.min(quantity(item), toTake);
        toTake -= use;
        updates.push({ _id: item.id, "system.quantity": quantity(item) - use });
      }
    }
    if (updates.length === 0) return { status: "done" };
    // All reductions and the receipt (carrying the change still owed) in one database operation.
    Object.assign(updates[0]!, receiptUpdate(key, { at, change }));
    await actor.updateEmbeddedDocuments("Item", updates);
  }
  for (const d of ["gp", "sp", "cp"] as const) await addToStack(actor, d, change[d], keyOf(operation, step, `change-${d}`), at);
  return { status: "done" };
}

/* ---------------------------------------- Items ---------------------------------------- */

function setDeep(target: Record<string, unknown>, path: string[], value: unknown): void {
  let node = target;
  for (const segment of path.slice(0, -1)) {
    if (typeof node[segment] !== "object" || node[segment] === null) node[segment] = {};
    node = node[segment] as Record<string, unknown>;
  }
  node[path.at(-1)!] = value;
}

/** World-item source for an embedded copy of a compendium document (core WorldCollection#fromCompendium). */
async function sourceFromUuid(uuid: string): Promise<Record<string, unknown> | null> {
  const doc = await fromUuid(uuid);
  if (!doc) return null;
  return game.items.fromCompendium(doc as never) as Record<string, unknown>;
}

/** The compendium document an embedded item was created from (core _stats, or the legacy flag). */
function sourceOf(item: ItemDoc): string | null {
  const stats = (item as unknown as { _stats?: { compendiumSource?: unknown } })._stats;
  if (typeof stats?.compendiumSource === "string") return normalizeCompendiumUuid(stats.compendiumSource);
  const legacy = (item.flags?.core as { sourceId?: unknown } | undefined)?.sourceId;
  return typeof legacy === "string" ? normalizeCompendiumUuid(legacy) : null;
}

function findCreated(actor: ActorDoc, key: string): ItemDoc | undefined {
  return actor.items.contents.find((item) => item.flags?.[MODULE_ID]?.receipt === key);
}

/** PF2e 8.7.2: ActorPF2e#size and ActorInventory#findStackableItem (the stack inventory.add would use). */
type InventoryActor = ActorDoc & {
  size?: unknown;
  inventory?: { findStackableItem?(source: Record<string, unknown>): ItemDoc | null };
};

/**
 * Makes a copy of an item fit for a new owner. An item dragged in from someone's sheet must not
 * bring its container, how it was carried or this module's receipts with it. A crafted item is also
 * made the way the system's own crafting makes it (craftItem, PF2e 8.7.2): identified, and sized for
 * the crafter (tiny for a tiny crafter, medium for everyone else).
 */
function freshCopy(source: Record<string, unknown>, actor: InventoryActor, crafted: boolean): void {
  const flags = source.flags as Record<string, unknown> | undefined;
  if (flags) delete flags[MODULE_ID];
  const system = source.system as Record<string, unknown> | undefined;
  if (!system || typeof system !== "object") return;
  if ("containerId" in system) system.containerId = null;
  if (typeof system.equipped === "object" && system.equipped !== null) {
    const invested = (system.equipped as { invested?: unknown }).invested;
    system.equipped = { carryType: "worn", handsHeld: 0, invested: typeof invested === "boolean" ? false : null };
  }
  if (!crafted) return;
  if ("size" in system) system.size = actor.size === "tiny" ? "tiny" : "med";
  if (typeof system.identification === "object" && system.identification !== null) {
    (system.identification as Record<string, unknown>).status = "identified";
  }
}

/**
 * Gives an actor an item, stacking it onto a matching stack the way the system's inventory does.
 * Exactly once: a new item carries the receipt; a stack it was added to gets the quantity and the
 * receipt in one update. Either way the receipt is then copied onto the actor, so it survives the
 * player later merging or splitting the stack.
 */
async function createItem(actor: InventoryActor, operation: Operation, step: OperationStep, at: number): Promise<StepOutcome> {
  const key = keyOf(operation, step);
  const actorReceipt = () => actor.update(receiptUpdate(key, { at }));
  if (hasReceipt(actor, key)) return { status: "done" };
  if (findCreated(actor, key) || actor.items.contents.some((item) => hasReceipt(item, key))) {
    await actorReceipt();
    return { status: "done" };
  }
  const itemUuid = step.params.itemUuid;
  if (typeof itemUuid !== "string") return { status: "failed", error: "missing-item" };
  const source = await sourceFromUuid(itemUuid);
  if (!source) return { status: "failed", error: "missing-item" };
  freshCopy(source, actor, step.params.crafted === true);
  const qty = step.params.quantity;
  if (qty !== undefined) setDeep(source, ["system", "quantity"], typeof qty === "number" && Number.isSafeInteger(qty) && qty > 0 ? qty : 1);
  const amount = quantity({ system: (source.system ?? {}) as Record<string, unknown> } as ItemDoc) || 1;

  // Without a stack match (or if the lookup throws) the item is simply created on its own.
  let stack: ItemDoc | null;
  try {
    stack = actor.inventory?.findStackableItem?.(source) ?? null;
  } catch {
    stack = null;
  }
  if (stack) {
    await stack.update({ "system.quantity": quantity(stack) + amount, ...receiptUpdate(key, { at, added: amount }) });
  } else {
    setDeep(source, ["flags", MODULE_ID, "receipt"], key);
    const created = await actor.createEmbeddedDocuments("Item", [source]);
    // A hook can veto the creation; then nothing was given.
    if (!Array.isArray(created) || created.length === 0) return { status: "failed", error: "creation-blocked" };
  }
  await actorReceipt();
  return { status: "done" };
}

type SluggedItem = ItemDoc & { slug?: string | null; isOfType?(type: string): boolean };

/** Physical, non-coin items that carry a slug, in the order they sit in the inventory. */
function stacksWithSlug(actor: ActorDoc, slug: string): ItemDoc[] {
  return actor.items.contents.filter((item) => {
    const slugged = item as SluggedItem;
    if (denominationOf(item) !== null) return false;
    if (typeof (item.system as { quantity?: unknown }).quantity !== "number") return false;
    return slugged.slug === slug;
  });
}

/**
 * Takes a quantity of an item (matched by the system's slug) from a character, smallest stacks
 * last. Exactly once, in this order:
 *  1. every stack reduction and the receipt go in ONE database operation (stacks taken in full are
 *     set to quantity 0, so they still carry the receipt);
 *  2. the receipt is copied onto the actor;
 *  3. the emptied stacks are deleted.
 * A replay finds the receipt on a stack or on the actor and only finishes what is left.
 */
async function removeItem(actor: ActorDoc & { deleteEmbeddedDocuments?(type: "Item", ids: string[]): Promise<unknown> }, operation: Operation, step: OperationStep, at: number): Promise<StepOutcome> {
  const key = keyOf(operation, step);
  const slug = step.params.slug;
  const wanted = intParam(step, "quantity");
  if (typeof slug !== "string" || !/^[a-z0-9-]{1,80}$/.test(slug) || wanted < 1) return { status: "failed", error: "invalid-item" };
  const cleanUp = async () => {
    const empty = actor.items.contents.filter((item) => hasReceipt(item, key) && quantity(item) === 0).map((item) => item.id);
    if (empty.length > 0 && actor.deleteEmbeddedDocuments) await actor.deleteEmbeddedDocuments("Item", empty);
  };
  if (hasReceipt(actor, key)) {
    await cleanUp();
    return { status: "done" };
  }
  if (!actor.items.contents.some((item) => hasReceipt(item, key))) {
    const stacks = stacksWithSlug(actor, slug);
    const held = stacks.reduce((sum, item) => sum + quantity(item), 0);
    if (held < wanted) return { status: "failed", error: "not-enough-items" };
    const updates: Record<string, unknown>[] = [];
    let toTake = wanted;
    for (const item of stacks) {
      if (toTake <= 0) break;
      const use = Math.min(quantity(item), toTake);
      toTake -= use;
      updates.push({ _id: item.id, "system.quantity": quantity(item) - use, ...receiptUpdate(key, { at, taken: use }) });
    }
    await actor.updateEmbeddedDocuments("Item", updates);
  }
  await actor.update(receiptUpdate(key, { at, slug, quantity: wanted }));
  await cleanUp();
  return { status: "done" };
}

async function applyEffect(actor: ActorDoc, operation: Operation, step: OperationStep): Promise<StepOutcome> {
  const key = keyOf(operation, step);
  let effect = findCreated(actor, key);
  if (!effect) {
    const effectUuid = step.params.effectUuid;
    // The same effect already on the actor (e.g. Treat Wounds immunity from an earlier treatment) is
    // refreshed, not duplicated: it takes this step's receipt and start below.
    const existing = typeof effectUuid === "string" ? actor.items.contents.find((item) => item.type === "effect" && sourceOf(item) === normalizeCompendiumUuid(effectUuid)) : undefined;
    if (existing) {
      await existing.update({ [`flags.${MODULE_ID}.receipt`]: key });
      effect = existing;
    }
  }
  if (!effect) {
    const effectUuid = step.params.effectUuid;
    if (typeof effectUuid !== "string") return { status: "failed", error: "missing-effect" };
    const source = await sourceFromUuid(effectUuid);
    if (!source) return { status: "failed", error: "missing-effect" };
    setDeep(source, ["flags", MODULE_ID, "receipt"], key);
    const durationSeconds = step.params.durationSeconds;
    if (typeof durationSeconds === "number" && Number.isSafeInteger(durationSeconds) && durationSeconds > 0) {
      const minutes = durationSeconds % 60 === 0 ? durationSeconds / 60 : null;
      if (minutes !== null) setDeep(source, ["system", "duration"], { value: minutes, unit: "minutes", sustained: false, expiry: "turn-start" });
    }
    const created = await actor.createEmbeddedDocuments("Item", [source]);
    effect = Array.isArray(created) ? created[0] : undefined;
    if (!effect) return { status: "failed", error: "creation-blocked" };
  }
  // PF2e sets an effect's start to "now" when it is created (item/effect/document.ts _preCreate).
  // A rule-defined start (e.g. Treat Wounds immunity runs from the start of treatment) is set after.
  const start = step.params.start;
  if (effect && typeof start === "number" && Number.isSafeInteger(start)) {
    const current = (effect.system as { start?: { value?: unknown } }).start?.value;
    if (current !== start) await effect.update({ "system.start.value": start });
  }
  return { status: "done" };
}

/* ---------------------------------------- Actors ---------------------------------------- */

async function healActor(actor: ActorDoc, operation: Operation, step: OperationStep): Promise<StepOutcome> {
  const key = keyOf(operation, step);
  if (hasReceipt(actor, key)) return { status: "done" };
  const amount = intParam(step, "amount");
  const hp = (actor.system as { attributes?: { hp?: { value?: unknown; max?: unknown } } }).attributes?.hp;
  if (!hp) return { status: "failed", error: "no-hit-points" };
  const dying = actor.getCondition?.("dying")?.value ?? 0;
  // Healing a dying creature has its own rules; the system's tools handle those, not the module.
  if (num(hp.value) <= 0 || dying > 0) return { status: "failed", error: "patient-dying" };
  const next = Math.min(num(hp.max), num(hp.value) + Math.max(0, amount));
  await actor.update({ "system.attributes.hp.value": next, ...receiptUpdate(key, { from: num(hp.value), to: next }) });
  return { status: "done" };
}

async function removeCondition(actor: ActorDoc, step: OperationStep): Promise<StepOutcome> {
  const slug = step.params.slug;
  if (typeof slug !== "string" || !/^[a-z-]{1,40}$/.test(slug)) return { status: "failed", error: "invalid-condition" };
  // Without the system's condition helpers nothing can be checked or removed: say so.
  if (typeof actor.hasCondition !== "function" || typeof actor.decreaseCondition !== "function") return { status: "failed", error: "unsupported" };
  // Idempotent: removing a condition that is not there changes nothing.
  if (actor.hasCondition(slug)) await actor.decreaseCondition(slug, { forceRemove: true });
  return { status: "done" };
}

async function restoreFocus(actor: ActorDoc, operation: Operation, step: OperationStep): Promise<StepOutcome> {
  const key = keyOf(operation, step);
  if (hasReceipt(actor, key)) return { status: "done" };
  const amount = intParam(step, "amount");
  const focus = (actor.system as { resources?: { focus?: { value?: unknown; max?: unknown } } }).resources?.focus;
  if (!focus || num(focus.max) <= 0) return { status: "failed", error: "no-focus-pool" };
  const next = Math.min(num(focus.max), num(focus.value) + Math.max(0, amount));
  await actor.update({ "system.resources.focus.value": next, ...receiptUpdate(key, { from: num(focus.value), to: next }) });
  return { status: "done" };
}

async function setInitiative(actor: ActorDoc, operation: Operation, step: OperationStep): Promise<StepOutcome> {
  const key = keyOf(operation, step);
  if (hasReceipt(actor, key)) return { status: "done" };
  const to = step.params.to;
  if (typeof to !== "string" || !/^[a-z0-9-]{1,60}$/.test(to)) return { status: "failed", error: "invalid-statistic" };
  const from = (actor.system as { initiative?: { statistic?: unknown } }).initiative?.statistic ?? null;
  await actor.update({ "system.initiative.statistic": to, ...receiptUpdate(key, { from, to }) });
  return { status: "done" };
}

/* ---------------------------------------- Item HP and identification ---------------------------------------- */

async function changeItemHp(item: ItemDoc, operation: Operation, step: OperationStep): Promise<StepOutcome> {
  const key = keyOf(operation, step);
  if (hasReceipt(item, key)) return { status: "done" };
  const hp = (item.system as { hp?: { value?: unknown; max?: unknown } }).hp;
  if (!hp || num(hp.max) <= 0) return { status: "failed", error: "no-hit-points" };
  if (num(hp.value) <= 0) return { status: "failed", error: "item-destroyed" };
  const amount = intParam(step, "amount"); // positive repairs, negative damages
  const next = Math.max(0, Math.min(num(hp.max), num(hp.value) + amount));
  await item.update({ "system.hp.value": next, ...receiptUpdate(key, { from: num(hp.value), to: next }) });
  return { status: "done" };
}

async function identify(item: ItemDoc): Promise<StepOutcome> {
  if (!item.setIdentificationStatus) return { status: "failed", error: "not-identifiable" };
  if (!item.isIdentified) await item.setIdentificationStatus("identified");
  return { status: "done" };
}

/* ---------------------------------------- Dispatch ---------------------------------------- */

export const executor = {
  async execute(operation: Operation, step: OperationStep, worldTime: number): Promise<StepOutcome> {
    if (!game.user.isGM) return { status: "failed", error: "not-permitted" };
    switch (step.kind) {
      case "manual":
        return { status: "failed", error: "manual" };
      case "advance-clock":
        return { status: "failed", error: "unsupported" };
      case "set-item-hp":
      case "set-identified": {
        const item = resolve<ItemDoc>(step.targetUuid);
        if (!item) return { status: "failed", error: "missing-target" };
        return step.kind === "set-item-hp" ? changeItemHp(item, operation, step) : identify(item);
      }
      default: {
        const actor = resolve<ActorDoc>(step.targetUuid);
        if (!actor || !actor.items) return { status: "failed", error: "missing-target" };
        switch (step.kind) {
          case "set-actor-hp":
            return healActor(actor, operation, step);
          case "remove-condition":
            return removeCondition(actor, step);
          case "set-focus":
            return restoreFocus(actor, operation, step);
          // SF2e pays in credits (credsticks and UPBs; adapters/credits.ts). Amounts are the same
          // copper-equivalents in both systems (domain/money.ts).
          case "add-coins":
            return currency() === "credits"
              ? addCredits(actor as unknown as CreditActor, operation, step, worldTime, game.i18n.localize("PF2EAM.Money.credstick"))
              : addCoins(actor, operation, step, worldTime);
          case "remove-coins":
            return currency() === "credits" ? removeCredits(actor as unknown as CreditActor, operation, step, worldTime) : removeCoins(actor, operation, step, worldTime);
          case "create-item":
            return createItem(actor, operation, step, worldTime);
          case "remove-item":
            return removeItem(actor, operation, step, worldTime);
          case "apply-effect":
            return applyEffect(actor, operation, step);
          case "set-initiative-statistic":
            return setInitiative(actor, operation, step);
        }
      }
    }
    return { status: "failed", error: "unsupported" };
  },
};
