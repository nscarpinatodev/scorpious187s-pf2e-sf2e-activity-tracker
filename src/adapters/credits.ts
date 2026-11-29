import type { StepOutcome } from "../app/controller.ts";
import { MODULE_ID } from "../constants.ts";
import { toCredits } from "../domain/money.ts";
import type { Operation, OperationStep } from "../domain/types.ts";

/**
 * Paying and charging credits in SF2e.
 *
 * Verified against SF2e 1.7.2 (`systems/sf2e/sf2e.mjs`, `ActorInventory#addCurrency` and
 * `#removeCurrency`, `TreasurePF2e#unit` and `#prepareBaseData`, and the default credstick and UPB
 * documents the inventory creates):
 *  - Credits are held on CREDSTICKS: treasure items with `system.category` "credstick". A credstick
 *    always has quantity 1, and the credits it holds are its price, stored as `system.price.value.sp`
 *    (one credit is valued like one silver piece). After data preparation `system.price.value` is a
 *    coins object whose `credits` is that number.
 *  - UPBs are treasure items with `system.slug` "upb"; the count is `system.quantity`. SF2e values a
 *    UPB like a credit, and its rules let UPBs stand in for credits in many places.
 *  - The system adds credits to the first credstick it finds, or creates a credstick.
 *
 * The module does the same, but writes its own updates so that every change carries its receipt in
 * the same document update (see executors.ts): `addCurrency`/`removeCurrency` cannot carry one, and
 * calling them twice after an interruption would pay twice.
 *
 * Paying takes credits from credsticks first and then UPBs. A credstick or UPB stack that is spent
 * down to nothing is left at 0, not deleted: a deletion cannot carry a receipt. PF2e coins on an
 * SF2e character are not used.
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

export type CreditActor = Doc & {
  items: { contents: Doc[] };
  createEmbeddedDocuments(type: "Item", data: Record<string, unknown>[]): Promise<unknown>;
  updateEmbeddedDocuments(type: "Item", updates: Record<string, unknown>[]): Promise<unknown>;
};

/** Where credits are held: a credstick's balance, or a stack of UPBs. */
export interface CreditHolding {
  id: string;
  kind: "credstick" | "upb";
  credits: number;
}

function whole(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

/** The credits a credstick holds (SF2e 1.7.2 data paths; see above). */
function credstickBalance(item: Doc): number {
  const value = (item.system as { price?: { value?: Record<string, unknown> } }).price?.value ?? {};
  if (typeof value.credits === "number") return whole(value.credits);
  // Unprepared data: the price in copper-equivalents, rounded up to credits as the system does.
  const copper = whole(value.pp) * 1000 + whole(value.gp) * 100 + whole(value.sp) * 10 + whole(value.cp);
  return Math.ceil(copper / 10);
}

/** The actor's credsticks, then UPB stacks, in inventory order. */
export function creditHoldings(items: readonly Doc[]): CreditHolding[] {
  const holdings: CreditHolding[] = [];
  for (const item of items) {
    if (item.type !== "treasure") continue;
    const system = item.system as { category?: unknown; slug?: unknown; quantity?: unknown };
    if (system.category === "credstick") holdings.push({ id: item.id, kind: "credstick", credits: credstickBalance(item) });
  }
  for (const item of items) {
    if (item.type !== "treasure") continue;
    const system = item.system as { category?: unknown; slug?: unknown; quantity?: unknown };
    if (system.slug === "upb" && system.category !== "credstick") holdings.push({ id: item.id, kind: "upb", credits: whole(system.quantity) });
  }
  return holdings;
}

/**
 * How much to take from each holding to pay `credits`: credsticks first, then UPBs, in order. Null
 * when the holdings cannot cover it. Pure; exported for tests.
 */
export function planCreditPayment(holdings: readonly CreditHolding[], credits: number): { id: string; kind: CreditHolding["kind"]; take: number; left: number }[] | null {
  if (!Number.isSafeInteger(credits) || credits < 0) return null;
  const total = holdings.reduce((sum, h) => sum + h.credits, 0);
  if (credits > total) return null;
  const plan: { id: string; kind: CreditHolding["kind"]; take: number; left: number }[] = [];
  let remaining = credits;
  for (const holding of holdings) {
    if (remaining <= 0) break;
    const take = Math.min(holding.credits, remaining);
    if (take <= 0) continue;
    plan.push({ id: holding.id, kind: holding.kind, take, left: holding.credits - take });
    remaining -= take;
  }
  return plan;
}

function receiptKey(operation: Operation, step: OperationStep): string {
  return `${operation.id}-${step.id}`;
}

function hasReceipt(doc: Doc, key: string): boolean {
  const receipts = doc.flags?.[MODULE_ID]?.receipts;
  return typeof receipts === "object" && receipts !== null && Object.hasOwn(receipts, key);
}

/** The price data a credstick holding `credits` is written with. */
function credstickPrice(credits: number): Record<string, number> {
  return { pp: 0, gp: 0, sp: credits, cp: 0 };
}

function creditsParam(step: OperationStep): number | null {
  const copper = step.params.copper;
  return typeof copper === "number" ? toCredits(copper) : null;
}

export async function addCredits(actor: CreditActor, operation: Operation, step: OperationStep, at: number, credstickName: string): Promise<StepOutcome> {
  const credits = creditsParam(step);
  if (credits === null) return { status: "failed", error: "not-whole-credits" };
  if (credits === 0) return { status: "done" };
  const key = receiptKey(operation, step);
  if (actor.items.contents.some((item) => hasReceipt(item, key))) return { status: "done" };
  const stick = creditHoldings(actor.items.contents).find((h) => h.kind === "credstick");
  if (stick) {
    await actor.updateEmbeddedDocuments("Item", [{ _id: stick.id, "system.price.value": credstickPrice(stick.credits + credits), [`flags.${MODULE_ID}.receipts.${key}`]: at }]);
    return { status: "done" };
  }
  // No credstick yet: create one, as the system's own inventory does (its default credstick).
  await actor.createEmbeddedDocuments("Item", [
    {
      name: credstickName,
      type: "treasure",
      img: "icons/sundries/gaming/playing-cards-grey.webp",
      system: { slug: "credstick", category: "credstick", quantity: 1, bulk: { value: 0 }, price: { value: credstickPrice(credits) } },
      flags: { [MODULE_ID]: { receipts: { [key]: at } } },
    },
  ]);
  return { status: "done" };
}

export async function removeCredits(actor: CreditActor, operation: Operation, step: OperationStep, at: number): Promise<StepOutcome> {
  const credits = creditsParam(step);
  if (credits === null) return { status: "failed", error: "not-whole-credits" };
  if (credits === 0) return { status: "done" };
  const key = receiptKey(operation, step);
  if (actor.items.contents.some((item) => hasReceipt(item, key))) return { status: "done" };
  const plan = planCreditPayment(creditHoldings(actor.items.contents), credits);
  if (!plan) return { status: "failed", error: "insufficient-funds" };
  const updates = plan.map((p) => (p.kind === "credstick" ? { _id: p.id, "system.price.value": credstickPrice(p.left) } : { _id: p.id, "system.quantity": p.left }));
  // Every reduction and the receipt in one database operation.
  Object.assign(updates[0]!, { [`flags.${MODULE_ID}.receipts.${key}`]: at });
  await actor.updateEmbeddedDocuments("Item", updates);
  return { status: "done" };
}
