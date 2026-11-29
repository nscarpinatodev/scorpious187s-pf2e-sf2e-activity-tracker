import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { SupportedSystemId } from "../../src/constants.ts";
import { ActivityRegistry, validateDefinition } from "../../src/domain/registry.ts";
import type { ActivityDefinition } from "../../src/domain/types.ts";
import { ASSISTED_PF2E, ASSISTED_SF2E, builtinActivities } from "../../src/rules/builtin.ts";
import { EXPLORATION_PLANNERS } from "../../src/rules/exploration.ts";
import { DOWNTIME_PLANNERS, SF2E_PLANNERS } from "../../src/rules/downtime-planners.ts";
import { makeRegistry } from "../fixtures/helpers.ts";

interface SourcedAction {
  slug: string;
  _id: string;
  name: string;
  traits: string[];
  publication: string;
  remaster: boolean;
}

interface Fixture {
  tag: string;
  pack: string;
  absentFromPack?: string[];
  actions: SourcedAction[];
}

/**
 * Facts extracted from each system's own source. pf2e: tag pf2e-8.7.2. sf2e: tag sf2e-1.7.2,
 * additionally confirmed identical to the installed sf2e 1.7.2 compendium. See each file's header.
 */
const load = (file: string): Fixture => JSON.parse(readFileSync(new URL(`../fixtures/${file}`, import.meta.url), "utf8")) as Fixture;
const SOURCED: Record<SupportedSystemId, Fixture> = {
  pf2e: load("pf2e-8.7.2-actions.json"),
  sf2e: load("sf2e-1.7.2-actions.json"),
};
const SYSTEMS = Object.keys(SOURCED) as SupportedSystemId[];

const custom = (overrides: Partial<ActivityDefinition> = {}): ActivityDefinition => ({
  id: "my-module.fortify",
  labelKey: "MYMOD.Fortify",
  mode: "downtime",
  kind: "project",
  duration: { type: "gm-set" },
  statistics: [],
  targets: "none",
  prerequisiteKeys: [],
  overlap: "exclusive",
  feats: [],
  secrecy: "public",
  rules: { publication: "House rule", remaster: false, compendiumUuid: null },
  automation: "track-only",
  resolution: "manual",
  houseRule: true,
  origin: "external",
  ...overrides,
});

describe.each(SYSTEMS)("built-in activities for %s against its own compendium source", (system) => {
  const sourced = SOURCED[system];
  const builtin = builtinActivities(system);

  it("covers exactly the sourced set", () => {
    expect(builtin.map((d) => d.id).sort()).toEqual(sourced.actions.map((a) => `${system}.${a.slug}`).sort());
  });

  it.each(sourced.actions)("$name matches its compendium document", (action) => {
    const definition = builtin.find((d) => d.id === `${system}.${action.slug}`);
    expect(definition, `missing definition for ${action.slug}`).toBeDefined();
    expect(definition!.rules.compendiumUuid).toBe(`Compendium.${sourced.pack}.Item.${action._id}`);
    expect(definition!.rules.publication).toBe(action.publication);
    expect(definition!.rules.remaster).toBe(action.remaster);
    // Mode must agree with the document's own exploration/downtime trait.
    expect(action.traits).toContain(definition!.mode);
    // The system's "secret" trait must be reflected, never dropped.
    if (action.traits.includes("secret")) expect(definition!.secrecy).toBe("secret");
  });

  it("namespaces every activity ID and compendium reference by its own system", () => {
    const other = system === "pf2e" ? "sf2e" : "pf2e";
    for (const definition of builtin) {
      expect(definition.id.startsWith(`${system}.`)).toBe(true);
      expect(definition.rules.compendiumUuid).toMatch(new RegExp(`^Compendium\\.${system}\\.`));
      expect(definition.rules.compendiumUuid).not.toContain(`Compendium.${other}.`);
    }
  });

  it("claims no automation it does not have", () => {
    // Only activities with a tested planner are assisted: in sf2e, only what was audited against
    // SF2e's own documents (AGENTS.md).
    for (const definition of builtin) {
      const slug = definition.id.slice(system.length + 1);
      const assisted = system === "pf2e" ? ASSISTED_PF2E.has(slug) : ASSISTED_SF2E.has(slug);
      expect(definition.automation, definition.id).toBe(assisted ? "assisted" : "track-only");
      if (!assisted) expect(definition.resolution).not.toBe("rolled");
      expect(definition.prepareRoll).toBeUndefined();
      expect(definition.planOutcome).toBeUndefined();
      expect(definition.houseRule).toBe(false);
    }
  });

  it("all pass definition validation and register together", () => {
    for (const definition of builtin) expect(validateDefinition(definition)).toEqual([]);
    expect(makeRegistry(system).all()).toHaveLength(builtin.length);
  });
});

