import { afterEach, describe, expect, it, vi } from "vitest";
import { PrivateNotesStore, WorldStateStore, type StateIO } from "../../src/adapters/storage.ts";
import { ActivityController, type ControllerPorts, type ResultCard, type StepOutcome } from "../../src/app/controller.ts";
import { createEmptyState, loadState } from "../../src/domain/migrations.ts";
import { recordDaysLived, setStandard } from "../../src/domain/living.ts";
import { formatMoney, moneyFields, moneyFromFields, purse, setCurrency, toCredits } from "../../src/domain/money.ts";
import type { Operation, OperationStep, WorldState } from "../../src/domain/types.ts";
import { chargeDays, livingCost } from "../../src/rules/cost-of-living.ts";
import { canRetry, newJob, retryJob, accrueDays } from "../../src/rules/earn-income.ts";
import { DOWNTIME_PLANNERS, sf2eEarnIncome, SF2E_PLANNERS } from "../../src/rules/downtime-planners.ts";
import { PlannerRegistry, type ActorReading, type PlanInput } from "../../src/rules/planners.ts";
import { exampleTemplatesFor, SF2E_EXAMPLE_PROJECT_TEMPLATES } from "../../src/rules/project-templates.ts";
import { INCOME_BY_TASK_LEVEL, incomeFor, SF2E_INCOME_BY_TASK_LEVEL } from "../../src/rules/tables.ts";
import { validateTemplate } from "../../src/domain/projects.ts";
import { actor, contextFactory, GM_USER, idFactory, KYRA, makeRegistry, PARTY_A, roster, VALEROS } from "../fixtures/helpers.ts";

/*
 * Starfinder credits, SF2e Earn Income, average progress, cost of living and downtime events.
 * Pure rules and domain functions, and the controller with a fake for every Foundry port (MOCKS:
 * they prove ordering and amounts given those ports, not the Foundry adapters).
 */

afterEach(() => setCurrency("coins"));

describe("money in each system's own currency", () => {
  it("writes coins in PF2e and credits in SF2e", () => {
    expect(formatMoney(1234)).toBe("12 gp 3 sp 4 cp");
    expect(formatMoney(0)).toBe("0 cp");
    setCurrency("credits");
    expect(formatMoney(10)).toBe("1 credit");
    expect(formatMoney(13000)).toBe("1,300 credits");
    expect(formatMoney(0)).toBe("0 credits");
    expect(purse()).toBe("credits");
  });

  it("reads and writes form fields in the world's units", () => {
    expect(moneyFields(1234)).toEqual({ gp: 12, sp: 3, cp: 4 });
    expect(moneyFromFields({ gp: "2", sp: 1, cp: "x" })).toBe(210);
    setCurrency("credits");
    expect(moneyFields(1500)).toEqual({ credits: 150 });
    expect(moneyFromFields({ credits: "150", gp: 9 })).toBe(1500);
    expect(toCredits(1500)).toBe(150);
    expect(toCredits(15)).toBeNull();
  });
});

