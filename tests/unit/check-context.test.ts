import { describe, expect, it } from "vitest";
import { checkContext } from "../../src/adapters/check-requests.ts";

/**
 * Each system keeps a roll's check context in its own flag scope: pf2e under flags.pf2e, sf2e 1.7.2
 * under flags.sf2e (observed in a running SF2e world, docs/MANUAL-QA.md Run 11).
 */
describe("checkContext", () => {
  const context = { type: "perception-check", options: ["pf2eam:request:abc"], dc: { value: 15 } };

  it("reads the world's own system scope", () => {
    expect(checkContext({ flags: { pf2e: { context } } }, "pf2e")).toEqual(context);
    expect(checkContext({ flags: { sf2e: { context } } }, "sf2e")).toEqual(context);
  });

  it("does not read the other system's scope", () => {
    expect(checkContext({ flags: { pf2e: { context } } }, "sf2e")).toBeUndefined();
    expect(checkContext({ flags: { sf2e: { context } } }, "pf2e")).toBeUndefined();
    expect(checkContext({}, "sf2e")).toBeUndefined();
    expect(checkContext(null, "pf2e")).toBeUndefined();
  });
});
