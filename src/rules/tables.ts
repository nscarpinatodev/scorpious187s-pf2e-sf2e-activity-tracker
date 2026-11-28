/**
 * Rules tables, pinned to the PF2e system release 8.7.2 (tag `pf2e-8.7.2`, commit 42040d8b).
 *
 * The system keeps these tables in bundled internals that are not on the `game.pf2e` API
 * (`src/module/dc.ts`, `EarnIncomeDialog.REWARDS_BY_LEVEL`), so the module carries its own copy.
 * Each table names the file it was copied from. When the system is upgraded, re-check every table
 * against the new tag before changing the pin.
 *
 * All money is integer copper (1 sp = 10 cp, 1 gp = 100 cp). Nothing here uses fractional gold,
 * and nothing guesses a value outside a table: out-of-range input throws a RangeError.
 */

/** Proficiency rank: 0 untrained, 1 trained, 2 expert, 3 master, 4 legendary. */
export type Rank = 0 | 1 | 2 | 3 | 4;
/** A rank that can Earn Income or Craft. Untrained characters cannot. */
export type TrainedRank = 1 | 2 | 3 | 4;
export type Rarity = "common" | "uncommon" | "rare" | "unique";
export type DcAdjustment = "incredibly-easy" | "very-easy" | "easy" | "normal" | "hard" | "very-hard" | "incredibly-hard";

export interface IncomeRow {
  /** Daily income on a failed check. Null on row 21, which can only be reached by a critical success. */
  failure: number | null;
  trained: number;
  expert: number;
  master: number;
  legendary: number;
}

function row(failure: number | null, trained: number, expert: number, master: number, legendary: number): Readonly<IncomeRow> {
  return Object.freeze({ failure, trained, expert, master, legendary });
}

/**
 * Income Earned table, daily income in copper, indexed by task level 0..21.
 *
 * Copied from `src/scripts/macros/earn-income.ts` (`EarnIncomeDialog.REWARDS_BY_LEVEL`, lines 64-105)
 * at tag pf2e-8.7.2. It matches the Player Core table in `packs/pf2e/actions/skill/earn-income.json`.
 * The system fills a missing higher-rank value with the next lower one; the values below are that
 * expansion, written out.
 *
 * Row 21 is the book's "20 (critical success)" row. The system stores 0 cp as its failure value,
 * but the book has no failure value there, so it is null: nothing may read it.
 */
export const INCOME_BY_TASK_LEVEL: readonly Readonly<IncomeRow>[] = Object.freeze([
  row(1, 5, 5, 5, 5), // 0
  row(2, 20, 20, 20, 20), // 1
  row(4, 30, 30, 30, 30), // 2
  row(8, 50, 50, 50, 50), // 3
  row(10, 70, 80, 80, 80), // 4
  row(20, 90, 100, 100, 100), // 5
  row(30, 150, 200, 200, 200), // 6
  row(40, 200, 250, 250, 250), // 7
  row(50, 250, 300, 300, 300), // 8
  row(60, 300, 400, 400, 400), // 9
  row(70, 400, 500, 600, 600), // 10
  row(80, 500, 600, 800, 800), // 11
  row(90, 600, 800, 1000, 1000), // 12
  row(100, 700, 1000, 1500, 1500), // 13
  row(150, 800, 1500, 2000, 2000), // 14
  row(200, 1000, 2000, 2800, 2800), // 15
  row(250, 1300, 2500, 3600, 4000), // 16
  row(300, 1500, 3000, 4500, 5500), // 17
  row(400, 2000, 4500, 7000, 9000), // 18
  row(600, 3000, 6000, 10000, 13000), // 19
  row(800, 4000, 7500, 15000, 20000), // 20
  row(null, 5000, 9000, 17500, 30000), // 21 = "20 (critical success)"
]);

/** Highest row of the income table. */
export const MAX_INCOME_ROW = 21;

const RANK_COLUMNS: Readonly<Record<TrainedRank, Exclude<keyof IncomeRow, "failure">>> = {
  1: "trained",
  2: "expert",
  3: "master",
  4: "legendary",
};

/**
 * Daily income in copper for a row of the income table.
 *
 * `taskLevel` here is a table row (0..21), not a validated Earn Income task level: Craft uses the
 * same table indexed by the crafter's level, and a critical success reads one row higher.
 */
export function incomeFor(taskLevel: number, rank: TrainedRank, outcome: "failure" | "success"): number {
  if (!Number.isInteger(taskLevel) || taskLevel < 0 || taskLevel > MAX_INCOME_ROW) {
    throw new RangeError(`The income table has rows 0 to ${MAX_INCOME_ROW}; got ${taskLevel}.`);
  }
  if (!isTrainedRank(rank)) throw new RangeError("Income needs a trained, expert, master or legendary rank.");
  const entry = INCOME_BY_TASK_LEVEL[taskLevel]!;
  if (outcome === "success") return entry[RANK_COLUMNS[rank]];
  if (entry.failure === null) throw new RangeError(`Row ${taskLevel} of the income table has no failure value.`);
  return entry.failure;
}

export function isTrainedRank(value: unknown): value is TrainedRank {
  return value === 1 || value === 2 || value === 3 || value === 4;
}

/**
 * Level-based DCs for levels -1..25.
 *
 * Copied from `src/module/dc.ts` (`dcByLevel`) at tag pf2e-8.7.2.
 */
