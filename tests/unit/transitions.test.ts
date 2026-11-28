import { describe, expect, it } from "vitest";
import { allowedTransitions, assertTransition, canTransition, isOccupying, isTerminal } from "../../src/domain/transitions.ts";
import { ASSIGNMENT_STATUSES, DomainError } from "../../src/domain/types.ts";

describe("assignment status machine", () => {
  it("follows the specified forward path", () => {
    const path = ["proposed", "scheduled", "active", "due", "resolving", "resolved"] as const;
    for (let i = 0; i < path.length - 1; i++) {
      expect(canTransition(path[i]!, path[i + 1]!)).toBe(true);
    }
  });

  it("lets a track-only assignment be finished or cancelled directly from active", () => {
    expect(canTransition("active", "resolved")).toBe(true);
    expect(canTransition("active", "cancelled")).toBe(true);
  });

  it("supports pause and resume", () => {
    expect(canTransition("active", "paused")).toBe(true);
    expect(canTransition("paused", "active")).toBe(true);
  });

  it("has no exits from terminal states", () => {
    for (const status of ["resolved", "cancelled"] as const) {
      expect(isTerminal(status)).toBe(true);
      expect(allowedTransitions(status)).toEqual([]);
      for (const to of ASSIGNMENT_STATUSES) expect(canTransition(status, to)).toBe(false);
    }
  });

  it("never treats an unresolved due task as resolved by itself", () => {
    // A due task must pass through resolving or a GM ruling; there is no due → resolved shortcut.
    expect(canTransition("due", "resolved")).toBe(false);
  });

  it("rejects invalid transitions with a typed error", () => {
    expect(() => assertTransition("resolved", "active")).toThrowError(DomainError);
    expect(() => assertTransition("paused", "resolved")).toThrowError(/Cannot change status/);
  });

  it("treats partial failure as still occupying the actor", () => {
    expect(isOccupying("failed-partial")).toBe(true);
    expect(isOccupying("needs-adjudication")).toBe(true);
    expect(isOccupying("cancelled")).toBe(false);
    expect(isOccupying("proposed")).toBe(false);
  });
});