describe("SF2e Income Earned table (Starfinder Player Core pg. 186)", () => {
  it("is SF2e's own table in credits, not PF2e's in other units", () => {
    const credits = (row: number, rank: 1 | 2 | 3 | 4, outcome: "failure" | "success" = "success") => incomeFor(row, rank, outcome, "sf2e") / 10;
    expect(SF2E_INCOME_BY_TASK_LEVEL).toHaveLength(22);
    expect(credits(0, 1)).toBe(1);
    expect(credits(0, 1, "failure")).toBe(1);
    expect(credits(3, 1, "failure")).toBe(1);
    expect(credits(4, 1)).toBe(7);
    expect(credits(4, 2)).toBe(8);
    expect(credits(13, 3)).toBe(150);
    expect(credits(16, 4)).toBe(400);
    expect(credits(20, 4)).toBe(2000);
    expect(credits(21, 4)).toBe(3000);
    expect(() => incomeFor(21, 1, "failure", "sf2e")).toThrow(RangeError);
    // Where the books differ: PF2e pays 5 cp at task level 0, SF2e 1 credit.
    expect(INCOME_BY_TASK_LEVEL[0]!.trained).toBe(5);
    expect(SF2E_INCOME_BY_TASK_LEVEL[0]!.trained).toBe(10);
  });

  it("pays an SF2e Earn Income job in credits, and never looks for a PF2e feat", () => {
    setCurrency("credits");
    const reading: ActorReading = {
      uuid: KYRA,
      name: "Kyra",
      type: "character",
      level: 5,
      hp: null,
      dying: 0,
      wounded: 0,
      focus: null,
      skills: { piloting: { rank: 2, label: "Piloting" } },
      feats: ["experienced-professional"],
      items: [],
      conModifier: 1,
      traits: [],
    };
    const input = {
      assignment: { id: "A000000000000001", actorUuid: KYRA, activityId: "sf2e.earn-income", inputs: { taskLevel: 5, retryAfter: 7 }, targetUuids: [], daysWorked: 0, job: {} },
      actor: reading,
      targets: [],
      method: "manual",
      degree: 1,
      check: { statistic: "piloting", dc: 20, total: 15, natural: 8, degree: 1, secret: false },
      secret: false,
      worldTime: 0,
      dice: {},
      handledElsewhere: [],
    } as unknown as PlanInput;
    expect(sf2eEarnIncome.activityIds).toEqual(["sf2e.earn-income"]);
    const plan = sf2eEarnIncome.plan(input);
    expect(plan.outcome.summary).toBe("Failure: 2 credits per day of work.");
    expect(plan.job).toMatchObject({ table: "sf2e", dailyCopper: 20, retryAfter: 7, daysSinceCheck: 0 });
    // Experienced Professional is a PF2e feat; SF2e's feats were not audited.
    expect(plan.gmDecisions.join(" ")).not.toMatch(/Experienced Professional/);
    expect(plan.gmDecisions.join(" ")).toMatch(/tried again after 7 more days/);
    expect(SF2E_PLANNERS.map((p) => p.activityIds[0])).toEqual(["sf2e.earn-income"]);
    expect(DOWNTIME_PLANNERS.flatMap((p) => p.activityIds).every((id) => id.startsWith("pf2e."))).toBe(true);
  });
});

describe("average progress (GM Core: retry a failed check after a week or a month)", () => {
  it("offers a retry only after a failure, once enough days have passed", () => {
    const failed = newJob({ taskLevel: 1, rank: 1, degree: 1, table: "sf2e", retryAfter: 7 });
    expect(canRetry(failed)).toBe(false);
    expect(canRetry(accrueDays(failed, 6))).toBe(false);
    const due = accrueDays(failed, 7);
    expect(canRetry(due)).toBe(true);
    // Never after a success, never without the option, never on a lost job.
    expect(canRetry(accrueDays(newJob({ taskLevel: 1, rank: 1, degree: 2, retryAfter: 7 }), 30))).toBe(false);
    expect(canRetry(accrueDays(newJob({ taskLevel: 1, rank: 1, degree: 1 }), 30))).toBe(false);
    expect(canRetry(newJob({ taskLevel: 1, rank: 1, degree: 0, retryAfter: 7 }))).toBe(false);
  });

  it("sets a new rate from the retry and keeps what was earned", () => {
    const due = accrueDays(newJob({ taskLevel: 4, rank: 1, degree: 1, table: "sf2e", retryAfter: 30 }), 30);
    expect(due.accruedCopper).toBe(30 * 10);
    const retried = retryJob(due, { degree: 2, rank: 1 });
    expect(retried).toMatchObject({ degree: 2, dailyCopper: 70, accruedCopper: 300, daysSinceCheck: 0, ended: false, table: "sf2e" });
    expect(canRetry(retried)).toBe(false);
    expect(retryJob(due, { degree: 0, rank: 1 })).toMatchObject({ ended: true, dailyCopper: 0, accruedCopper: 300 });
    expect(() => retryJob(newJob({ taskLevel: 4, rank: 1, degree: 1, retryAfter: 7 }), { degree: 2, rank: 1 })).toThrow(expect.objectContaining({ code: "not-due" }));
  });
});

