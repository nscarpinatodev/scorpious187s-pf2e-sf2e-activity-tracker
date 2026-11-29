import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityManagerApi } from "../../src/api.ts";
import { MODULE_ID, PROPOSAL_FLAG_KEYS, SETTINGS } from "../../src/constants.ts";
import type { WorldState } from "../../src/domain/types.ts";
import type { ManagerView } from "../../src/ui/manager/view-model.ts";

/**
 * Boots the real entry point (src/main.ts) and drives it end to end against a SIMULATED Foundry.
 *
 * The simulation is hand-written from the data shapes verified in docs/API-AUDIT.md (party
 * members, `system.exploration`, flag operations, the `updateActor` hook signature, the scene
 * control record, ApplicationV1 header buttons). It catches wiring mistakes: wrong hook timing,
 * missing settings, adapters reading the wrong fields. It is still a mock. It says nothing about
 * whether real Foundry or real PF2e behave this way; only docs/MANUAL-QA.md can establish that.
 */

const PARTY = "Actor.PARTYAAAAAAAAAAA";
const VALEROS = "Actor.VALEROS000000001";
const KYRA = "Actor.KYRA000000000001";
const SCOUT_SOURCE = "Compendium.pf2e.actionspf2e.Item.kV3XM0YJeS2KCSOb";
const SF2E_SCOUT_SOURCE = "Compendium.sf2e.actions.Item.kV3XM0YJeS2KCSOb";

type Hook = (...args: unknown[]) => unknown;

function collection<T extends { id: string }>(items: T[]) {
  return {
    get: (id: string) => items.find((i) => i.id === id),
    find: (fn: (i: T) => boolean) => items.find(fn),
    filter: (fn: (i: T) => boolean) => items.filter(fn),
    map: <U>(fn: (i: T) => U) => items.map(fn),
    get size() {
      return items.length;
    },
    get contents() {
      return items;
    },
    [Symbol.iterator]: () => items[Symbol.iterator](),
  };
}

interface FakeOptions {
  systemId?: string;
  systemVersion?: string;
  generation?: number;
  isGM?: boolean;
  userId?: string;
  autoAccept?: boolean;
  /** Stand-in for the system's own namespace, shaped like the parts of `game.pf2e` the module reads. */
  pf2e?: unknown;
}

