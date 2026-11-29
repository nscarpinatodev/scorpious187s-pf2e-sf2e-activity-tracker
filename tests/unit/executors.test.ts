import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COIN_SOURCES, COIN_VALUE, executor, normalize, planPayment, type Denomination } from "../../src/adapters/executors.ts";
import { MODULE_ID } from "../../src/constants.ts";
import { creditHoldings, planCreditPayment } from "../../src/adapters/credits.ts";
import { setCurrency } from "../../src/domain/money.ts";
import type { Operation, OperationStep, StepKind } from "../../src/domain/types.ts";

/**
 * Unit tests for the document executors. Everything Foundry provides (fromUuid, fromUuidSync,
 * game.user, game.items.fromCompendium, documents and their update methods) is a MOCK below. The
 * fakes apply dotted update keys the way Foundry's DataModel#updateSource does, which is enough to
 * prove the module's receipt logic; they do not prove that a real Foundry update is atomic.
 */

const DENOMS: readonly Denomination[] = ["pp", "gp", "sp", "cp"];

/* ---------------------------------------- Pure helpers ---------------------------------------- */

function valueOf(coins: Record<Denomination, number>): number {
  return DENOMS.reduce((sum, d) => sum + coins[d] * COIN_VALUE[d], 0);
}

function holdings(pp: number, gp: number, sp: number, cp: number): Record<Denomination, number> {
  return { pp, gp, sp, cp };
}

describe("COIN_SOURCES and COIN_VALUE", () => {
  it("names the four PF2e coins with compendium UUIDs and the standard exchange rates", () => {
    expect(Object.keys(COIN_SOURCES).sort()).toEqual(["cp", "gp", "pp", "sp"]);
    for (const uuid of Object.values(COIN_SOURCES)) expect(uuid).toMatch(/^Compendium\.pf2e\.equipment-srd\.Item\.[A-Za-z0-9]{16}$/);
    expect(new Set(Object.values(COIN_SOURCES)).size).toBe(4);
    expect(COIN_VALUE).toEqual({ pp: 1000, gp: 100, sp: 10, cp: 1 });
  });

  // SF2e pays in credits through its own adapter (src/adapters/credits.ts), tested below.
});