describe("cost of living tables", () => {
  it("uses each system's own GM Core table", () => {
    expect(livingCost("pf2e", "subsistence")).toEqual({ week: 40, month: 200, year: 2400 });
    expect(livingCost("pf2e", "comfortable")).toEqual({ week: 100, month: 400, year: 5200 });
    expect(livingCost("pf2e", "extravagant")).toEqual({ week: 10000, month: 43000, year: 520000 });
    expect(livingCost("sf2e", "subsistence")).toEqual({ week: 0, month: 0, year: 0 });
    expect(livingCost("sf2e", "comfortable")).toEqual({ week: 100, month: 400, year: 4000 });
    expect(livingCost("sf2e", "fine")).toEqual({ week: 3000, month: 13000, year: 160000 });
  });

  it("charges a seventh of the week per day, in whole units, carrying the rest", () => {
    // SF2e Comfortable: 10 credits a week (unit 10).
    expect(chargeDays(100, 1, 0, 10)).toEqual({ charge: 10, carry: 3 });
    expect(chargeDays(100, 7, 0, 10)).toEqual({ charge: 100, carry: 0 });
    let carry = 0;
    let total = 0;
    for (let day = 0; day < 7; day++) {
      const r = chargeDays(100, 1, carry, 10);
      total += r.charge;
      carry = r.carry;
    }
    expect({ total, carry }).toEqual({ total: 100, carry: 0 });
    // PF2e Subsistence: 4 sp a week, in copper.
    expect(chargeDays(40, 3, 0, 1)).toEqual({ charge: 17, carry: 1 });
    expect(chargeDays(0, 30, 0, 10)).toEqual({ charge: 0, carry: 0 });
    expect(() => chargeDays(15, 1, 0, 10)).toThrow(RangeError);
  });
});

describe("days lived: cost of living and downtime events in world state", () => {
  const base = (lived: { actorUuid: string; days: number; freeDays: number }[], eventsEvery = 0) => ({
    rosterKey: PARTY_A,
    lived,
    weekly: (s: "subsistence" | "comfortable" | "fine" | "extravagant") => livingCost("sf2e", s).week,
    unit: 10,
    chargeDays,
    eventsEvery,
    label: "Work days",
  });

  it("charges each tracked character once, with an operation, and leaves untracked ones alone", () => {
    setCurrency("credits");
    const ctx = contextFactory();
    let state = setStandard(createEmptyState(), { actorUuid: KYRA, standard: "fine" }, ctx.next()).state;
    const result = recordDaysLived(state, base([{ actorUuid: KYRA, days: 7, freeDays: 0 }, { actorUuid: VALEROS, days: 7, freeDays: 0 }]), ctx.next());
    expect(result.charges).toHaveLength(1);
    expect(result.charges[0]).toMatchObject({ actorUuid: KYRA, standard: "fine", days: 7, copper: 3000 });
    const op = result.state.operations[result.charges[0]!.operationId]!;
    expect(op).toMatchObject({ kind: "cost-of-living", status: "applying" });
    expect(op.steps).toEqual([expect.objectContaining({ kind: "remove-coins", targetUuid: KYRA, params: { copper: 3000, reason: "cost-of-living" }, label: "Remove 300 credits for 7 days of living (fine)." })]);
    state = result.state;
    expect(state.living[VALEROS]).toBeUndefined();
    expect(state.history.at(-1)).toMatchObject({ kind: "living-charged" });
  });

  it("charges nothing for days spent on Subsist, and carries part-days over", () => {
    const ctx = contextFactory();
    const state = setStandard(createEmptyState(), { actorUuid: KYRA, standard: "comfortable" }, ctx.next()).state;
    const first = recordDaysLived(state, base([{ actorUuid: KYRA, days: 3, freeDays: 2 }]), ctx.next());
    expect(first.charges[0]).toMatchObject({ days: 1, copper: 10 });
    expect(first.state.living[KYRA]).toMatchObject({ carry: 3 });
    const all = recordDaysLived(first.state, base([{ actorUuid: KYRA, days: 4, freeDays: 4 }]), ctx.next());
    expect(all.charges).toEqual([]);
  });

  it("counts days towards downtime events for every character, tracked or not", () => {
    const ctx = contextFactory();
    const first = recordDaysLived(createEmptyState(), base([{ actorUuid: KYRA, days: 10, freeDays: 0 }], 7), ctx.next());
    expect(first.events).toEqual([{ actorUuid: KYRA, count: 1 }]);
    expect(first.state.living[KYRA]).toEqual({ standard: null, carry: 0, eventDays: 3 });
    const second = recordDaysLived(first.state, base([{ actorUuid: KYRA, days: 18, freeDays: 0 }], 7), ctx.next());
    expect(second.events).toEqual([{ actorUuid: KYRA, count: 3 }]);
    expect(second.state.living[KYRA]!.eventDays).toBe(0);
    // Events off and nobody tracked: nothing is written at all.
    expect(recordDaysLived(createEmptyState(), base([{ actorUuid: KYRA, days: 10, freeDays: 0 }]), ctx.next()).changed).toBe(false);
  });

  it("is not applied twice for one operation", () => {
    const ctx = contextFactory();
    const state = setStandard(createEmptyState(), { actorUuid: KYRA, standard: "fine" }, ctx.next()).state;
    const once = ctx.next();
    const first = recordDaysLived(state, base([{ actorUuid: KYRA, days: 7, freeDays: 0 }]), once);
    const replay = recordDaysLived(first.state, base([{ actorUuid: KYRA, days: 7, freeDays: 0 }]), once);
    expect(replay.changed).toBe(false);
    expect(replay.charges).toEqual([]);
  });

  it("survives a save and load, and upgrades schema 5 state with no living records", () => {
    const ctx = contextFactory();
    const state = setStandard(createEmptyState(), { actorUuid: KYRA, standard: "extravagant" }, ctx.next()).state;
    expect(loadState(JSON.parse(JSON.stringify(state))).state.living[KYRA]).toEqual({ standard: "extravagant", carry: 0, eventDays: 0 });
    const old = JSON.parse(JSON.stringify(createEmptyState())) as Record<string, unknown>;
    delete old.living;
    old.schemaVersion = 5;
    const loaded = loadState(old);
    expect(loaded.status).toBe("migrated");
    expect(loaded.state.living).toEqual({});
    const bad = { ...JSON.parse(JSON.stringify(state)), living: { [KYRA]: { standard: "lavish", carry: 0, eventDays: 0 } } };
    expect(loadState(bad).status).toBe("corrupt");
  });
});