function installFoundry(options: FakeOptions = {}) {
  const isGM = options.isGM ?? true;
  const userId = options.userId ?? (isGM ? "GMUSER0000000001" : "PLAYER0000000001");
  const hooks = new Map<string, Hook[]>();
  const notifications: { level: string; message: string }[] = [];
  const settings = new Map<string, { config: FoundrySettingConfig; value: unknown }>();
  const rendered: { context: Record<string, unknown>; parts: Record<string, unknown> }[] = [];

  const fire = (name: string, ...args: unknown[]): void => {
    for (const hook of [...(hooks.get(name) ?? [])]) hook(...args);
  };

  const user = { id: userId, name: isGM ? "Gamemaster" : "Sam", isGM, active: true, isActiveGM: isGM, can: () => isGM };

  function makeActor(uuid: string, name: string, type: string, system: Record<string, unknown>, owners: string[], items: { id: string; name: string; type: string; _stats?: object }[] = []) {
    const actor = {
      id: uuid.slice("Actor.".length),
      uuid,
      name,
      img: "icons/svg/mystery-man.svg",
      type,
      system,
      items: collection(items),
      flags: {} as Record<string, Record<string, unknown>>,
      get isOwner() {
        return isGM || owners.includes(userId);
      },
      testUserPermission: (u: { id: string; isGM: boolean }) => u.isGM || owners.includes(u.id),
      getFlag: (scope: string, key: string) => actor.flags[scope]?.[key],
      setFlag: async (scope: string, key: string, value: unknown) => {
        if (!actor.isOwner) throw new Error("User lacks permission to update Actor");
        (actor.flags[scope] ??= {})[key] = JSON.parse(JSON.stringify(value));
        fire("updateActor", actor, { flags: { [scope]: { [key]: value } } }, {}, userId);
      },
      unsetFlag: async (scope: string, key: string) => {
        if (!actor.isOwner) throw new Error("User lacks permission to update Actor");
        delete actor.flags[scope]?.[key];
        fire("updateActor", actor, { flags: { [scope]: { [key]: null } } }, {}, userId);
      },
    };
    return actor;
  }

  const valeros = makeActor(VALEROS, "Valeros", "character", { exploration: ["item-scout", "item-deleted"] }, ["PLAYER0000000001"], [
    // The Scout document has the same ID in both systems but lives in a different pack.
    { id: "item-scout", name: "Scout", type: "action", _stats: { compendiumSource: options.systemId === "sf2e" ? SF2E_SCOUT_SOURCE : SCOUT_SOURCE } },
  ]);
  const kyra = makeActor(KYRA, "Kyra", "character", { exploration: [] }, ["PLAYER0000000002"]);
  const party = makeActor(PARTY, "The Party", "party", { details: { members: [{ uuid: VALEROS }, { uuid: KYRA }, { uuid: "Actor.DELETED000000001" }] } }, []);
  const actors = [valeros, kyra, party];
  const moduleEntry: { id: string; active: boolean; version: string; api?: unknown } = { id: MODULE_ID, active: true, version: "0.1.0" };

  class ApplicationV2 {
    static DEFAULT_OPTIONS = {};
    static TABS: Record<string, FoundryTabsConfiguration> = {};
    rendered = false;
    tabGroups: Record<string, string | null> = {};
    element = { querySelector: () => null, querySelectorAll: () => [] };
    async render(): Promise<this> {
      const self = this as unknown as {
        _prepareContext(o: object): Promise<Record<string, unknown>>;
        _configureRenderParts(o: object): Record<string, unknown>;
        _preparePartContext(id: string, c: object, o: object): Promise<unknown>;
        _onRender(c: object, o: object): Promise<void>;
      };
      const context = await self._prepareContext({});
      const parts: Record<string, unknown> = {};
      for (const id of Object.keys(self._configureRenderParts({}))) parts[id] = await self._preparePartContext(id, context, {});
      this.rendered = true;
      await self._onRender(context, {});
      rendered.push({ context, parts });
      return this;
    }
    async close(): Promise<this> {
      this.rendered = false;
      return this;
    }
    bringToFront(): void {}
    changeTab(tab: string, group: string): void {
      this.tabGroups[group] = tab;
    }
    protected _prepareTabs(group: string): Record<string, FoundryApplicationTab> {
      const config = this._getTabsConfig(group);
      return Object.fromEntries((config?.tabs ?? []).map((t) => [t.id, { ...t, group, active: t.id === config?.initial, cssClass: "" }]));
    }
    protected _getTabsConfig(group: string): FoundryTabsConfiguration | null {
      return (this.constructor as typeof ApplicationV2).TABS[group] ?? null;
    }
    protected async _onRender(): Promise<void> {}
    protected _onClose(): void {}
  }
  const HandlebarsApplicationMixin = (Base: typeof ApplicationV2) =>
    class extends Base {
      static PARTS: Record<string, unknown> = {};
      protected _configureRenderParts(): Record<string, unknown> {
        return structuredClone((this.constructor as unknown as { PARTS: Record<string, unknown> }).PARTS);
      }
      protected async _preparePartContext(_id: string, context: object): Promise<object> {
        return context;
      }
    };

  const globals: Record<string, unknown> = {
    CONFIG: { queries: {} },
    game: {
      ready: false,
      version: `${options.generation ?? 14}.371`,
      release: { generation: options.generation ?? 14, build: 371, version: `${options.generation ?? 14}.371` },
      system: { id: options.systemId ?? "pf2e", version: options.systemVersion ?? "8.7.2", title: "Game system" },
      user,
      userId,
      users: Object.assign(collection([user]), { activeGM: isGM ? user : null }),
      actors: Object.assign(collection(actors), { party }),
      modules: collection([moduleEntry]),
      settings: {
        register: (ns: string, key: string, config: FoundrySettingConfig) => settings.set(`${ns}.${key}`, { config, value: config.default }),
        get: (ns: string, key: string) => {
          const entry = settings.get(`${ns}.${key}`);
          if (!entry) throw new Error(`"${ns}.${key}" is not a registered game setting`);
          return entry.value;
        },
        set: async (ns: string, key: string, value: unknown) => {
          const entry = settings.get(`${ns}.${key}`);
          if (!entry) throw new Error(`"${ns}.${key}" is not a registered game setting`);
          if (entry.config.scope === "world" && !isGM) throw new Error("User lacks permission to update Setting");
          entry.value = JSON.parse(JSON.stringify(value));
          entry.config.onChange?.(entry.value);
          return entry.value;
        },
      },
      time: {
        worldTime: 7200,
        components: { year: 0, day: 0, hour: 2, minute: 0, second: 0 },
        calendar: { timeToComponents: (t = 0) => ({ year: 0, day: 0, hour: Math.floor(t / 3600) % 24, minute: Math.floor(t / 60) % 60, second: t % 60 }) },
      },
      ...(options.pf2e ? { pf2e: options.pf2e } : {}),
      i18n: { localize: (k: string) => k, format: (k: string, d?: object) => `${k}${JSON.stringify(d ?? {})}`, has: () => true },
    },
    ui: {
      notifications: {
        info: (message: string) => notifications.push({ level: "info", message }),
        warn: (message: string) => notifications.push({ level: "warn", message }),
        error: (message: string) => notifications.push({ level: "error", message }),
      },
    },
    CONST: { DOCUMENT_OWNERSHIP_LEVELS: { NONE: 0, LIMITED: 1, OBSERVER: 2, OWNER: 3 } },
    Hooks: {
      on: (name: string, fn: Hook) => (hooks.get(name) ?? hooks.set(name, []).get(name)!).push(fn),
      once: (name: string, fn: Hook) => {
        const wrapped: Hook = (...args) => {
          hooks.set(name, (hooks.get(name) ?? []).filter((h) => h !== wrapped));
          return fn(...args);
        };
        (hooks.get(name) ?? hooks.set(name, []).get(name)!).push(wrapped);
      },
      off: () => undefined,
      callAll: (name: string, ...args: unknown[]) => {
        fire(name, ...args);
        return true;
      },
    },
    fromUuidSync: (uuid: string) => actors.find((a) => a.uuid === uuid) ?? null,
    getDocumentClass: () => ({ create: async (data: Record<string, unknown>) => ({ id: "MACRO00000000001", name: String(data.name) }) }),
    foundry: {
      utils: {
        randomID: (() => {
          let n = 0;
          return () => `R${String(++n).padStart(15, "0")}`;
        })(),
        debounce: (fn: Hook, delay: number) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          return (...args: unknown[]) => {
            clearTimeout(timer);
            timer = setTimeout(() => fn(...args), delay);
          };
        },
        escapeHTML: (v: string) => v,
        saveDataToFile: () => undefined,
        isNewerVersion: () => false,
      },
      applications: {
        api: { ApplicationV2, HandlebarsApplicationMixin, DialogV2: class {} },
        handlebars: { loadTemplates: async () => undefined, renderTemplate: async () => "" },
      },
    },
  };
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value);

  return {
    fire,
    hooks,
    notifications,
    settings,
    rendered,
    actors: { valeros, kyra, party },
    module: moduleEntry,
    state: () => settings.get(`${MODULE_ID}.${SETTINGS.state}`)!.value as WorldState,
    async boot() {
      await import("../../src/main.ts");
      fire("init");
      fire("setup");
      (globals.game as { ready: boolean }).ready = true;
      fire("ready");
      await vi.advanceTimersByTimeAsync(500);
    },
    api: () => moduleEntry.api as ActivityManagerApi,
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("startup on a supported world (A1)", () => {
  it("registers settings, the API, the launcher and the party sheet button without errors", async () => {
    const foundry = installFoundry();
    await foundry.boot();

    expect([...foundry.settings.keys()].sort()).toEqual(Object.values(SETTINGS).map((key) => `${MODULE_ID}.${key}`).sort());
    expect(foundry.settings.get(`${MODULE_ID}.${SETTINGS.state}`)!.config).toMatchObject({ scope: "world", config: false });
    expect(foundry.settings.get(`${MODULE_ID}.${SETTINGS.privateNotes}`)!.config).toMatchObject({ scope: "client", config: false });
    expect(foundry.settings.get(`${MODULE_ID}.${SETTINGS.autoAcceptTrackOnly}`)!.config).toMatchObject({ scope: "world", default: false });
    expect(foundry.notifications.filter((n) => n.level !== "info")).toEqual([]);

    const api = foundry.api();
    expect(api.version).toBe(1);
    // 27 sourced pf2e activities plus the module's own house-rule custom project activity.
    expect(api.getActivities()).toHaveLength(28);
    expect(api.getActivities().filter((a) => a.houseRule).map((a) => a.id)).toEqual(["pf2eam.custom-project"]);
    expect(Object.isFrozen(api)).toBe(true);

    // Scene control: a button tool on the token controls.
    const controls = { tokens: { name: "tokens", tools: {} as Record<string, FoundrySceneControlTool> }, notes: { name: "notes", tools: {} } };
    foundry.fire("getSceneControlButtons", controls);
    expect(controls.tokens.tools[MODULE_ID]).toMatchObject({ name: MODULE_ID, button: true, visible: true });
    expect(Object.keys(controls.notes.tools)).toEqual([]);
    // A missing token control must not throw.
    expect(() => foundry.fire("getSceneControlButtons", {})).not.toThrow();

    // Party sheet button: only on party actors, and never throws on odd input.
    const partyButtons: FoundryV1HeaderButton[] = [];
    foundry.fire("getActorSheetHeaderButtons", { actor: foundry.actors.party }, partyButtons);
    expect(partyButtons).toHaveLength(1);
    const characterButtons: FoundryV1HeaderButton[] = [];
    foundry.fire("getActorSheetHeaderButtons", { actor: foundry.actors.valeros }, characterButtons);
    expect(characterButtons).toEqual([]);
    expect(() => foundry.fire("getActorSheetHeaderButtons", null, undefined)).not.toThrow();
  });

  it("opens the manager and reads party members and sheet exploration activities through the adapters", async () => {
    const foundry = installFoundry();
    await foundry.boot();
    await foundry.api().open();

    expect(foundry.rendered).toHaveLength(1);
    const { context, parts } = foundry.rendered[0]!;
    expect(Object.keys(parts)).toEqual(["header", "tabs", "exploration", "downtime", "history", "library"]);
    const view = context.view as ManagerView;
    expect(view.rosters).toEqual([{ key: PARTY, name: "The Party", selected: true }]);
    expect(view.missingMembers).toEqual(["Actor.DELETED000000001"]);
    const members = view.modes.exploration.members;
    expect(members.map((m) => m.name)).toEqual(["Kyra", "Valeros"]);
    // Valeros's sheet lists Scout (the dangling item ID is skipped); nothing is assigned in the module yet.
    expect(members[1]!.native).toMatchObject({ sync: "native-only", activities: ["Scout"] });
    expect(members[0]!.native).toMatchObject({ sync: "none", activities: [] });
    expect((parts.exploration as { mode: { mode: string } }).mode.mode).toBe("exploration");
    expect((parts.downtime as { mode: { mode: string } }).mode.mode).toBe("downtime");
    // Opening the window writes nothing.
    expect(foundry.state()).toEqual({});
  });

  it("shows the system's clock rather than core time, and hides it from players when the system does", async () => {
    // Shaped like PF2e's world clock: creation date plus world time (verified in source and in a running world).
    const created = Date.UTC(2026, 6, 1, 3, 13, 41);
    const pf2e = (playersCanView: boolean) => ({
      worldClock: {
        worldCreatedOn: {
          isValid: true,
          plus: ({ seconds }: { seconds: number }) => ({
            toFormat: (format: string) => (format === "HH:mm" ? new Date(created + seconds * 1000).toISOString().slice(11, 16) : "unexpected-format"),
          }),
        },
      },
      settings: { worldClock: { playersCanView, timeConvention: 24 } },
    });

    const gm = installFoundry({ pf2e: pf2e(false) });
    await gm.boot();
    await gm.api().open();
    // 03:13:41 + 7200 s = 05:13. Core time alone would have said 02:00.
    expect(gm.rendered[0]!.context.clock).toBe("05:13");

    vi.resetModules();
    const hiddenFromPlayer = installFoundry({ isGM: false, pf2e: pf2e(false) });
    await hiddenFromPlayer.boot();
    await hiddenFromPlayer.api().open();
    expect(hiddenFromPlayer.rendered[0]!.context.clock).toBeNull();

    vi.resetModules();
    const shownToPlayer = installFoundry({ isGM: false, pf2e: pf2e(true) });
    await shownToPlayer.boot();
    await shownToPlayer.api().open();
    expect(shownToPlayer.rendered[0]!.context.clock).toBe("05:13");
  });

  it("falls back to the core calendar when the system has no clock", async () => {
    const foundry = installFoundry();
    await foundry.boot();
    await foundry.api().open();
    expect(foundry.rendered[0]!.context.clock).toBe("02:00");
  });

  it("hides the Library tab and part from players", async () => {
    const foundry = installFoundry({ isGM: false });
    await foundry.boot();
    await foundry.api().open({ tab: "library" });
    const { context, parts } = foundry.rendered[0]!;
    expect(Object.keys(parts)).not.toContain("library");
    expect(Object.keys(context.tabs as object)).toEqual(["exploration", "downtime", "history"]);
  });

  it("lets other modules register activities during setup, and not afterwards", async () => {
    const foundry = installFoundry();
    const definition = {
      id: "my-module.fortify",
      labelKey: "MYMOD.Fortify",
      mode: "downtime" as const,
      kind: "project" as const,
      duration: { type: "gm-set" as const },
      statistics: [],
      targets: "none" as const,
      prerequisiteKeys: [],
      overlap: "exclusive" as const,
      feats: [],
      secrecy: "public" as const,
      rules: { publication: "House rule", remaster: false, compendiumUuid: null },
      automation: "auto-apply" as const,
      resolution: "rolled" as const,
      houseRule: true,
    };
    foundry.hooks.set(`${MODULE_ID}.registerActivities`, [(api) => (api as ActivityManagerApi).registerActivity(definition)]);
    await foundry.boot();

    const registered = foundry.api().getActivities().find((a) => a.id === "my-module.fortify");
    expect(registered).toMatchObject({ origin: "external", automation: "track-only", resolution: "manual", houseRule: true });
    expect(() => foundry.api().registerActivity({ ...definition, id: "my-module.late" })).toThrowError(/only be registered during startup/);
  });
});

describe("startup on a Starfinder 2e world", () => {
  it("starts without warnings and registers only sf2e activities", async () => {
    const foundry = installFoundry({ systemId: "sf2e", systemVersion: "1.7.2" });
    await foundry.boot();
    expect(foundry.notifications.filter((n) => n.level !== "info")).toEqual([]);
    const activities = foundry.api().getActivities();
    // 29 SF2e activities and the module's own custom project (a house rule, paid in credits).
    expect(activities).toHaveLength(30);
    expect(activities.every((a) => a.id.startsWith("sf2e.") || a.id === "pf2eam.custom-project")).toBe(true);
    expect(activities.filter((a) => a.id.startsWith("sf2e.")).every((a) => a.rules.compendiumUuid?.startsWith("Compendium.sf2e.actions.Item."))).toBe(true);
    const ids = activities.map((a) => a.id);
    expect(ids).toContain("sf2e.install-upgrade");
    expect(ids).not.toContain("sf2e.identify-alchemy");
    expect(ids.some((id) => id.startsWith("pf2e."))).toBe(false);
  });

  it("warns when the sf2e version differs from the one audited, naming sf2e", async () => {
    const foundry = installFoundry({ systemId: "sf2e", systemVersion: "1.8.0" });
    await foundry.boot();
    const warnings = foundry.notifications.filter((n) => n.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.message).toContain('"system":"SF2e"');
    expect(warnings[0]!.message).toContain('"audited":"1.7.2"');
  });

  it("matches a sheet activity against the sf2e compendium, and tracks an sf2e-only activity end to end", async () => {
    const foundry = installFoundry({ systemId: "sf2e", systemVersion: "1.7.2" });
    await foundry.boot();
    await (game.settings.set(MODULE_ID, SETTINGS.autoAcceptTrackOnly, true) as Promise<unknown>);
    for (const [actor, activityId] of [
      [foundry.actors.valeros, "sf2e.scout"],
      [foundry.actors.kyra, "sf2e.install-upgrade"],
    ] as const) {
      await actor.setFlag(MODULE_ID, PROPOSAL_FLAG_KEYS.exploration, {
        schema: 1, id: foundry.actors.valeros === actor ? "PROPOSAL00000001" : "PROPOSAL00000002", mode: "exploration", activityId, baseAssignmentId: null, baseRevision: null, note: "", createdWorldTime: 7200,
      });
    }
    await vi.advanceTimersByTimeAsync(1500);

    const assignments = Object.values(foundry.state().rosterStates[PARTY]!.assignments);
    expect(assignments.map((a) => a.activityId).sort()).toEqual(["sf2e.install-upgrade", "sf2e.scout"]);
    expect(assignments.find((a) => a.activityId === "sf2e.install-upgrade")).toMatchObject({ start: 7200, due: 7800 });
    expect(assignments.every((a) => a.sourceRule.publication === "Starfinder Player Core")).toBe(true);

    await foundry.api().open();
    const view = foundry.rendered.at(-1)!.context.view as ManagerView;
    const valeros = view.modes.exploration.members.find((m) => m.name === "Valeros")!;
    expect(valeros.native).toMatchObject({ sync: "in-sync", activities: ["Scout"] });
    // Starfinder sources are not labelled "Remaster".
    expect(view.library).toHaveLength(30);
    expect(view.library.filter((row) => row.source !== "House rule (GM-defined project)").every((row) => row.remaster === false && row.source === "Starfinder Player Core")).toBe(true);
  });

  it("does not accept a pf2e activity ID in an sf2e world", async () => {
    const foundry = installFoundry({ systemId: "sf2e", systemVersion: "1.7.2" });
    await foundry.boot();
    await (game.settings.set(MODULE_ID, SETTINGS.autoAcceptTrackOnly, true) as Promise<unknown>);
    await foundry.actors.valeros.setFlag(MODULE_ID, PROPOSAL_FLAG_KEYS.exploration, {
      schema: 1, id: "PROPOSAL00000001", mode: "exploration", activityId: "pf2e.treat-wounds", baseAssignmentId: null, baseRevision: null, note: "", createdWorldTime: 7200,
    });
    await vi.advanceTimersByTimeAsync(1500);
    expect(foundry.state()).toEqual({});
  });
});

describe("startup on an unsupported world (A1)", () => {
  it.each([
    ["a different system", { systemId: "dnd5e" }, "PF2EAM.Gate.wrongSystem"],
    ["a different Foundry generation", { generation: 13 }, "PF2EAM.Gate.wrongGeneration"],
  ])("does nothing on %s except tell the GM why", async (_label, options, key) => {
    const foundry = installFoundry(options);
    await foundry.boot();
    expect(foundry.settings.size).toBe(0);
    expect(foundry.module.api).toBeUndefined();
    expect(foundry.hooks.get("getSceneControlButtons") ?? []).toEqual([]);
    expect(foundry.hooks.get("getActorSheetHeaderButtons") ?? []).toEqual([]);
    expect(foundry.hooks.get("updateActor") ?? []).toEqual([]);
    expect(foundry.notifications).toHaveLength(1);
    expect(foundry.notifications[0]).toMatchObject({ level: "error" });
    expect(foundry.notifications[0]!.message).toContain(key);
  });

  it("stays silent for players on an unsupported world", async () => {
    const foundry = installFoundry({ systemId: "dnd5e", isGM: false });
    await foundry.boot();
    expect(foundry.notifications).toEqual([]);
  });
});

describe("proposal round trip through the real wiring (A4)", () => {
  it("a player's request becomes a flag on their own actor and changes no state", async () => {
    const foundry = installFoundry({ isGM: false });
    await foundry.boot();
    const id = await foundry.api().submitProposal({ rosterKey: PARTY, actorUuid: VALEROS, activityId: "pf2e.avoid-notice" });

    expect(foundry.actors.valeros.flags[MODULE_ID]![PROPOSAL_FLAG_KEYS.exploration]).toEqual({
      schema: 1,
      id,
      mode: "exploration",
      activityId: "pf2e.avoid-notice",
      baseAssignmentId: null,
      baseRevision: null,
      note: "",
      createdWorldTime: 7200,
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(foundry.state()).toEqual({});
    // Not their character: refused before anything is written.
    await expect(foundry.api().submitProposal({ rosterKey: PARTY, actorUuid: KYRA, activityId: "pf2e.search" })).rejects.toMatchObject({ code: "not-permitted" });
    expect(foundry.actors.kyra.flags[MODULE_ID]).toBeUndefined();
  });

  it("with review required (the default), a pending proposal is left for the GM", async () => {
    const foundry = installFoundry();
    await foundry.boot();
    await foundry.actors.valeros.setFlag(MODULE_ID, PROPOSAL_FLAG_KEYS.exploration, {
      schema: 1, id: "PROPOSAL00000001", mode: "exploration", activityId: "pf2e.avoid-notice", baseAssignmentId: null, baseRevision: null, note: "", createdWorldTime: 7200,
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(foundry.state()).toEqual({});
    expect(foundry.actors.valeros.flags[MODULE_ID]![PROPOSAL_FLAG_KEYS.exploration]).toBeDefined();
  });

  it("with automatic acceptance on, the active GM applies a track-only proposal once, at world time, and clears it", async () => {
    const foundry = installFoundry();
    await foundry.boot();
    await (game.settings.set(MODULE_ID, SETTINGS.autoAcceptTrackOnly, true) as Promise<unknown>);
    await foundry.actors.valeros.setFlag(MODULE_ID, PROPOSAL_FLAG_KEYS.exploration, {
      schema: 1, id: "PROPOSAL00000001", mode: "exploration", activityId: "pf2e.scout", baseAssignmentId: null, baseRevision: null, note: "", createdWorldTime: 7200,
    });
    await vi.advanceTimersByTimeAsync(1000);

    const state = foundry.state();
    const assignments = Object.values(state.rosterStates[PARTY]!.assignments);
    expect(assignments).toHaveLength(1);
    expect(assignments[0]).toMatchObject({ actorUuid: VALEROS, activityId: "pf2e.scout", status: "active", start: 7200, due: null });
    expect(state.processedProposals).toEqual(["PROPOSAL00000001"]);
    expect(foundry.actors.valeros.flags[MODULE_ID]![PROPOSAL_FLAG_KEYS.exploration]).toBeUndefined();

    // More actor updates and time passing must not apply it again.
    foundry.fire("updateActor", foundry.actors.valeros, { name: "Valeros" }, {}, "GMUSER0000000001");
    await vi.advanceTimersByTimeAsync(1000);
    expect(Object.values(foundry.state().rosterStates[PARTY]!.assignments)).toHaveLength(1);
    expect(foundry.state().history.filter((h) => h.kind === "proposal-accepted")).toHaveLength(1);
  });

  it("a forged proposal is never applied automatically", async () => {
    const foundry = installFoundry();
    await foundry.boot();
    await (game.settings.set(MODULE_ID, SETTINGS.autoAcceptTrackOnly, true) as Promise<unknown>);
    await foundry.actors.valeros.setFlag(MODULE_ID, PROPOSAL_FLAG_KEYS.exploration, {
      schema: 1, id: "PROPOSAL00000001", mode: "exploration", activityId: "pf2e.avoid-notice", baseAssignmentId: null, baseRevision: null, note: "", createdWorldTime: 7200,
      actorUuid: KYRA,
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(foundry.state()).toEqual({});
  });
});
