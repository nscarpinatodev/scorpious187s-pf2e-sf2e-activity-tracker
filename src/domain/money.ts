/**
 * Money, per system. Pure.
 *
 * Every amount the module stores or computes is a whole number of copper-equivalents, in both
 * systems. That keeps stored data (projects, jobs, operations) the same shape in a PF2e world and
 * an SF2e world:
 *  - `pf2e`: coins. 1 cp = 1, 1 sp = 10, 1 gp = 100 (the module never uses platinum).
 *  - `sf2e`: credits. 1 credit = 10, the value SF2e 1.7.2 itself gives a credit and a UPB
 *    (`sf2e.mjs`, the coin values table: `credits: 10, upb: 10` beside `cp: 1, sp: 10`). SF2e
 *    amounts are always whole credits, so they are always multiples of 10.
 *
 * Which one a world uses is set once at start-up from `game.system.id` (`setCurrency`). Labels,
 * card lines and inputs then read and write money in that system's own units.
 */

export const CURRENCIES = ["coins", "credits"] as const;
export type Currency = (typeof CURRENCIES)[number];

/** Copper-equivalents in one credit (SF2e 1.7.2's own value). */
export const COPPER_PER_CREDIT = 10;

let current: Currency = "coins";

/** Sets the world's currency. Called once at init: "credits" in sf2e, "coins" otherwise. */
export function setCurrency(currency: Currency): void {
  current = currency;
}

export function currency(): Currency {
  return current;
}

/** The currency a system pays in. */
export function currencyOf(systemId: string): Currency {
  return systemId === "sf2e" ? "credits" : "coins";
}

/** The smallest amount the currency can pay, in copper-equivalents: 1 cp, or 1 credit. */
export function smallestUnit(kind: Currency = current): number {
  return kind === "credits" ? COPPER_PER_CREDIT : 1;
}

function assertAmount(copper: number): void {
  if (typeof copper !== "number" || !Number.isSafeInteger(copper) || copper < 0) {
    throw new RangeError("An amount must be a whole, non-negative number.");
  }
}

function formatCoins(copper: number): string {
  const gp = Math.floor(copper / 100);
  const sp = Math.floor((copper % 100) / 10);
  const cp = copper % 10;
  const parts = [gp ? `${gp} gp` : "", sp ? `${sp} sp` : "", cp ? `${cp} cp` : ""].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : "0 cp";
}

function formatCredits(copper: number): string {
  // Whole credits always; a stray fraction (never produced by SF2e rules) is shown, not hidden.
  const credits = copper / COPPER_PER_CREDIT;
  const text = Number.isInteger(credits) ? credits.toLocaleString("en-US") : String(Math.round(credits * 10) / 10);
  return `${text} ${credits === 1 ? "credit" : "credits"}`;
}

/** An amount in the world's currency: "12 gp 3 sp" in PF2e, "120 credits" in SF2e. */
export function formatMoney(copper: number, kind: Currency = current): string {
  assertAmount(copper);
  return kind === "credits" ? formatCredits(copper) : formatCoins(copper);
}

/** What a character's money is called in sentences: "coins" in PF2e, "credits" in SF2e. */
export function purse(kind: Currency = current): string {
  return kind === "credits" ? "credits" : "coins";
}

/** Whole credits for an amount, or null when it is not a whole number of credits. */
export function toCredits(copper: number): number | null {
  return Number.isSafeInteger(copper) && copper >= 0 && copper % COPPER_PER_CREDIT === 0 ? copper / COPPER_PER_CREDIT : null;
}

export function fromCredits(credits: number): number {
  return credits * COPPER_PER_CREDIT;
}

/** Splits an amount into the fields a form shows for the currency. */
export function moneyFields(copper: number, kind: Currency = current): Record<string, number> {
  if (kind === "credits") return { credits: Math.floor(copper / COPPER_PER_CREDIT) };
  return { gp: Math.floor(copper / 100), sp: Math.floor((copper % 100) / 10), cp: copper % 10 };
}

/** The amount a form's money fields add up to. Missing or invalid fields count as 0. */
export function moneyFromFields(fields: Readonly<Record<string, unknown>>, kind: Currency = current): number {
  const n = (v: unknown): number => {
    const value = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : 0;
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  };
  if (kind === "credits") return n(fields.credits) * COPPER_PER_CREDIT;
  return n(fields.gp) * 100 + n(fields.sp) * 10 + n(fields.cp);
}

/** The field names a money input has, largest first. */
export function moneyFieldNames(kind: Currency = current): readonly string[] {
  return kind === "credits" ? ["credits"] : ["gp", "sp", "cp"];
}