describe("normalize", () => {
  it("breaks copper into gold, silver and copper, never platinum", () => {
    expect(normalize(0)).toEqual({ pp: 0, gp: 0, sp: 0, cp: 0 });
    expect(normalize(7)).toEqual({ pp: 0, gp: 0, sp: 0, cp: 7 });
    expect(normalize(98)).toEqual({ pp: 0, gp: 0, sp: 9, cp: 8 });
    expect(normalize(1234)).toEqual({ pp: 0, gp: 12, sp: 3, cp: 4 });
    expect(normalize(100_000)).toEqual({ pp: 0, gp: 1000, sp: 0, cp: 0 });
  });

  it("keeps the value and uses at most 9 silver and 9 copper", () => {
    for (let copper = 0; copper <= 2500; copper++) {
      const coins = normalize(copper);
      expect(valueOf(coins)).toBe(copper);
      expect(coins.sp).toBeLessThan(10);
      expect(coins.cp).toBeLessThan(10);
      expect(Math.min(...Object.values(coins))).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("planPayment", () => {
  it("pays exact change without breaking anything", () => {
    expect(planPayment(holdings(0, 2, 3, 4), 234)).toEqual({ take: holdings(0, 2, 3, 4), change: holdings(0, 0, 0, 0) });
    expect(planPayment(holdings(1, 0, 0, 0), 1000)).toEqual({ take: holdings(1, 0, 0, 0), change: holdings(0, 0, 0, 0) });
    expect(planPayment(holdings(0, 5, 0, 0), 300)).toEqual({ take: holdings(0, 3, 0, 0), change: holdings(0, 0, 0, 0) });
  });

  it("spends smaller coins first", () => {
    expect(planPayment(holdings(0, 1, 10, 0), 100)).toEqual({ take: holdings(0, 0, 10, 0), change: holdings(0, 0, 0, 0) });
  });

  it("makes change by breaking one larger coin", () => {
    // 5 cp in hand, 7 cp owed: pay the 5 cp and a gold piece, get 98 cp back as 9 sp 8 cp.
    expect(planPayment(holdings(0, 1, 0, 5), 7)).toEqual({ take: holdings(0, 1, 0, 5), change: holdings(0, 0, 9, 8) });
    // Only platinum: break one, get the rest back in gold, silver and copper.
    expect(planPayment(holdings(2, 0, 0, 0), 1)).toEqual({ take: holdings(1, 0, 0, 0), change: holdings(0, 9, 9, 9) });
  });

  it("refuses when the funds are insufficient", () => {
    expect(planPayment(holdings(0, 0, 0, 0), 1)).toBeNull();
    expect(planPayment(holdings(0, 1, 2, 3), 124)).toBeNull();
    expect(planPayment(holdings(1, 1, 1, 1), 1112)).toBeNull();
  });

  it("pays nothing for a zero amount", () => {
    expect(planPayment(holdings(1, 1, 1, 1), 0)).toEqual({ take: holdings(0, 0, 0, 0), change: holdings(0, 0, 0, 0) });
  });

  it("for every small purse and every amount: never takes more than is held, never negative, and nets the exact amount", () => {
    // Plain checks in the loop (expect() per case is too slow for ~190k cases); failures are collected.
    const failures: string[] = [];
    let checked = 0;
    for (let pp = 0; pp <= 1; pp++)
      for (let gp = 0; gp <= 2; gp++)
        for (let sp = 0; sp <= 3; sp++)
          for (let cp = 0; cp <= 12; cp++) {
            const purse = holdings(pp, gp, sp, cp);
            const total = valueOf(purse);
            for (let amount = 0; amount <= total + 1; amount++) {
              const label = `${JSON.stringify(purse)} pay ${amount}`;
              const plan = planPayment(purse, amount);
              if (amount > total) {
                if (plan !== null) failures.push(`${label}: paid beyond the purse`);
                continue;
              }
              if (!plan) {
                failures.push(`${label}: refused a payable amount`);
                continue;
              }
              for (const d of DENOMS) {
                // Never negative, never more than held (so what is left is never negative either).
                if (plan.take[d] < 0 || plan.take[d] > purse[d]) failures.push(`${label}: take ${d}=${plan.take[d]}`);
                if (plan.change[d] < 0) failures.push(`${label}: change ${d}=${plan.change[d]}`);
              }
              if (valueOf(plan.take) - valueOf(plan.change) !== amount) failures.push(`${label}: nets ${valueOf(plan.take) - valueOf(plan.change)}`);
              // At most one coin is broken, so change is always less than the largest coin.
              if (valueOf(plan.change) >= COIN_VALUE.pp) failures.push(`${label}: change ${valueOf(plan.change)}`);
              checked++;
            }
          }
    expect(failures.slice(0, 10)).toEqual([]);
    expect(checked).toBeGreaterThan(1000);
  });

  it("refuses a negative or non-integer amount itself", () => {
    const purse = holdings(1, 1, 1, 1);
    for (const amount of [-1, -5, -1000, 0.5, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(planPayment(purse, amount)).toBeNull();
    }
  });
});

/* ---------------------------------------- Fake Foundry documents ---------------------------------------- */

type Data = Record<string, unknown>;

/** Applies Foundry-style update data (dotted keys) to a plain object. */
function applyUpdate(target: Data, data: Data): void {
  for (const [path, value] of Object.entries(data)) {
    if (path === "_id") continue;
    const parts = path.split(".");
    let node = target;
    for (const part of parts.slice(0, -1)) {
      if (typeof node[part] !== "object" || node[part] === null) node[part] = {};
      node = node[part] as Data;
    }
    node[parts.at(-1)!] = structuredClone(value);
  }
}

let worldTime = 5000;
let nextItemId = 0;
const documents = new Map<string, unknown>();
const compendium = new Map<string, Data>();

class FakeItem {
  uuid: string;
  id: string;
  name: string;
  type: string;
  slug: string | null;
  system: Data;
  flags: Record<string, Data | undefined>;
  parent: FakeActor | null;
  isIdentified?: boolean;
  setIdentificationStatus?: (status: "identified" | "unidentified") => Promise<void>;
  readonly update = vi.fn(async (data: Data) => {
    applyUpdate(this as unknown as Data, data);
    return this;
  });

  constructor(parent: FakeActor | null, source: Data) {
    this.id = typeof source._id === "string" ? source._id : `ITEM${String(++nextItemId).padStart(12, "0")}`;
    this.uuid = parent ? `${parent.uuid}.Item.${this.id}` : `Item.${this.id}`;
    this.name = String(source.name ?? "Item");
    this.type = String(source.type ?? "equipment");
    this.slug = typeof source.slug === "string" ? source.slug : null;
    this.system = structuredClone((source.system as Data | undefined) ?? {});
    this.flags = structuredClone((source.flags as Record<string, Data>) ?? {});
    this.parent = parent;
    documents.set(this.uuid, this);
  }

  getFlag(scope: string, key: string): unknown {
    return this.flags[scope]?.[key];
  }
}

class FakeActor {
  uuid: string;
  id: string;
  name = "Kyra";
  type = "character";
  system: Data;
  flags: Record<string, Data | undefined> = {};
  conditions = new Map<string, number>();
  readonly #items: FakeItem[] = [];
  readonly items = {
    contents: this.#items,
    get: (id: string) => this.#items.find((item) => item.id === id),
  };
  readonly update = vi.fn(async (data: Data) => {
    applyUpdate(this as unknown as Data, data);
    return this;
  });
  readonly createEmbeddedDocuments = vi.fn(async (_type: "Item", data: Data[]) => {
    const created = data.map((source) => {
      const item = new FakeItem(this, source);
      // PF2e sets an effect's start to the current world time on creation (item/effect/document.ts _preCreate).
      if (item.type === "effect") item.system.start = { value: worldTime, initiative: null };
      return item;
    });
    this.#items.push(...created);
    return created;
  });
  readonly updateEmbeddedDocuments = vi.fn(async (_type: "Item", updates: Data[]) => {
    // Validate every target first, like one server batch: all or nothing.
    const targets = updates.map((u) => {
      const item = this.items.get(String(u._id));
      if (!item) throw new Error(`no item ${String(u._id)}`);
      return item;
    });
    updates.forEach((u, i) => applyUpdate(targets[i] as unknown as Data, u));
    return targets;
  });
  readonly deleteEmbeddedDocuments = vi.fn(async (_type: "Item", ids: string[]) => {
    for (const id of ids) {
      const index = this.#items.findIndex((item) => item.id === id);
      if (index >= 0) this.#items.splice(index, 1);
    }
    return ids;
  });
  readonly decreaseCondition = vi.fn(async (slug: string, options?: { forceRemove?: boolean }) => {
    const value = this.conditions.get(slug);
    if (value === undefined) return;
    if (options?.forceRemove || value <= 1) this.conditions.delete(slug);
    else this.conditions.set(slug, value - 1);
  });

  constructor(id: string, system: Data = {}) {
    this.id = id;
    this.uuid = `Actor.${id}`;
    this.system = structuredClone(system);
    documents.set(this.uuid, this);
  }

  getFlag(scope: string, key: string): unknown {
    return this.flags[scope]?.[key];
  }

  getCondition(slug: string): { value: number | null } | null {
    const value = this.conditions.get(slug);
    return value === undefined ? null : { value };
  }

  hasCondition(...slugs: string[]): boolean {
    return slugs.some((slug) => this.conditions.has(slug));
  }

  addItem(source: Data): FakeItem {
    const item = new FakeItem(this, source);
    this.#items.push(item);
    return item;
  }
}

function coinSource(d: Denomination, quantity: number): Data {
  return { name: `${d} coin`, type: "treasure", system: { category: "coin", price: { value: { [d]: 1 } }, quantity } };
}

function purseOf(actor: FakeActor): Record<Denomination, number> {
  const purse = holdings(0, 0, 0, 0);
  for (const item of actor.items.contents) {
    if (item.type !== "treasure" || item.system.category !== "coin") continue;
    const price = (item.system.price as { value: Record<string, number> }).value;
    const d = DENOMS.find((x) => (price[x] ?? 0) > 0)!;
    purse[d] += Number(item.system.quantity);
  }
  return purse;
}

function receiptsOn(doc: { flags: Record<string, Data | undefined> }): Data {
  return (doc.flags[MODULE_ID]?.receipts as Data | undefined) ?? {};
}

function operation(id = "OPERATION0000001"): Operation {
  return {
    id,
    kind: "resolve",
    rosterKey: null,
    assignmentId: null,
    status: "applying",
    summary: "",
    steps: [],
    closesAssignment: true,
    userId: "GMUSER0000000001",
    createdWorldTime: 0,
    updatedWorldTime: 0,
  };
}

function step(kind: StepKind, targetUuid: string | null, params: Data = {}, id = "step-1"): OperationStep {
  return { id, kind, targetUuid, label: kind, params, status: "pending", error: null, completedAt: null };
}

let isGM = true;

beforeEach(() => {
  worldTime = 5000;
  nextItemId = 0;
  isGM = true;
  documents.clear();
  compendium.clear();
  for (const d of ["pp", "gp", "sp", "cp"] as const) compendium.set(COIN_SOURCES[d], { ...coinSource(d, 1), _id: COIN_SOURCES[d].split(".").at(-1) });
  compendium.set("Compendium.pf2e.equipment-srd.Item.HEALINGPOTION001", { name: "Healing Potion", type: "consumable", system: { quantity: 1 } });
  compendium.set("Compendium.pf2e.feat-effects.Item.IMMUNITYEFFECT01", {
    name: "Effect: Treat Wounds Immunity",
    type: "effect",
    system: { duration: { value: 1, unit: "hours", sustained: false, expiry: "turn-start" }, start: { value: 0 } },
  });
  vi.stubGlobal("fromUuidSync", (uuid: string) => documents.get(uuid) ?? null);
  vi.stubGlobal("fromUuid", async (uuid: string) => compendium.get(uuid) ?? null);
  vi.stubGlobal("game", {
    get user() {
      return { id: "GMUSER0000000001", isGM };
    },
    i18n: { localize: (key: string) => (key === "PF2EAM.Money.credstick" ? "Credstick" : key) },
    items: {
      // Core WorldCollection#fromCompendium returns a fresh source object without the compendium _id.
      fromCompendium: (doc: Data) => {
        const source = structuredClone(doc);
        delete source._id;
        return source;
      },
    },
    time: {
      get worldTime() {
        return worldTime;
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/* ---------------------------------------- Dispatch and authority ---------------------------------------- */

describe("executor dispatch", () => {
  it("refuses to touch anything on a non-GM client", async () => {
    const actor = new FakeActor("KYRA000000000001", { attributes: { hp: { value: 5, max: 30 } } });
    isGM = false;
    const outcome = await executor.execute(operation(), step("set-actor-hp", actor.uuid, { amount: 10 }), worldTime);
    expect(outcome).toEqual({ status: "failed", error: "not-permitted" });
    expect(actor.update).not.toHaveBeenCalled();
    expect(actor.system).toEqual({ attributes: { hp: { value: 5, max: 30 } } });
  });

  it("leaves manual steps to the GM and never advances the clock itself", async () => {
    expect(await executor.execute(operation(), step("manual", null), worldTime)).toEqual({ status: "failed", error: "manual" });
    expect(await executor.execute(operation(), step("advance-clock", null, { seconds: 60 }), worldTime)).toEqual({ status: "failed", error: "unsupported" });
  });

  it("fails cleanly when the target is gone or is not an actor", async () => {
    const actor = new FakeActor("KYRA000000000001");
    const item = actor.addItem({ name: "Shield", type: "shield", system: { hp: { value: 10, max: 20 } } });
    expect(await executor.execute(operation(), step("set-actor-hp", "Actor.GONE000000000001", { amount: 1 }), worldTime)).toEqual({ status: "failed", error: "missing-target" });
    expect(await executor.execute(operation(), step("set-actor-hp", null, { amount: 1 }), worldTime)).toEqual({ status: "failed", error: "missing-target" });
    // An item has no embedded items collection: not a valid actor target.
    expect(await executor.execute(operation(), step("set-actor-hp", item.uuid, { amount: 1 }), worldTime)).toEqual({ status: "failed", error: "missing-target" });
    expect(await executor.execute(operation(), step("set-item-hp", "Actor.KYRA000000000001.Item.GONE", { amount: 1 }), worldTime)).toEqual({ status: "failed", error: "missing-target" });
  });

  it("treats a lookup that throws as a missing target", async () => {
    vi.stubGlobal("fromUuidSync", () => {
      throw new Error("bad uuid");
    });
    expect(await executor.execute(operation(), step("set-actor-hp", "Actor.KYRA000000000001", { amount: 1 }), worldTime)).toEqual({ status: "failed", error: "missing-target" });
  });
});

/* ---------------------------------------- Healing ---------------------------------------- */

describe("set-actor-hp (healing)", () => {
  function patient(value: number, max = 30): FakeActor {
    return new FakeActor("KYRA000000000001", { attributes: { hp: { value, max, temp: 0 } } });
  }

  it("heals, records a receipt in the same update, and never exceeds max HP", async () => {
    const actor = patient(10);
    const s = step("set-actor-hp", actor.uuid, { amount: 50 });
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    expect((actor.system.attributes as { hp: { value: number } }).hp.value).toBe(30);
    expect(actor.update).toHaveBeenCalledTimes(1);
    const data = actor.update.mock.calls[0]![0];
    expect(data).toMatchObject({ "system.attributes.hp.value": 30, [`flags.${MODULE_ID}.receipts.OPERATION0000001-step-1`]: { from: 10, to: 30 } });
  });

  it("is exactly-once: running the same step twice heals once", async () => {
    const actor = patient(10);
    const s = step("set-actor-hp", actor.uuid, { amount: 7 });
    await executor.execute(operation(), s, worldTime);
    await executor.execute(operation(), s, worldTime);
    expect((actor.system.attributes as { hp: { value: number } }).hp.value).toBe(17);
    expect(actor.update).toHaveBeenCalledTimes(1);
    // A different operation is a different change and does apply.
    await executor.execute(operation("OPERATION0000002"), s, worldTime);
    expect((actor.system.attributes as { hp: { value: number } }).hp.value).toBe(24);
  });

  it("refuses a dying patient", async () => {
    const actor = patient(5);
    actor.conditions.set("dying", 1);
    expect(await executor.execute(operation(), step("set-actor-hp", actor.uuid, { amount: 10 }), worldTime)).toEqual({ status: "failed", error: "patient-dying" });
    expect(actor.update).not.toHaveBeenCalled();
  });

  it("refuses a patient at 0 HP (or below)", async () => {
    for (const value of [0, -3]) {
      const actor = patient(value);
      expect(await executor.execute(operation(), step("set-actor-hp", actor.uuid, { amount: 10 }), worldTime)).toEqual({ status: "failed", error: "patient-dying" });
      expect(actor.update).not.toHaveBeenCalled();
    }
  });

  it("never lowers HP for a negative amount", async () => {
    const actor = patient(10);
    await executor.execute(operation(), step("set-actor-hp", actor.uuid, { amount: -8 }), worldTime);
    expect((actor.system.attributes as { hp: { value: number } }).hp.value).toBe(10);
  });

  it("fails for an actor without hit points, and throws for a malformed amount", async () => {
    const loot = new FakeActor("LOOT000000000001", {});
    expect(await executor.execute(operation(), step("set-actor-hp", loot.uuid, { amount: 5 }), worldTime)).toEqual({ status: "failed", error: "no-hit-points" });
    const actor = patient(10);
    await expect(executor.execute(operation(), step("set-actor-hp", actor.uuid, { amount: 2.5 }), worldTime)).rejects.toThrow(/amount/);
    expect(actor.update).not.toHaveBeenCalled();
  });
});

/* ---------------------------------------- Conditions ---------------------------------------- */

describe("remove-condition", () => {
  it("removes the condition with the system's helper, and is idempotent", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.conditions.set("wounded", 2);
    const s = step("remove-condition", actor.uuid, { slug: "wounded" });
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    expect(actor.decreaseCondition).toHaveBeenCalledWith("wounded", { forceRemove: true });
    expect(actor.conditions.has("wounded")).toBe(false);
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    expect(actor.decreaseCondition).toHaveBeenCalledTimes(1);
  });

  it("refuses a malformed slug", async () => {
    const actor = new FakeActor("KYRA000000000001");
    for (const slug of [undefined, "", "Wounded", "drop table", 3]) {
      expect(await executor.execute(operation(), step("remove-condition", actor.uuid, { slug }), worldTime)).toEqual({ status: "failed", error: "invalid-condition" });
    }
    expect(actor.decreaseCondition).not.toHaveBeenCalled();
  });

  it("reports unsupported, not done, when the actor has no condition helpers", async () => {
    const noHas = new FakeActor("KYRA000000000001");
    noHas.conditions.set("wounded", 1);
    Object.assign(noHas, { hasCondition: undefined });
    expect(await executor.execute(operation(), step("remove-condition", noHas.uuid, { slug: "wounded" }), worldTime)).toEqual({ status: "failed", error: "unsupported" });
    expect(noHas.decreaseCondition).not.toHaveBeenCalled();

    const noDecrease = new FakeActor("VALEROS000000001");
    noDecrease.conditions.set("wounded", 1);
    Object.assign(noDecrease, { decreaseCondition: undefined });
    expect(await executor.execute(operation(), step("remove-condition", noDecrease.uuid, { slug: "wounded" }), worldTime)).toEqual({ status: "failed", error: "unsupported" });
    expect(noDecrease.conditions.get("wounded")).toBe(1);
  });
});

/* ---------------------------------------- Focus, initiative, item HP, identification ---------------------------------------- */

describe("set-focus", () => {
  it("restores focus up to the pool's maximum, once", async () => {
    const actor = new FakeActor("KYRA000000000001", { resources: { focus: { value: 0, max: 2 } } });
    const s = step("set-focus", actor.uuid, { amount: 5 });
    await executor.execute(operation(), s, worldTime);
    await executor.execute(operation(), s, worldTime);
    expect((actor.system.resources as { focus: { value: number } }).focus.value).toBe(2);
    expect(actor.update).toHaveBeenCalledTimes(1);
    expect(receiptsOn(actor)["OPERATION0000001-step-1"]).toEqual({ from: 0, to: 2 });
  });

  it("fails for an actor without a focus pool", async () => {
    const actor = new FakeActor("KYRA000000000001", { resources: { focus: { value: 0, max: 0 } } });
    expect(await executor.execute(operation(), step("set-focus", actor.uuid, { amount: 1 }), worldTime)).toEqual({ status: "failed", error: "no-focus-pool" });
  });
});

describe("set-initiative-statistic", () => {
  it("sets the initiative skill and records the previous one, once", async () => {
    const actor = new FakeActor("VALEROS000000001", { initiative: { statistic: "perception" } });
    const s = step("set-initiative-statistic", actor.uuid, { to: "stealth" });
    await executor.execute(operation(), s, worldTime);
    await executor.execute(operation(), s, worldTime);
    expect(actor.update).toHaveBeenCalledTimes(1);
    expect(actor.system.initiative).toEqual({ statistic: "stealth" });
    expect(receiptsOn(actor)["OPERATION0000001-step-1"]).toEqual({ from: "perception", to: "stealth" });
  });

  it("refuses a malformed statistic", async () => {
    const actor = new FakeActor("VALEROS000000001", { initiative: { statistic: "perception" } });
    expect(await executor.execute(operation(), step("set-initiative-statistic", actor.uuid, { to: "Stealth!" }), worldTime)).toEqual({ status: "failed", error: "invalid-statistic" });
  });
});

describe("set-item-hp", () => {
  it("repairs up to max and damages down to 0, each exactly once", async () => {
    const actor = new FakeActor("KYRA000000000001");
    const shield = actor.addItem({ name: "Shield", type: "shield", system: { hp: { value: 5, max: 20 } } });
    const repair = step("set-item-hp", shield.uuid, { amount: 30 });
    await executor.execute(operation(), repair, worldTime);
    await executor.execute(operation(), repair, worldTime);
    expect(shield.system.hp).toEqual({ value: 20, max: 20 });
    expect(shield.update).toHaveBeenCalledTimes(1);

    const damage = step("set-item-hp", shield.uuid, { amount: -50 }, "step-2");
    await executor.execute(operation(), damage, worldTime);
    expect(shield.system.hp).toEqual({ value: 0, max: 20 });
  });

  it("refuses a destroyed item or one without hit points", async () => {
    const actor = new FakeActor("KYRA000000000001");
    const wreck = actor.addItem({ name: "Wreck", type: "shield", system: { hp: { value: 0, max: 20 } } });
    const rope = actor.addItem({ name: "Rope", type: "equipment", system: {} });
    expect(await executor.execute(operation(), step("set-item-hp", wreck.uuid, { amount: 5 }), worldTime)).toEqual({ status: "failed", error: "item-destroyed" });
    expect(await executor.execute(operation(), step("set-item-hp", rope.uuid, { amount: 5 }), worldTime)).toEqual({ status: "failed", error: "no-hit-points" });
  });
});

describe("set-identified", () => {
  it("identifies with the system's helper, idempotently", async () => {
    const actor = new FakeActor("KYRA000000000001");
    const ring = actor.addItem({ name: "Ring", type: "equipment", system: {} });
    ring.isIdentified = false;
    ring.setIdentificationStatus = vi.fn(async () => {
      ring.isIdentified = true;
    });
    const s = step("set-identified", ring.uuid);
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    expect(ring.setIdentificationStatus).toHaveBeenCalledTimes(1);
  });

  it("fails for an item that cannot be identified", async () => {
    const actor = new FakeActor("KYRA000000000001");
    const rope = actor.addItem({ name: "Rope", type: "equipment", system: {} });
    expect(await executor.execute(operation(), step("set-identified", rope.uuid), worldTime)).toEqual({ status: "failed", error: "not-identifiable" });
  });
});

/* ---------------------------------------- Coins ---------------------------------------- */

describe("add-coins", () => {
  it("adds onto existing stacks or creates new ones, with one receipt per denomination", async () => {
    const actor = new FakeActor("KYRA000000000001");
    const gold = actor.addItem(coinSource("gp", 3));
    const s = step("add-coins", actor.uuid, { copper: 1234 });
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    expect(purseOf(actor)).toEqual(holdings(0, 15, 3, 4));
    expect(receiptsOn(gold)["OPERATION0000001-step-1-gp"]).toBe(worldTime);
    const silver = actor.items.contents.find((i) => i.name === "sp coin")!;
    const copper = actor.items.contents.find((i) => i.name === "cp coin")!;
    expect(receiptsOn(silver)["OPERATION0000001-step-1-sp"]).toBe(worldTime);
    expect(receiptsOn(copper)["OPERATION0000001-step-1-cp"]).toBe(worldTime);
  });

  it("is exactly-once", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.addItem(coinSource("gp", 3));
    const s = step("add-coins", actor.uuid, { copper: 1234 });
    await executor.execute(operation(), s, worldTime);
    await executor.execute(operation(), s, worldTime);
    expect(purseOf(actor)).toEqual(holdings(0, 15, 3, 4));
    expect(actor.createEmbeddedDocuments).toHaveBeenCalledTimes(2); // sp and cp, once each
  });

  it("completes only the missing denominations after an interruption", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.createEmbeddedDocuments.mockRejectedValueOnce(new Error("connection lost"));
    const s = step("add-coins", actor.uuid, { copper: 120 });
    // gp is created first: that creation is lost. The retry adds gp and sp once.
    await expect(executor.execute(operation(), s, worldTime)).rejects.toThrow("connection lost");
    expect(purseOf(actor)).toEqual(holdings(0, 0, 0, 0));
    await executor.execute(operation(), s, worldTime);
    await executor.execute(operation(), s, worldTime);
    expect(purseOf(actor)).toEqual(holdings(0, 1, 2, 0));
  });

  it("refuses a negative amount and throws for a fractional one", async () => {
    const actor = new FakeActor("KYRA000000000001");
    expect(await executor.execute(operation(), step("add-coins", actor.uuid, { copper: -5 }), worldTime)).toEqual({ status: "failed", error: "negative-amount" });
    await expect(executor.execute(operation(), step("add-coins", actor.uuid, { copper: 1.5 }), worldTime)).rejects.toThrow(/copper/);
    expect(actor.items.contents).toHaveLength(0);
  });
});

describe("remove-coins", () => {
  it("pays exact amounts from the stacks, with the receipt on the same batch update", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.addItem(coinSource("gp", 3));
    actor.addItem(coinSource("sp", 4));
    // 4 sp + 1 gp = 140 cp: exact, no change.
    expect(await executor.execute(operation(), step("remove-coins", actor.uuid, { copper: 140 }), worldTime)).toEqual({ status: "done" });
    expect(purseOf(actor)).toEqual(holdings(0, 2, 0, 0));
    expect(actor.updateEmbeddedDocuments).toHaveBeenCalledTimes(1);
    const updates = actor.updateEmbeddedDocuments.mock.calls[0]![1];
    expect(updates[0]).toHaveProperty([`flags.${MODULE_ID}.receipts.OPERATION0000001-step-1`], { at: worldTime, change: holdings(0, 0, 0, 0) });
  });

  it("makes change from a larger coin and keeps the total right", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.addItem(coinSource("gp", 3));
    actor.addItem(coinSource("cp", 5));
    expect(await executor.execute(operation(), step("remove-coins", actor.uuid, { copper: 207 }), worldTime)).toEqual({ status: "done" });
    // 305 cp - 207 cp = 98 cp, returned as 9 sp 8 cp.
    expect(purseOf(actor)).toEqual(holdings(0, 0, 9, 8));
    for (const item of actor.items.contents) expect(Number(item.system.quantity)).toBeGreaterThanOrEqual(0);
  });

  it("is exactly-once, including the change", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.addItem(coinSource("gp", 3));
    actor.addItem(coinSource("cp", 5));
    const s = step("remove-coins", actor.uuid, { copper: 207 });
    await executor.execute(operation(), s, worldTime);
    const after = purseOf(actor);
    await executor.execute(operation(), s, worldTime);
    await executor.execute(operation(), s, worldTime);
    expect(purseOf(actor)).toEqual(after);
    expect(actor.updateEmbeddedDocuments).toHaveBeenCalledTimes(1);
  });

  it("after an interruption while giving change, pays nothing again and gives only the missing change", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.addItem(coinSource("gp", 3));
    actor.addItem(coinSource("cp", 5));
    // Payment lands; creating the silver change fails (copper change goes onto the existing cp stack).
    actor.createEmbeddedDocuments.mockRejectedValueOnce(new Error("connection lost"));
    const s = step("remove-coins", actor.uuid, { copper: 207 });
    await expect(executor.execute(operation(), s, worldTime)).rejects.toThrow("connection lost");
    expect(purseOf(actor)).toEqual(holdings(0, 0, 0, 0));
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    expect(purseOf(actor)).toEqual(holdings(0, 0, 9, 8));
    expect(actor.updateEmbeddedDocuments).toHaveBeenCalledTimes(1);
  });

  it("refuses when funds are insufficient, and changes nothing", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.addItem(coinSource("gp", 1));
    actor.addItem(coinSource("cp", 9));
    expect(await executor.execute(operation(), step("remove-coins", actor.uuid, { copper: 110 }), worldTime)).toEqual({ status: "failed", error: "insufficient-funds" });
    expect(purseOf(actor)).toEqual(holdings(0, 1, 0, 9));
    expect(actor.updateEmbeddedDocuments).not.toHaveBeenCalled();
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled();
  });

  it("refuses a negative amount", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.addItem(coinSource("gp", 1));
    expect(await executor.execute(operation(), step("remove-coins", actor.uuid, { copper: -100 }), worldTime)).toEqual({ status: "failed", error: "negative-amount" });
    expect(purseOf(actor)).toEqual(holdings(0, 1, 0, 0));
  });

  it("never leaves a negative stack, across many payments from split stacks", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.addItem(coinSource("gp", 2));
    actor.addItem(coinSource("gp", 1));
    actor.addItem(coinSource("sp", 3));
    actor.addItem(coinSource("cp", 4));
    let expected = valueOf(purseOf(actor));
    let n = 0;
    for (const amount of [1, 13, 99, 7, 50, 3]) {
      const outcome = await executor.execute(operation(), step("remove-coins", actor.uuid, { copper: amount }, `pay-${++n}`), worldTime);
      expect(outcome).toEqual({ status: "done" });
      expected -= amount;
      expect(valueOf(purseOf(actor))).toBe(expected);
      for (const item of actor.items.contents) expect(Number(item.system.quantity)).toBeGreaterThanOrEqual(0);
    }
    expect(await executor.execute(operation(), step("remove-coins", actor.uuid, { copper: expected + 1 }, "too-much"), worldTime)).toEqual({ status: "failed", error: "insufficient-funds" });
  });

  it("ignores items that are not plain coins", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.addItem({ name: "Gem", type: "treasure", system: { category: "gem", price: { value: { gp: 50 } }, quantity: 1 } });
    actor.addItem({ name: "Odd coin", type: "treasure", system: { category: "coin", price: { value: { gp: 1, sp: 5 } }, quantity: 10 } });
    expect(await executor.execute(operation(), step("remove-coins", actor.uuid, { copper: 1 }), worldTime)).toEqual({ status: "failed", error: "insufficient-funds" });
  });
});

/* ---------------------------------------- Items and effects ---------------------------------------- */

describe("remove-item", () => {
  const lumber = (quantity: number) => ({ name: "Lumber", type: "equipment", slug: "lumber", system: { quantity } });

  it("takes the quantity from stacks with the slug, deletes emptied stacks and leaves the rest", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.addItem(lumber(2));
    const big = actor.addItem(lumber(5));
    actor.addItem({ name: "Rope", type: "equipment", slug: "rope", system: { quantity: 3 } });
    expect(await executor.execute(operation(), step("remove-item", actor.uuid, { slug: "lumber", quantity: 4 }), worldTime)).toEqual({ status: "done" });
    expect(actor.items.contents.map((i) => [i.slug, i.system.quantity])).toEqual([
      ["lumber", 3],
      ["rope", 3],
    ]);
    // All reductions and the receipt went in one batch; the receipt is also on the actor.
    expect(actor.updateEmbeddedDocuments).toHaveBeenCalledTimes(1);
    expect(Object.keys(receiptsOn(big))).toEqual(["OPERATION0000001-step-1"]);
    expect(Object.keys(receiptsOn(actor))).toEqual(["OPERATION0000001-step-1"]);
  });

  it("is exactly once: a replay changes nothing, also after the stack update but before the actor receipt", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.addItem(lumber(5));
    const s1 = step("remove-item", actor.uuid, { slug: "lumber", quantity: 2 });
    await executor.execute(operation(), s1, worldTime);
    await executor.execute(operation(), s1, worldTime);
    expect(actor.items.contents[0]!.system.quantity).toBe(3);
    // Interrupted after the stacks were reduced: the stack's receipt says it happened.
    const other = new FakeActor("VALEROS000000001");
    const stack = other.addItem(lumber(5));
    stack.system.quantity = 3;
    stack.flags[MODULE_ID] = { receipts: { "OPERATION0000001-step-1": { at: 1, taken: 2 } } };
    expect(await executor.execute(operation(), step("remove-item", other.uuid, { slug: "lumber", quantity: 2 }), worldTime)).toEqual({ status: "done" });
    expect(stack.system.quantity).toBe(3);
    expect(Object.keys(receiptsOn(other))).toEqual(["OPERATION0000001-step-1"]);
  });

  it("fails without touching anything when there are not enough, and on a bad slug", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.addItem(lumber(1));
    expect(await executor.execute(operation(), step("remove-item", actor.uuid, { slug: "lumber", quantity: 2 }), worldTime)).toEqual({ status: "failed", error: "not-enough-items" });
    expect(await executor.execute(operation(), step("remove-item", actor.uuid, { slug: "Not A Slug", quantity: 1 }), worldTime)).toEqual({ status: "failed", error: "invalid-item" });
    expect(actor.items.contents[0]!.system.quantity).toBe(1);
    expect(actor.updateEmbeddedDocuments).not.toHaveBeenCalled();
  });

  it("never takes coins", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.addItem({ ...coinSource("gp", 5), slug: "gold-pieces" });
    expect(await executor.execute(operation(), step("remove-item", actor.uuid, { slug: "gold-pieces", quantity: 1 }), worldTime)).toEqual({ status: "failed", error: "not-enough-items" });
  });
});

