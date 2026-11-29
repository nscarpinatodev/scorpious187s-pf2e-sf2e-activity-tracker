import { describe, expect, it } from "vitest";
import { accrueDays, earnIncomeRate, endJob, markPaid, newJob, payoutSteps, unpaidCopper } from "../../src/rules/earn-income.ts";

const ACTOR = "Actor.abcdefghijklmnop";

describe("earnIncomeRate", () => {
  it("pays the next row up on a critical success", () => {
    expect(earnIncomeRate({ taskLevel: 5, rank: 2, degree: 3 })).toEqual({ degree: 3, rowLevel: 6, dailyCopper: 200, gmDecisions: [] });
  });

  it("pays the task level's row on a success", () => {
    expect(earnIncomeRate({ taskLevel: 5, rank: 2, degree: 2 })).toEqual({ degree: 2, rowLevel: 5, dailyCopper: 100, gmDecisions: [] });
  });

  it("pays the failure column on a failure, and flags a shortened job", () => {
    const rate = earnIncomeRate({ taskLevel: 5, rank: 2, degree: 1 });
    expect(rate.rowLevel).toBe(5);
    expect(rate.dailyCopper).toBe(20);
    expect(rate.gmDecisions).toHaveLength(1);
  });

  it("pays nothing on a critical failure and notes the character is fired", () => {
    const rate = earnIncomeRate({ taskLevel: 5, rank: 4, degree: 0 });
    expect(rate.dailyCopper).toBe(0);
    expect(rate.gmDecisions.join(" ")).toMatch(/fired/);
    expect(rate.gmDecisions.join(" ")).toMatch(/cannot continue this job/);
  });

  it("uses row 21 for a critical success at task level 20", () => {
    expect(earnIncomeRate({ taskLevel: 20, rank: 4, degree: 3 })).toMatchObject({ rowLevel: 21, dailyCopper: 30000 });
    expect(earnIncomeRate({ taskLevel: 20, rank: 1, degree: 3 })).toMatchObject({ rowLevel: 21, dailyCopper: 5000 });
  });

  it("covers task level 0", () => {
    expect(earnIncomeRate({ taskLevel: 0, rank: 1, degree: 2 }).dailyCopper).toBe(5);
    expect(earnIncomeRate({ taskLevel: 0, rank: 1, degree: 1 }).dailyCopper).toBe(1);
    expect(earnIncomeRate({ taskLevel: 0, rank: 1, degree: 3 })).toMatchObject({ rowLevel: 1, dailyCopper: 20 });
  });

  it("refuses an untrained character", () => {
    expect(() => earnIncomeRate({ taskLevel: 3, rank: 0 as never, degree: 2 })).toThrow(/untrained/);
    expect(() => earnIncomeRate({ taskLevel: 3, rank: 5 as never, degree: 2 })).toThrow(RangeError);
  });

  it("refuses task levels outside 0..20", () => {
    expect(() => earnIncomeRate({ taskLevel: -1, rank: 1, degree: 2 })).toThrow(RangeError);
    expect(() => earnIncomeRate({ taskLevel: 21, rank: 1, degree: 2 })).toThrow(RangeError);
    expect(() => earnIncomeRate({ taskLevel: 3.5, rank: 1, degree: 2 })).toThrow(RangeError);
    expect(() => earnIncomeRate({ taskLevel: 3, rank: 1, degree: 4 as never })).toThrow(RangeError);
  });

  it("turns Experienced Professional into a GM decision without changing the number", () => {
    const plain = earnIncomeRate({ taskLevel: 8, rank: 2, degree: 1 });
    const feat = earnIncomeRate({ taskLevel: 8, rank: 2, degree: 1, hasExperiencedProfessional: true });
    expect(feat.dailyCopper).toBe(plain.dailyCopper);
    expect(feat.dailyCopper).toBe(50);
    expect(feat.gmDecisions).toHaveLength(plain.gmDecisions.length + 1);
    expect(feat.gmDecisions.at(-1)).toMatch(/Lore/);
    expect(feat.gmDecisions.at(-1)).toMatch(/expert/);
    expect(feat.gmDecisions.at(-1)).toMatch(/critical failure/);
  });

  it("adds no Experienced Professional decision on a success", () => {
    expect(earnIncomeRate({ taskLevel: 8, rank: 2, degree: 2, hasExperiencedProfessional: true }).gmDecisions).toEqual([]);
  });
});

