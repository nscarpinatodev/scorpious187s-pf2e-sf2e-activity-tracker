import { describe, expect, it } from "vitest";
import { CINEMATIC_MIN_SECONDS, longEnoughForCinematic } from "../../src/adapters/time-skip.ts";

/** The rule for when Calendaria's cinematic plays. Calendaria itself is covered by manual QA. */
describe("longEnoughForCinematic", () => {
  it("plays the cinematic only for moves longer than 10 minutes", () => {
    expect(CINEMATIC_MIN_SECONDS).toBe(600);
    expect(longEnoughForCinematic(60)).toBe(false);
    expect(longEnoughForCinematic(600)).toBe(false);
    expect(longEnoughForCinematic(601)).toBe(true);
    expect(longEnoughForCinematic(3600)).toBe(true);
    expect(longEnoughForCinematic(86_400)).toBe(true);
  });
});