describe("SF2e example project templates (investments)", () => {
  it("are valid templates in credits with SF2e skills, and pay no interest", () => {
    expect(exampleTemplatesFor("sf2e")).toBe(SF2E_EXAMPLE_PROJECT_TEMPLATES);
    expect(exampleTemplatesFor("pf2e")).not.toBe(SF2E_EXAMPLE_PROJECT_TEMPLATES);
    for (const template of SF2E_EXAMPLE_PROJECT_TEMPLATES) {
      expect(validateTemplate(structuredClone(template)).ok, template.name).toBe(true);
      for (const phase of template.phases) {
        for (const m of phase.materials) if (m.type === "currency") expect(m.copper % 10).toBe(0);
        // Investments change the setting (Starfinder GM Core pg. 49): notes, not credits.
        expect(phase.rewards.every((r) => r.type === "note")).toBe(true);
        expect(phase.requirements.every((r) => r.type !== "item")).toBe(true);
      }
    }
    expect(SF2E_EXAMPLE_PROJECT_TEMPLATES.some((t) => t.phases.some((p) => p.skills.includes("piloting") || p.skills.includes("computers")))).toBe(true);
  });
});

/* ---------------------------------------- Controller ---------------------------------------- */

function makeRig(overrides: Partial<ControllerPorts> = {}) {
  let stored: unknown = {};
  const time = 10_000;
  const user = { id: GM_USER, isGM: true, isActiveGM: true };
  const io: StateIO = {
    read: () => structuredClone(stored),
    write: async (value: WorldState) => {
      stored = JSON.parse(JSON.stringify(value));
    },
    canWrite: () => true,
    readBackups: () => [],
    writeBackups: async () => undefined,
  };
  const planners = new PlannerRegistry();
  for (const planner of DOWNTIME_PLANNERS) planners.register(planner);
  const executed: OperationStep[] = [];
  let outcome: StepOutcome = { status: "done" };
  const executor = {
    execute: vi.fn(async (_operation: Operation, step: OperationStep): Promise<StepOutcome> => {
      executed.push(structuredClone(step));
      return outcome;
    }),
  };
  const cards: ResultCard[] = [];
  const draws: { actorUuid: string; tableUuid: string; label: string }[] = [];
  const ports: ControllerPorts = {
    store: new WorldStateStore(io),
    notes: new PrivateNotesStore({ read: () => ({}), write: async () => undefined }),
    registry: makeRegistry("pf2e"),
    planners,
    user: () => user,
    worldTime: () => time,
    newId: idFactory("L"),
    rosters: () => [roster(PARTY_A, "Party A", [actor(KYRA, "Kyra"), actor(VALEROS, "Valeros")])],
    proposals: () => [],
    writeProposal: async () => undefined,
    clearProposal: async () => undefined,
    userOwnsActor: () => true,
    autoAccept: () => false,
    readings: { actor: () => null, item: () => null },
    executor,
    cards: { post: async (card) => void cards.push(structuredClone(card)) },
    activityLabel: (id) => id,
    systemId: () => "pf2e",
    events: {
      settings: () => ({ tableUuid: "RollTable.EVENTS0000000001", every: 7 }),
      draw: async (actorUuid, tableUuid, label) => {
        draws.push({ actorUuid, tableUuid, label });
        return true;
      },
    },
    ...overrides,
  };
  return {
    controller: new ActivityController(ports),
    state: (): WorldState => loadState(structuredClone(stored)).state,
    executed,
    cards,
    draws,
    fail: (o: StepOutcome) => (outcome = o),
  };
}