export const DC_BY_LEVEL: ReadonlyMap<number, number> = new Map([
  [-1, 13],
  [0, 14],
  [1, 15],
  [2, 16],
  [3, 18],
  [4, 19],
  [5, 20],
  [6, 22],
  [7, 23],
  [8, 24],
  [9, 26],
  [10, 27],
  [11, 28],
  [12, 30],
  [13, 31],
  [14, 32],
  [15, 34],
  [16, 35],
  [17, 36],
  [18, 38],
  [19, 39],
  [20, 40],
  [21, 42],
  [22, 44],
  [23, 46],
  [24, 48],
  [25, 50],
]);

/**
 * DC adjustments by difficulty.
 *
 * Copied from `src/module/dc.ts` (`dcAdjustments`) at tag pf2e-8.7.2.
 */
export const DC_ADJUSTMENTS: Readonly<Record<DcAdjustment, number>> = Object.freeze({
  "incredibly-easy": -10,
  "very-easy": -5,
  easy: -2,
  normal: 0,
  hard: 2,
  "very-hard": 5,
  "incredibly-hard": 10,
});

/**
 * Rarity to DC adjustment: common normal, uncommon hard, rare very hard, unique incredibly hard.
 *
 * Copied from `src/module/dc.ts` (`rarityToDCAdjustment`) at tag pf2e-8.7.2.
 */
export const RARITY_DC_ADJUSTMENT: Readonly<Record<Rarity, number>> = Object.freeze({
  common: DC_ADJUSTMENTS.normal,
  uncommon: DC_ADJUSTMENTS.hard,
  rare: DC_ADJUSTMENTS["very-hard"],
  unique: DC_ADJUSTMENTS["incredibly-hard"],
});

/**
 * Simple DCs by proficiency rank.
 *
 * Copied from `src/module/dc.ts` (`simpleDCs`) at tag pf2e-8.7.2. The Proficiency Without Level
 * variant (`simpleDCsWithoutLevel`) is not supported by the module.
 */
export const SIMPLE_DC: Readonly<Record<Rank, number>> = Object.freeze({
  0: 10,
  1: 15,
  2: 20,
  3: 30,
  4: 40,
});

export function isRarity(value: unknown): value is Rarity {
  return value === "common" || value === "uncommon" || value === "rare" || value === "unique";
}

/**
 * Level-based DC, adjusted for rarity.
 *
 * Differs from the system's `calculateDC` on purpose: the system returns 14 (the level-0 DC) for
 * any level outside -1..25, including fractions, which would silently give a wrong DC. This throws
 * a RangeError instead. The Proficiency Without Level variant is not applied; a GM using it must
 * adjust the DC by hand.
 */
export function levelBasedDC(level: number, rarity: Rarity = "common"): number {
  const dc = Number.isInteger(level) ? DC_BY_LEVEL.get(level) : undefined;
  if (dc === undefined) throw new RangeError(`Level-based DCs exist for levels -1 to 25; got ${level}.`);
  if (!isRarity(rarity)) throw new RangeError(`Unknown rarity: ${String(rarity)}.`);
  return dc + RARITY_DC_ADJUSTMENT[rarity];
}

export interface LearnASpellRow {
  costCopper: number;
  /** Typical DC; the GM sets the actual DC and raises it for uncommon or rare spells. */
  dc: number;
}

/**
 * Learning a Spell table, by spell rank 1..10. Cantrips use the rank 1 row (the book's "1st or
 * cantrip").
 *
 * Copied from the table in `packs/pf2e/actions/skill/learn-a-spell.json` (Player Core, Remaster)
 * at tag pf2e-8.7.2. Rank 10 is DC 41 as the book table says. The system's `calculateSpellDC`
 * (`src/module/dc.ts`, level-based DC of 2 × rank − 1) gives 39 for rank 10, which disagrees with
 * the book, so this table is used literally and `calculateSpellDC` is not reproduced.
 */
export const LEARN_A_SPELL: Readonly<Record<number, Readonly<LearnASpellRow>>> = Object.freeze({
  1: Object.freeze({ costCopper: 200, dc: 15 }),
  2: Object.freeze({ costCopper: 600, dc: 18 }),
  3: Object.freeze({ costCopper: 1600, dc: 20 }),
  4: Object.freeze({ costCopper: 3600, dc: 23 }),
  5: Object.freeze({ costCopper: 7000, dc: 26 }),
  6: Object.freeze({ costCopper: 14000, dc: 28 }),
  7: Object.freeze({ costCopper: 30000, dc: 31 }),
  8: Object.freeze({ costCopper: 65000, dc: 34 }),
  9: Object.freeze({ costCopper: 150000, dc: 36 }),
  10: Object.freeze({ costCopper: 700000, dc: 41 }),
});

/** The Learning a Spell row for a spell rank, or for a cantrip. */
export function learnASpellRow(spellRank: number | "cantrip"): Readonly<LearnASpellRow> {
  const rank = spellRank === "cantrip" ? 1 : spellRank;
  const entry = Number.isInteger(rank) ? LEARN_A_SPELL[rank] : undefined;
  if (!entry) throw new RangeError(`Learn a Spell covers cantrips and spell ranks 1 to 10; got ${String(spellRank)}.`);
  return entry;
}

/** Checks an amount of money: a non-negative safe integer number of copper. */
export function assertCopper(value: unknown, what = "An amount"): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${what} must be a whole, non-negative number of copper pieces.`);
  }
  return value;
}

/**
 * Copper written as gold, silver and copper ("12 gp 3 sp 4 cp"), for step labels. Never platinum,
 * matching how the system normalizes coins.
 */
export function formatCopper(copper: number): string {
  assertCopper(copper);
  const gp = Math.floor(copper / 100);
  const sp = Math.floor((copper % 100) / 10);
  const cp = copper % 10;
  const parts = [gp ? `${gp} gp` : "", sp ? `${sp} sp` : "", cp ? `${cp} cp` : ""].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : "0 cp";
}