describe("pf2e specifics", () => {
  const builtin = builtinActivities("pf2e");

  it("uses only Pathfinder Remaster sources", () => {
    expect(builtin.every((d) => d.rules.remaster && d.rules.publication === "Pathfinder Player Core")).toBe(true);
  });

  it("flags Treat Wounds feat variants as not implemented", () => {
    const treatWounds = builtin.find((d) => d.id === "pf2e.treat-wounds")!;
    expect(treatWounds.duration).toEqual({ type: "fixed", seconds: 600 });
    expect(treatWounds.prerequisiteKeys).toEqual(["PF2EAM.Prerequisite.healersToolkit"]);
    expect(treatWounds.feats.map((f) => f.name)).toEqual(
      expect.arrayContaining(["Continual Recovery", "Ward Medic", "Risky Surgery", "Assurance", "Natural Medicine"]),
    );
    // Natural Medicine is handled in part (Nature for Medicine); the others are not.
    expect(treatWounds.feats.filter((f) => f.support !== "not-implemented")).toEqual([{ name: "Natural Medicine", support: "manual" }]);
  });
});

describe("sf2e specifics (the two systems are not interchangeable)", () => {
  const sf2e = builtinActivities("sf2e");
  const pf2e = builtinActivities("pf2e");
  const slugs = (list: ActivityDefinition[]) => list.map((d) => d.id.split(".")[1]!);

  it("uses only Starfinder sources", () => {
    expect(sf2e.every((d) => d.rules.publication === "Starfinder Player Core")).toBe(true);
  });

  it("does not register activities the sf2e compendium lacks", () => {
    expect(SOURCED.sf2e.absentFromPack).toEqual(["Sustain an Effect", "Identify Alchemy", "Long-Term Rest"]);
    for (const slug of ["sustain-an-effect", "identify-alchemy", "long-term-rest"]) {
      expect(slugs(sf2e)).not.toContain(slug);
      expect(slugs(pf2e)).toContain(slug);
    }
  });

  it("registers sf2e's own activities only for sf2e", () => {
    for (const slug of ["analyze-environment", "implant-augmentation", "install-upgrade", "livestream", "recharge"]) {
      expect(slugs(sf2e)).toContain(slug);
      expect(slugs(pf2e)).not.toContain(slug);
    }
  });

  it("does not carry pf2e's Treat Wounds requirements or feats over to sf2e", () => {
    const treatWounds = sf2e.find((d) => d.id === "sf2e.treat-wounds")!;
    expect(treatWounds.prerequisiteKeys).toEqual(["PF2EAM.Prerequisite.medkit"]);
    expect(treatWounds.duration).toEqual({ type: "fixed", seconds: 600 });
    // Risky Surgery and Natural Medicine are not in the sf2e feats compendium.
    expect(treatWounds.feats.map((f) => f.name).sort()).toEqual(["Assurance", "Continual Recovery", "Ward Medic"]);
    expect(sf2e.find((d) => d.id === "sf2e.treat-disease")!.prerequisiteKeys).toEqual(["PF2EAM.Prerequisite.medkit"]);
  });

  it("classifies the sf2e-only activities from their own documents", () => {
    const by = (slug: string) => sf2e.find((d) => d.id === `sf2e.${slug}`)!;
    expect(by("analyze-environment")).toMatchObject({ kind: "continuous", duration: { type: "continuous" }, resolution: "no-check" });
    expect(by("livestream")).toMatchObject({ kind: "continuous", resolution: "no-check" });
    expect(by("install-upgrade")).toMatchObject({ kind: "timed", duration: { type: "fixed", seconds: 600 }, targets: "item" });
    // Time depends on item level and where the work is done; a charging station is assumed for Recharge's only stated time.
    expect(by("implant-augmentation")).toMatchObject({ kind: "timed", duration: { type: "gm-set" }, targets: "creature" });
    expect(by("recharge")).toMatchObject({ kind: "timed", duration: { type: "gm-set" }, targets: "item" });
  });

  it("keeps the two registries disjoint by ID", () => {
    const pf2eIds = new Set(pf2e.map((d) => d.id));
    expect(sf2e.some((d) => pf2eIds.has(d.id))).toBe(false);
    // A state written in a pf2e world cannot resolve against the sf2e registry, and the reverse.
    expect(makeRegistry("sf2e").has("pf2e.treat-wounds")).toBe(false);
    expect(makeRegistry("pf2e").has("sf2e.treat-wounds")).toBe(false);
  });
});

