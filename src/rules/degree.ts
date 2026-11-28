import type { Degree } from "../domain/types.ts";

/**
 * Degree of success for a check whose total was entered by hand (a physical die at the table).
 *
 * When the module rolls, it uses the system's own degree of success, which also applies the
 * system's degree adjustments (feats, rule elements). This calculator does not know about those:
 * it implements only the core rule, so a hand-entered result is always labelled "manual" and the
 * GM confirms it.
 *
 * Core rule (Player Core, "Degrees of Success"): total ≥ DC + 10 is a critical success; ≥ DC a
 * success; ≤ DC − 10 a critical failure; otherwise a failure. Then a natural 20 improves the degree
 * by one step and a natural 1 worsens it by one step, without going past the ends.
 */
export function degreeOfSuccess(total: number, dc: number, natural: number | null = null): Degree {
  if (!Number.isFinite(total) || !Number.isFinite(dc)) throw new RangeError("Total and DC must be finite numbers.");
  let degree: number;
  if (total >= dc + 10) degree = 3;
  else if (total >= dc) degree = 2;
  else if (total <= dc - 10) degree = 0;
  else degree = 1;
  if (natural === 20) degree += 1;
  else if (natural === 1) degree -= 1;
  return Math.min(3, Math.max(0, degree)) as Degree;
}

export const DEGREE_KEYS: Readonly<Record<Degree, string>> = {
  0: "criticalFailure",
  1: "failure",
  2: "success",
  3: "criticalSuccess",
};