describe("controller: days passing charge living costs and draw events", () => {
  it("charges after the days' work, posts a card, and draws the events that are due", async () => {
    const rig = makeRig();
    const gm = rig.controller;
    await gm.setLivingStandard(KYRA, "comfortable");
    await gm.spendDowntime(PARTY_A, 7, false);
    expect(rig.executed.filter((s) => s.kind === "remove-coins").map((s) => [s.targetUuid, s.params.copper])).toEqual([[KYRA, 100]]);
    expect(rig.cards.at(-1)).toMatchObject({ actorUuid: KYRA, title: "living", lines: ["living:comfortable: 1 gp for 7 days.", "✓ Remove 1 gp for 7 days of living (comfortable)."] });
    // One event a week, for each character in the party.
    expect(rig.draws.map((d) => d.actorUuid).sort()).toEqual([KYRA, VALEROS].sort());
    await gm.spendDowntime(PARTY_A, 3, false);
    expect(rig.draws).toHaveLength(2);
  });

  it("leaves a charge the character cannot pay for the GM to settle", async () => {
    const rig = makeRig();
    rig.fail({ status: "failed", error: "insufficient-funds" });
    await rig.controller.setLivingStandard(KYRA, "fine");
    await rig.controller.spendDowntime(PARTY_A, 7, false);
    const op = Object.values(rig.state().operations).find((o) => o.kind === "cost-of-living")!;
    expect(op.status).toBe("failed-partial");
    expect(op.steps[0]).toMatchObject({ status: "failed", error: "insufficient-funds" });
    expect(rig.cards.at(-1)!.lines.at(-1)).toMatch(/^Not done yet, the GM is checking/);
  });

  it("does nothing extra when nobody is tracked and events are off", async () => {
    const rig = makeRig({ events: { settings: () => ({ tableUuid: null, every: 7 }), draw: async () => true } });
    await rig.controller.spendDowntime(PARTY_A, 14, false);
    expect(rig.executed).toEqual([]);
    expect(rig.draws).toEqual([]);
    expect(rig.state().living).toEqual({});
  });

  it("uses the SF2e table and credits in an SF2e world", async () => {
    setCurrency("credits");
    const rig = makeRig({ systemId: () => "sf2e", registry: makeRegistry("sf2e") });
    await rig.controller.setLivingStandard(KYRA, "fine");
    await rig.controller.spendDowntime(PARTY_A, 14, false);
    expect(rig.executed.map((s) => s.params.copper)).toEqual([6000]);
    expect(rig.cards.at(-1)!.lines[0]).toBe("living:fine: 600 credits for 14 days.");
  });
});