describe("create-item", () => {
  const POTION = "Compendium.pf2e.equipment-srd.Item.HEALINGPOTION001";

  it("creates a copy of the compendium item with a receipt and the quantity, once", async () => {
    const actor = new FakeActor("KYRA000000000001");
    const s = step("create-item", actor.uuid, { itemUuid: POTION, quantity: 3 });
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    expect(actor.createEmbeddedDocuments).toHaveBeenCalledTimes(1);
    expect(actor.items.contents).toHaveLength(1);
    const potion = actor.items.contents[0]!;
    expect(potion).toMatchObject({ name: "Healing Potion", system: { quantity: 3 } });
    expect(potion.flags[MODULE_ID]).toEqual({ receipt: "OPERATION0000001-step-1" });
  });

  it("falls back to a quantity of 1 for a malformed quantity", async () => {
    const actor = new FakeActor("KYRA000000000001");
    await executor.execute(operation(), step("create-item", actor.uuid, { itemUuid: POTION, quantity: -2 }), worldTime);
    expect(actor.items.contents[0]!.system.quantity).toBe(1);
  });

  it("fails when the item cannot be loaded", async () => {
    const actor = new FakeActor("KYRA000000000001");
    expect(await executor.execute(operation(), step("create-item", actor.uuid, {}), worldTime)).toEqual({ status: "failed", error: "missing-item" });
    expect(await executor.execute(operation(), step("create-item", actor.uuid, { itemUuid: "Compendium.pf2e.equipment-srd.Item.NOPE" }), worldTime)).toEqual({ status: "failed", error: "missing-item" });
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled();
  });

  it("reports creation-blocked when a hook vetoes the creation (createEmbeddedDocuments returns [])", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.createEmbeddedDocuments.mockResolvedValueOnce([]);
    const s = step("create-item", actor.uuid, { itemUuid: POTION, quantity: 2 });
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "failed", error: "creation-blocked" });
    expect(actor.items.contents).toHaveLength(0);
    // Nothing was created, so a GM retry creates it once.
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    expect(actor.items.contents).toHaveLength(1);
  });

  /** A fake of PF2e's ActorInventory#findStackableItem: same name and type, not in a container. */
  function withInventory(actor: FakeActor): FakeActor & { size?: string } {
    Object.assign(actor, {
      inventory: {
        findStackableItem: (source: Data) =>
          actor.items.contents.find((i) => i.name === source.name && i.type === source.type && !i.system.containerId) ?? null,
      },
    });
    return actor;
  }

  it("stacks onto a matching stack with the receipt in the same update, once, and leaves the receipt on the actor", async () => {
    const actor = withInventory(new FakeActor("KYRA000000000001"));
    const stack = actor.addItem({ name: "Healing Potion", type: "consumable", system: { quantity: 2 } });
    const s = step("create-item", actor.uuid, { itemUuid: POTION, quantity: 3 });
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    expect(actor.items.contents).toHaveLength(1);
    expect(stack.system.quantity).toBe(5);
    expect(stack.update).toHaveBeenCalledTimes(1);
    expect(Object.keys(receiptsOn(stack))).toEqual(["OPERATION0000001-step-1"]);
    expect(Object.keys(receiptsOn(actor))).toEqual(["OPERATION0000001-step-1"]);
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled();
  });

  it("is not given twice when the player merged the new stack away before a replay", async () => {
    const actor = withInventory(new FakeActor("KYRA000000000001"));
    const s = step("create-item", actor.uuid, { itemUuid: POTION, quantity: 3 });
    await executor.execute(operation(), s, worldTime);
    // The created stack (and its receipt) is gone, e.g. merged into another stack by the player.
    await actor.deleteEmbeddedDocuments("Item", [actor.items.contents[0]!.id]);
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    expect(actor.createEmbeddedDocuments).toHaveBeenCalledTimes(1);
  });

  it("makes a fresh copy of an item from someone's sheet, and a crafted item identified and sized for the crafter", async () => {
    const SHEET_ITEM = "Actor.OTHER00000000001.Item.SHEETPOTION00001";
    compendium.set(SHEET_ITEM, {
      name: "Elixir",
      type: "consumable",
      system: {
        quantity: 7,
        containerId: "BACKPACK00000001",
        equipped: { carryType: "held", handsHeld: 1, invested: true },
        size: "lg",
        identification: { status: "unidentified" },
      },
      flags: { [MODULE_ID]: { receipt: "OLD-step", receipts: { "OLD-x": 1 } }, other: { kept: true } },
    });
    const actor = withInventory(new FakeActor("KYRA000000000001"));
    actor.size = "tiny";
    await executor.execute(operation(), step("create-item", actor.uuid, { itemUuid: SHEET_ITEM, quantity: 2, crafted: true }), worldTime);
    const made = actor.items.contents[0]!;
    expect(made.system).toMatchObject({
      quantity: 2,
      containerId: null,
      equipped: { carryType: "worn", handsHeld: 0, invested: false },
      size: "tiny",
      identification: { status: "identified" },
    });
    expect(made.flags).toEqual({ [MODULE_ID]: { receipt: "OPERATION0000001-step-1" }, other: { kept: true } });

    // Not crafted (a project reward): the size and identification are left as they are.
    const other = withInventory(new FakeActor("VALEROS000000001"));
    await executor.execute(operation(), step("create-item", other.uuid, { itemUuid: SHEET_ITEM, quantity: 1 }), worldTime);
    expect(other.items.contents[0]!.system).toMatchObject({ size: "lg", identification: { status: "unidentified" }, containerId: null });
  });
});