describe("ActivityRegistry", () => {
  it("rejects duplicates", () => {
    const registry = makeRegistry();
    expect(() => registry.register(builtinActivities("pf2e")[0]!)).toThrowError(/already registered/);
  });

  it("rejects registration after locking", () => {
    const registry = makeRegistry();
    registry.lock();
    expect(() => registry.register(custom())).toThrowError(/only be registered during startup/);
  });

  it("stores external definitions as track-only whatever they declare", () => {
    const registry = new ActivityRegistry();
    registry.register(custom({ automation: "auto-apply", resolution: "rolled" }));
    expect(registry.get("my-module.fortify")).toMatchObject({ automation: "track-only", resolution: "manual" });
  });

  it("freezes stored definitions", () => {
    const registry = makeRegistry();
    expect(Object.isFrozen(registry.get("pf2e.scout"))).toBe(true);
  });

  it.each([
    ["non-object", "nope"],
    ["bad id", custom({ id: "No Spaces Allowed" })],
    ["id without namespace", custom({ id: "fortify" })],
    ["bad mode", custom({ mode: "combat" as never })],
    ["negative duration", custom({ kind: "timed", duration: { type: "fixed", seconds: -600 } })],
    ["fractional duration", custom({ kind: "timed", duration: { type: "fixed", seconds: 0.5 } })],
    ["infinite duration", custom({ kind: "timed", duration: { type: "fixed", seconds: Infinity } })],
    ["continuous with a timer", custom({ kind: "continuous", duration: { type: "fixed", seconds: 600 } })],
    ["non-function hook", custom({ validate: "alert(1)" as never })],
    ["missing rules", custom({ rules: undefined as never })],
    ["bad feat entry", custom({ feats: [{ name: "X", support: "kinda" as never }] })],
  ])("rejects an invalid definition: %s", (_label, definition) => {
    const registry = new ActivityRegistry();
    expect(() => registry.register(definition as ActivityDefinition)).toThrowError(/Invalid activity definition/);
  });

  it("exposes descriptors as plain data without functions", () => {
    const registry = new ActivityRegistry();
    registry.register(custom({ validate: () => [] }));
    const [descriptor] = registry.descriptors();
    expect(descriptor).toBeDefined();
    expect(Object.values(descriptor!).some((value) => typeof value === "function")).toBe(false);
    expect(() => JSON.stringify(descriptor)).not.toThrow();
  });

  it("filters by mode", () => {
    const registry = makeRegistry();
    expect(registry.byMode("downtime").every((d) => d.mode === "downtime")).toBe(true);
    expect(registry.byMode("downtime").map((d) => d.id)).toContain("pf2e.earn-income");
    expect(registry.byMode("exploration").map((d) => d.id)).not.toContain("pf2e.earn-income");
  });
});

describe("assisted pf2e activities", () => {
  it("each has exactly one planner, and every planner belongs to an assisted activity", () => {
    const planned = [...EXPLORATION_PLANNERS, ...DOWNTIME_PLANNERS].flatMap((p) => [...p.activityIds]);
    expect(new Set(planned).size).toBe(planned.length);
    expect([...planned].sort()).toEqual([...ASSISTED_PF2E].map((slug) => `pf2e.${slug}`).sort());
  });
});

describe("assisted sf2e activities", () => {
  it("each has exactly one sf2e planner, and every sf2e planner belongs to an assisted sf2e activity", () => {
    const planned = SF2E_PLANNERS.flatMap((p) => [...p.activityIds]);
    expect(new Set(planned).size).toBe(planned.length);
    expect([...planned].sort()).toEqual([...ASSISTED_SF2E].map((slug) => `sf2e.${slug}`).sort());
    // No PF2e planner is reused under an sf2e ID.
    expect(planned.every((id) => id.startsWith("sf2e."))).toBe(true);
  });
});

describe("normalizeCompendiumUuid", () => {
  it("adds the document type to the short form and leaves everything else alone", async () => {
    const { normalizeCompendiumUuid } = await import("../../src/domain/validation.ts");
    expect(normalizeCompendiumUuid("Compendium.pf2e.feat-effects.Lb4q2bBAgxamtix5")).toBe("Compendium.pf2e.feat-effects.Item.Lb4q2bBAgxamtix5");
    expect(normalizeCompendiumUuid("Compendium.pf2e.feat-effects.Item.Lb4q2bBAgxamtix5")).toBe("Compendium.pf2e.feat-effects.Item.Lb4q2bBAgxamtix5");
    expect(normalizeCompendiumUuid("Actor.HiSSUjvlqlfWzKNK")).toBe("Actor.HiSSUjvlqlfWzKNK");
    // Dots must be real separators.
    expect(normalizeCompendiumUuid("CompendiumXpf2eXfeat-effectsXLb4q2bBAgxamtix5")).toBe("CompendiumXpf2eXfeat-effectsXLb4q2bBAgxamtix5");
  });
});
