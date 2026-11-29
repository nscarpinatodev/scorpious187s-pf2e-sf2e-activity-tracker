import type { Standard } from "../domain/living.ts";
import { COPPER_PER_CREDIT } from "../domain/money.ts";

/**
 * Cost of living, per system. Each system's own GM Core table; amounts are copper-equivalents
 * (domain/money.ts), so SF2e amounts are whole credits × 10.
 *
 *  - PF2e: GM Core (Remaster), "Cost of Living" (Running Downtime, pg. 44 chapter;
 *    2e.aonprd.com/Rules.aspx?ID=2621). Subsistence 4 sp a week, 2 gp a month, 24 gp a year;
 *    Comfortable 1 gp / 4 gp / 52 gp; Fine 30 gp / 130 gp / 1,600 gp; Extravagant 100 gp / 430 gp /
 *    5,200 gp. A character can Subsist for free instead.
 *  - SF2e: Starfinder GM Core pg. 49, "Cost of Living" (2e.aonsrd.com/rules/696). Subsistence costs
 *    nothing (living off the land with Subsist); Comfortable 10 credits a week, 40 a month, 400 a
 *    year; Fine 300 / 1,300 / 16,000; Extravagant 1,000 / 4,300 / 52,000.
 *
 * How the module charges it: by the downtime day, at the weekly cost divided by 7, carried over in
 * sevenths so a week always costs exactly the weekly amount and nothing is lost to rounding. That
 * is the Starfinder GM Core's own rule for short stays ("the weekly cost divided by 7"). For PF2e the
 * book points short stays at inn and meal prices instead; charging by the week's share is the
 * module's simplification, shown to the GM as such. Days spent on Subsist cost nothing, in both
 * systems. The month and year rates (slightly cheaper than weeks) are shown, not charged: the GM
 * can settle a long stay by hand. Charges are taken after the run's income is paid, as both books
 * say.
 */

export { STANDARDS, isStandard, type Standard } from "../domain/living.ts";

export interface LivingCost {
  week: number;
  month: number;
  year: number;
}

const gp = (n: number) => n * 100;
const sp = (n: number) => n * 10;
const cr = (n: number) => n * COPPER_PER_CREDIT;

const PF2E: Readonly<Record<Standard, LivingCost>> = Object.freeze({
  subsistence: { week: sp(4), month: gp(2), year: gp(24) },
  comfortable: { week: gp(1), month: gp(4), year: gp(52) },
  fine: { week: gp(30), month: gp(130), year: gp(1600) },
  extravagant: { week: gp(100), month: gp(430), year: gp(5200) },
});

const SF2E: Readonly<Record<Standard, LivingCost>> = Object.freeze({
  subsistence: { week: 0, month: 0, year: 0 },
  comfortable: { week: cr(10), month: cr(40), year: cr(400) },
  fine: { week: cr(300), month: cr(1300), year: cr(16000) },
  extravagant: { week: cr(1000), month: cr(4300), year: cr(52000) },
});

/** The cost of a standard of living in a system's own table. */
export function livingCost(systemId: string, standard: Standard): LivingCost {
  return (systemId === "sf2e" ? SF2E : PF2E)[standard];
}

/** Activities that are living off the land: a day spent on one costs nothing. */
export const SUBSIST_ACTIVITIES: ReadonlySet<string> = new Set(["pf2e.subsist", "sf2e.subsist"]);

/**
 * What `days` days cost at `weekly`, with `carry` sevenths of the currency's smallest unit owed from
 * before. Charges whole units only (1 cp, or 1 credit = `unit` 10); the rest carries over. Pure.
 */
export function chargeDays(weekly: number, days: number, carry: number, unit: number): { charge: number; carry: number } {
  if (!Number.isSafeInteger(weekly) || weekly < 0) throw new RangeError("The weekly cost must be a whole, non-negative amount.");
  if (!Number.isSafeInteger(days) || days < 0) throw new RangeError("Days must be a whole, non-negative number.");
  if (!Number.isSafeInteger(unit) || unit <= 0 || weekly % unit !== 0) throw new RangeError("The weekly cost must be whole units of the currency.");
  const start = Number.isSafeInteger(carry) && carry >= 0 && carry < 7 ? carry : 0;
  const sevenths = start + days * (weekly / unit);
  return { charge: Math.floor(sevenths / 7) * unit, carry: sevenths % 7 };
}