describe("apply-effect", () => {
  const IMMUNITY = "Compendium.pf2e.feat-effects.Item.IMMUNITYEFFECT01";

  it("fixes the effect's start time after the system set it to 'now' on creation", async () => {
    const actor = new FakeActor("KYRA000000000001");
    worldTime = 6000;
    const s = step("apply-effect", actor.uuid, { effectUuid: IMMUNITY, start: 5400, durationSeconds: 3600 });
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    const effect = actor.items.contents[0]!;
    expect(effect.flags[MODULE_ID]).toEqual({ receipt: "OPERATION0000001-step-1" });
    expect(effect.system.duration).toEqual({ value: 60, unit: "minutes", sustained: false, expiry: "turn-start" });
    // Created with start = 6000 (the fake system's _preCreate), then corrected to the rule's start.
    expect(effect.update).toHaveBeenCalledWith({ "system.start.value": 5400 });
    expect((effect.system.start as { value: number }).value).toBe(5400);
  });

  it("is exactly-once, and only corrects the start if it is wrong", async () => {
    const actor = new FakeActor("KYRA000000000001");
    const s = step("apply-effect", actor.uuid, { effectUuid: IMMUNITY, start: 4000 });
    await executor.execute(operation(), s, worldTime);
    await executor.execute(operation(), s, worldTime);
    expect(actor.createEmbeddedDocuments).toHaveBeenCalledTimes(1);
    expect(actor.items.contents).toHaveLength(1);
    expect(actor.items.contents[0]!.update).toHaveBeenCalledTimes(1);
  });

  it("repairs the start on a retry when the correction was interrupted", async () => {
    const actor = new FakeActor("KYRA000000000001");
    const s = step("apply-effect", actor.uuid, { effectUuid: IMMUNITY, start: 4000 });
    const original = actor.createEmbeddedDocuments.getMockImplementation()!;
    actor.createEmbeddedDocuments.mockImplementationOnce(async (type, data) => {
      const created = await original(type, data);
      created[0]!.update.mockRejectedValueOnce(new Error("connection lost"));
      return created;
    });
    await expect(executor.execute(operation(), s, worldTime)).rejects.toThrow("connection lost");
    expect((actor.items.contents[0]!.system.start as { value: number }).value).toBe(worldTime);
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    expect(actor.items.contents).toHaveLength(1);
    expect((actor.items.contents[0]!.system.start as { value: number }).value).toBe(4000);
  });

  it("refreshes the same effect already on the actor instead of adding a second", async () => {
    const actor = new FakeActor("KYRA000000000001");
    // An immunity left by an earlier treatment, created from the same compendium document.
    const [earlier] = await actor.createEmbeddedDocuments("Item", [{ name: "Effect: Treat Wounds Immunity", type: "effect", flags: { [MODULE_ID]: { receipt: "OLDOPERATION0001-immunity" } } }]);
    (earlier as unknown as { _stats: { compendiumSource: string } })._stats = { compendiumSource: IMMUNITY };
    actor.createEmbeddedDocuments.mockClear();
    const s = step("apply-effect", actor.uuid, { effectUuid: IMMUNITY, start: 7000 });
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled();
    expect(actor.items.contents).toHaveLength(1);
    expect(earlier!.flags[MODULE_ID]).toEqual({ receipt: "OPERATION0000001-step-1" });
    expect((earlier!.system.start as { value: number }).value).toBe(7000);
    // And it stays exactly-once: the receipt now points at this step.
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "done" });
    expect(actor.items.contents).toHaveLength(1);
  });

  it("recognises the same effect written in the short compendium UUID form other modules use", async () => {
    const actor = new FakeActor("KYRA000000000001");
    const [other] = await actor.createEmbeddedDocuments("Item", [{ name: "Effect: Treat Wounds Immunity", type: "effect" }]);
    (other as unknown as { _stats: { compendiumSource: string } })._stats = { compendiumSource: IMMUNITY.replace(".Item.", ".") };
    actor.createEmbeddedDocuments.mockClear();
    expect(await executor.execute(operation(), step("apply-effect", actor.uuid, { effectUuid: IMMUNITY, start: 7000 }), worldTime)).toEqual({ status: "done" });
    expect(actor.createEmbeddedDocuments).not.toHaveBeenCalled();
    expect(actor.items.contents).toHaveLength(1);
  });

  it("leaves the start alone when the rule gives none", async () => {
    const actor = new FakeActor("KYRA000000000001");
    await executor.execute(operation(), step("apply-effect", actor.uuid, { effectUuid: IMMUNITY }), worldTime);
    expect(actor.items.contents[0]!.update).not.toHaveBeenCalled();
    expect((actor.items.contents[0]!.system.start as { value: number }).value).toBe(worldTime);
  });

  it("fails when the effect cannot be loaded", async () => {
    const actor = new FakeActor("KYRA000000000001");
    expect(await executor.execute(operation(), step("apply-effect", actor.uuid, {}), worldTime)).toEqual({ status: "failed", error: "missing-effect" });
    expect(await executor.execute(operation(), step("apply-effect", actor.uuid, { effectUuid: "Compendium.x.y.Item.NOPE" }), worldTime)).toEqual({ status: "failed", error: "missing-effect" });
  });

  it("reports creation-blocked when a hook vetoes the effect, and corrects no start time", async () => {
    const actor = new FakeActor("KYRA000000000001");
    actor.createEmbeddedDocuments.mockResolvedValueOnce([]);
    const s = step("apply-effect", actor.uuid, { effectUuid: IMMUNITY, start: 4000 });
    expect(await executor.execute(operation(), s, worldTime)).toEqual({ status: "failed", error: "creation-blocked" });
    expect(actor.items.contents).toHaveLength(0);
  });

  it.todo(
    // Still open. A durationSeconds that is not a whole number of minutes (e.g. 6 s = one round) is silently
    // dropped and the compendium's default duration is kept. src/adapters/executors.ts:272
    "uses rounds or seconds for a duration that is not a whole number of minutes, or reports it",
  );
});

