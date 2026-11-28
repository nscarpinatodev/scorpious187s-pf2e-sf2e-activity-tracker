import { describe, expect, it } from "vitest";
import {
  DC_ADJUSTMENTS,
  DC_BY_LEVEL,
  INCOME_BY_TASK_LEVEL,
  LEARN_A_SPELL,
  RARITY_DC_ADJUSTMENT,
  SIMPLE_DC,
  formatCopper,
  incomeFor,
  learnASpellRow,
  levelBasedDC,
} from "../../src/rules/tables.ts";

// Expected values are the audit's copper columns for pf2e-8.7.2.
describe("income table", () => {
  it("has rows 0 to 21", () => {
    expect(INCOME_BY_TASK_LEVEL).toHaveLength(22);
  });

  it("matches the first, a middle, and the last rows", () => {
    expect(INCOME_BY_TASK_LEVEL[0]).toEqual({ failure: 1, trained: 5, expert: 5, master: 5, legendary: 5 });
    expect(INCOME_BY_TASK_LEVEL[10]).toEqual({ failure: 70, trained: 400, expert: 500, master: 600, legendary: 600 });
    expect(INCOME_BY_TASK_LEVEL[16]).toEqual({ failure: 250, trained: 1300, expert: 2500, master: 3600, legendary: 4000 });
    expect(INCOME_BY_TASK_LEVEL[20]).toEqual({ failure: 800, trained: 4000, expert: 7500, master: 15000, legendary: 20000 });
    expect(INCOME_BY_TASK_LEVEL[21]).toEqual({ failure: null, trained: 5000, expert: 9000, master: 17500, legendary: 30000 });
  });

  it("matches every row of the audit", () => {
    const audit = [
      [1, 5, 5, 5, 5], [2, 20, 20, 20, 20], [4, 30, 30, 30, 30], [8, 50, 50, 50, 50],
      [10, 70, 80, 80, 80], [20, 90, 100, 100, 100], [30, 150, 200, 200, 200], [40, 200, 250, 250, 250],
      [50, 250, 300, 300, 300], [60, 300, 400, 400, 400], [70, 400, 500, 600, 600], [80, 500, 600, 800, 800],
      [90, 600, 800, 1000, 1000], [100, 700, 1000, 1500, 1500], [150, 800, 1500, 2000, 2000],
      [200, 1000, 2000, 2800, 2800], [250, 1300, 2500, 3600, 4000], [300, 1500, 3000, 4500, 5500],
      [400, 2000, 4500, 7000, 9000], [600, 3000, 6000, 10000, 13000], [800, 4000, 7500, 15000, 20000],
      [null, 5000, 9000, 17500, 30000],
    ];
    audit.forEach(([failure, trained, expert, master, legendary], level) => {
      expect(INCOME_BY_TASK_LEVEL[level]).toEqual({ failure, trained, expert, master, legendary });
    });
  });

  it("is frozen", () => {
    expect(Object.isFrozen(INCOME_BY_TASK_LEVEL)).toBe(true);
    expect(Object.isFrozen(INCOME_BY_TASK_LEVEL[5])).toBe(true);
  });

  it("looks up income by row, rank and outcome", () => {
    expect(incomeFor(0, 1, "success")).toBe(5);
    expect(incomeFor(0, 1, "failure")).toBe(1);
    expect(incomeFor(7, 2, "success")).toBe(250);
    expect(incomeFor(20, 4, "success")).toBe(20000);
    expect(incomeFor(21, 4, "success")).toBe(30000);
    expect(incomeFor(20, 1, "failure")).toBe(800);
  });

  it("refuses rows and ranks outside the table", () => {
    expect(() => incomeFor(-1, 1, "success")).toThrow(RangeError);
    expect(() => incomeFor(22, 1, "success")).toThrow(RangeError);
    expect(() => incomeFor(2.5, 1, "success")).toThrow(RangeError);
    expect(() => incomeFor(5, 0 as never, "success")).toThrow(RangeError);
    expect(() => incomeFor(21, 1, "failure")).toThrow(RangeError);
  });
});

describe("level-based DCs", () => {
  it("matches the first, a middle, and the last levels", () => {
    expect(DC_BY_LEVEL.get(-1)).toBe(13);
    expect(DC_BY_LEVEL.get(0)).toBe(14);
    expect(DC_BY_LEVEL.get(9)).toBe(26);
    expect(DC_BY_LEVEL.get(20)).toBe(40);
    expect(DC_BY_LEVEL.get(25)).toBe(50);
    expect(DC_BY_LEVEL.size).toBe(27);
  });

  it("adjusts for rarity", () => {
    expect(RARITY_DC_ADJUSTMENT).toEqual({ common: 0, uncommon: 2, rare: 5, unique: 10 });
    expect(levelBasedDC(5)).toBe(20);
    expect(levelBasedDC(5, "common")).toBe(20);
    expect(levelBasedDC(5, "uncommon")).toBe(22);
    expect(levelBasedDC(5, "rare")).toBe(25);
    expect(levelBasedDC(5, "unique")).toBe(30);
  });

  it("throws outside -1..25 instead of falling back to 14", () => {
    expect(levelBasedDC(-1)).toBe(13);
    expect(levelBasedDC(25)).toBe(50);
    expect(() => levelBasedDC(-2)).toThrow(RangeError);
    expect(() => levelBasedDC(26)).toThrow(RangeError);
    expect(() => levelBasedDC(1.5)).toThrow(RangeError);
    expect(() => levelBasedDC(Number.NaN)).toThrow(RangeError);
    expect(() => levelBasedDC(3, "legendary" as never)).toThrow(RangeError);
  });

  it("has the simple DCs and the adjustments", () => {
    expect(SIMPLE_DC).toEqual({ 0: 10, 1: 15, 2: 20, 3: 30, 4: 40 });
    expect(DC_ADJUSTMENTS).toEqual({
      "incredibly-easy": -10,
      "very-easy": -5,
      easy: -2,
      normal: 0,
      hard: 2,
      "very-hard": 5,
      "incredibly-hard": 10,
    });
  });
});

describe("Learn a Spell table", () => {
  it("matches the first, a middle, and the last ranks", () => {
    expect(LEARN_A_SPELL[1]).toEqual({ costCopper: 200, dc: 15 });
    expect(LEARN_A_SPELL[5]).toEqual({ costCopper: 7000, dc: 26 });
    expect(LEARN_A_SPELL[9]).toEqual({ costCopper: 150000, dc: 36 });
    expect(LEARN_A_SPELL[10]).toEqual({ costCopper: 700000, dc: 41 });
  });

  it("uses the rank 1 row for cantrips", () => {
    expect(learnASpellRow("cantrip")).toEqual({ costCopper: 200, dc: 15 });
  });

  it("throws outside ranks 1..10", () => {
    expect(() => learnASpellRow(0)).toThrow(RangeError);
    expect(() => learnASpellRow(11)).toThrow(RangeError);
    expect(() => learnASpellRow(2.5)).toThrow(RangeError);
  });
});

describe("formatCopper", () => {
  it("writes gold, silver and copper", () => {
    expect(formatCopper(0)).toBe("0 cp");
    expect(formatCopper(1234)).toBe("12 gp 3 sp 4 cp");
    expect(formatCopper(700000)).toBe("7000 gp");
    expect(formatCopper(50)).toBe("5 sp");
    expect(() => formatCopper(-1)).toThrow(RangeError);
    expect(() => formatCopper(1.5)).toThrow(RangeError);
  });
});