describe("Earn Income job", () => {
  it("accrues exact copper over several days without a new roll", () => {
    let job = newJob({ taskLevel: 6, rank: 1, degree: 2 });
    expect(job).toEqual({
      kind: "earn-income",
      taskLevel: 6,
      rank: 1,
      degree: 2,
      rowLevel: 6,
      dailyCopper: 150,
      accruedCopper: 0,
      paidCopper: 0,
      ended: false,
      table: "pf2e",
      retryAfter: 0,
      daysSinceCheck: 0,
    });
    job = accrueDays(job, 3);
    job = accrueDays(job, 4);
    expect(job.accruedCopper).toBe(1050);
    expect(JSON.parse(JSON.stringify(job))).toEqual(job);
  });

  it("never mutates its input", () => {
    const job = newJob({ taskLevel: 1, rank: 1, degree: 2 });
    const frozen = Object.freeze({ ...job });
    const next = accrueDays(frozen, 2);
    expect(frozen.accruedCopper).toBe(0);
    expect(next.accruedCopper).toBe(40);
  });

  it("rejects days that are not positive whole numbers", () => {
    const job = newJob({ taskLevel: 1, rank: 1, degree: 2 });
    expect(() => accrueDays(job, 0)).toThrow(RangeError);
    expect(() => accrueDays(job, -1)).toThrow(RangeError);
    expect(() => accrueDays(job, 1.5)).toThrow(RangeError);
  });

  it("stops accruing once the job ends, and a critical failure starts ended", () => {
    const fired = newJob({ taskLevel: 4, rank: 1, degree: 0 });
    expect(fired.ended).toBe(true);
    expect(accrueDays(fired, 5).accruedCopper).toBe(0);
    const ended = endJob(accrueDays(newJob({ taskLevel: 4, rank: 1, degree: 2 }), 2));
    expect(accrueDays(ended, 3).accruedCopper).toBe(140);
  });

  it("pays the balance once", () => {
    let job = accrueDays(newJob({ taskLevel: 3, rank: 1, degree: 2 }), 7);
    const first = payoutSteps(job, ACTOR, "Week 1");
    expect(first.amountCopper).toBe(350);
    expect(first.steps).toHaveLength(1);
    expect(first.steps[0]).toMatchObject({
      id: "earn-income-payout",
      kind: "add-coins",
      targetUuid: ACTOR,
      params: { copper: 350, reason: "earn-income" },
    });
    expect(first.steps[0]!.label).toMatch(/3 gp 5 sp/);
    expect(first.steps[0]!.label).toMatch(/Week 1/);

    job = markPaid(job, first.amountCopper);
    expect(payoutSteps(job, ACTOR, "Week 1")).toEqual({ steps: [], amountCopper: 0 });
    expect(() => markPaid(job, 350)).toThrow();

    job = accrueDays(job, 2);
    expect(unpaidCopper(job)).toBe(100);
    expect(payoutSteps(job, ACTOR, "").steps[0]!.params).toEqual({ copper: 100, reason: "earn-income" });
  });

  it("offers no step when nothing was earned", () => {
    expect(payoutSteps(newJob({ taskLevel: 3, rank: 1, degree: 2 }), ACTOR, "x").steps).toEqual([]);
    expect(() => payoutSteps(newJob({ taskLevel: 3, rank: 1, degree: 2 }), "not a uuid", "x")).toThrow();
  });
});