/* ---------------------------------------- SF2e credits ---------------------------------------- */

describe("SF2e credits (credsticks and UPBs)", () => {
  // Item shapes as SF2e 1.7.2 prepares them: a credstick's balance is its price (system.price.value,
  // a coins object with `credits`); UPBs are counted by quantity.
  const credstick = (credits: number, name = "Credstick"): Data => ({ name, type: "treasure", system: { slug: "credstick", category: "credstick", quantity: 1, price: { value: { credits } } } });
  const upb = (count: number): Data => ({ name: "UPB", type: "treasure", system: { slug: "upb", category: "material", quantity: count } });
  const balance = (item: { system: Data }) => {
    const value = (item.system.price as { value: Record<string, number> }).value;
    return typeof value.credits === "number" ? value.credits : value.sp!;
  };

  beforeEach(() => setCurrency("credits"));
  afterEach(() => setCurrency("coins"));

  it("plans a payment from credsticks first, then UPBs, and refuses what cannot be covered", () => {
    const holdings = [
      { id: "a", kind: "credstick" as const, credits: 30 },
      { id: "b", kind: "credstick" as const, credits: 5 },
      { id: "u", kind: "upb" as const, credits: 100 },
    ];
    expect(planCreditPayment(holdings, 32)).toEqual([
      { id: "a", kind: "credstick", take: 30, left: 0 },
      { id: "b", kind: "credstick", take: 2, left: 3 },
    ]);
    expect(planCreditPayment(holdings, 50)).toEqual([
      { id: "a", kind: "credstick", take: 30, left: 0 },
      { id: "b", kind: "credstick", take: 5, left: 0 },
      { id: "u", kind: "upb", take: 15, left: 85 },
    ]);
    expect(planCreditPayment(holdings, 136)).toBeNull();
    expect(planCreditPayment(holdings, 0)).toEqual([]);
    expect(planCreditPayment(holdings, 1.5)).toBeNull();
  });

  it("reads credsticks before UPBs and ignores PF2e coins and other treasure", () => {
    const items = [
      new FakeItem(null, upb(4)),
      new FakeItem(null, coinSource("gp", 3)),
      new FakeItem(null, credstick(12)),
      new FakeItem(null, { name: "Gem", type: "treasure", system: { category: "gem", quantity: 1 } }),
    ];
    expect(creditHoldings(items as never).map((h) => [h.kind, h.credits])).toEqual([
      ["credstick", 12],
      ["upb", 4],
    ]);
    // Unprepared price data: the credits are the silver value, as SF2e stores them.
    const old = new FakeItem(null, { name: "Old", type: "treasure", system: { category: "credstick", price: { value: { sp: 7 } } } });
    expect(creditHoldings([old] as never)[0]!.credits).toBe(7);
  });

  it("adds credits to the first credstick, with its receipt in the same update, exactly once", async () => {
    const kyra = new FakeActor("KYRA000000000001");
    const stick = kyra.addItem(credstick(10));
    const add = step("add-coins", kyra.uuid, { copper: 250 });
    expect(await executor.execute(operation(), add, worldTime)).toEqual({ status: "done" });
    expect(balance(stick)).toBe(35);
    expect(stick.system.price).toEqual({ value: { pp: 0, gp: 0, sp: 35, cp: 0 } });
    expect(receiptsOn(stick)).toEqual({ "OPERATION0000001-step-1": worldTime });
    expect(kyra.updateEmbeddedDocuments).toHaveBeenCalledTimes(1);
    // Run again (an interrupted operation continued): nothing more is added.
    expect(await executor.execute(operation(), add, worldTime)).toEqual({ status: "done" });
    expect(balance(stick)).toBe(35);
  });

  it("creates a credstick, like the system's own inventory, when the character has none", async () => {
    const kyra = new FakeActor("KYRA000000000001");
    expect(await executor.execute(operation(), step("add-coins", kyra.uuid, { copper: 1000 }), worldTime)).toEqual({ status: "done" });
    const created = kyra.items.contents[0]!;
    expect(created).toMatchObject({ name: "Credstick", type: "treasure" });
    expect(created.system).toMatchObject({ slug: "credstick", category: "credstick", quantity: 1, price: { value: { sp: 100 } } });
    expect(receiptsOn(created)).toEqual({ "OPERATION0000001-step-1": worldTime });
    expect(await executor.execute(operation(), step("add-coins", kyra.uuid, { copper: 1000 }), worldTime)).toEqual({ status: "done" });
    expect(kyra.items.contents).toHaveLength(1);
  });

  it("takes credits from credsticks then UPBs in one update carrying the receipt, exactly once", async () => {
    const kyra = new FakeActor("KYRA000000000001");
    const stick = kyra.addItem(credstick(20));
    const pile = kyra.addItem(upb(50));
    const pay = step("remove-coins", kyra.uuid, { copper: 300 });
    expect(await executor.execute(operation(), pay, worldTime)).toEqual({ status: "done" });
    expect(balance(stick)).toBe(0);
    expect(pile.system.quantity).toBe(40);
    expect(kyra.updateEmbeddedDocuments).toHaveBeenCalledTimes(1);
    expect(receiptsOn(stick)).toEqual({ "OPERATION0000001-step-1": worldTime });
    expect(await executor.execute(operation(), pay, worldTime)).toEqual({ status: "done" });
    expect(pile.system.quantity).toBe(40);
    // A spent credstick is kept at 0: a deletion could not carry the receipt.
    expect(kyra.items.contents).toHaveLength(2);
  });

  it("refuses an amount the character cannot pay, or one that is not whole credits", async () => {
    const kyra = new FakeActor("KYRA000000000001");
    kyra.addItem(credstick(5));
    expect(await executor.execute(operation(), step("remove-coins", kyra.uuid, { copper: 60 }), worldTime)).toEqual({ status: "failed", error: "insufficient-funds" });
    expect(await executor.execute(operation(), step("remove-coins", kyra.uuid, { copper: 15 }), worldTime)).toEqual({ status: "failed", error: "not-whole-credits" });
    expect(await executor.execute(operation(), step("add-coins", kyra.uuid, { copper: 7 }), worldTime)).toEqual({ status: "failed", error: "not-whole-credits" });
    expect(kyra.updateEmbeddedDocuments).not.toHaveBeenCalled();
  });

  it("never touches PF2e coins in an SF2e world", async () => {
    const kyra = new FakeActor("KYRA000000000001");
    kyra.addItem(coinSource("gp", 10));
    expect(await executor.execute(operation(), step("remove-coins", kyra.uuid, { copper: 100 }), worldTime)).toEqual({ status: "failed", error: "insufficient-funds" });
    expect(purseOf(kyra)).toEqual(holdings(0, 10, 0, 0));
  });
});
