import { afterEach, describe, expect, it, vi } from "vitest";
import { CINEMATIC_MIN_SECONDS, cinematicLengthMs, cinematicPanelMs, DEFAULT_PANEL_MS, longEnoughForCinematic } from "../../src/adapters/time-skip.ts";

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

/** How long the work sounds last: Calendaria's own cinematic timing (its settings are a MOCK here). */
describe("cinematic length, from Calendaria's settings", () => {
  afterEach(() => vi.unstubAllGlobals());

  const withSettings = (values: Record<string, unknown> | null) =>
    vi.stubGlobal("game", {
      settings: {
        get: (module: string, key: string) => {
          if (module !== "calendaria" || values === null) throw new Error("not registered");
          return values[key];
        },
      },
    });

  it("follows the panel duration and end hold", () => {
    withSettings({ cinematicPanelDuration: 2500, cinematicEndHold: 1000 });
    expect(cinematicPanelMs()).toBe(2500);
    // max(1000, keyframes × panel) + end hold, as Calendaria 1.4.11 plays it.
    expect(cinematicLengthMs(2)).toBe(6000);
    expect(cinematicLengthMs(0)).toBe(2000);
  });

  it("clamps values to Calendaria's own limits and falls back without Calendaria", () => {
    withSettings({ cinematicPanelDuration: 99_999, cinematicEndHold: -5 });
    expect(cinematicPanelMs()).toBe(6000);
    expect(cinematicLengthMs(1)).toBe(6000);
    withSettings(null);
    expect(cinematicPanelMs()).toBe(DEFAULT_PANEL_MS);
    expect(cinematicLengthMs(1)).toBe(DEFAULT_PANEL_MS);
  });
});
