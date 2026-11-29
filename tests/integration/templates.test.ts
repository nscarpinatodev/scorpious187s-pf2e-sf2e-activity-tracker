import { readFileSync } from "node:fs";
import Handlebars from "handlebars";
import { describe, expect, it } from "vitest";
import { assignActivity } from "../../src/domain/operations.ts";
import type { RosterSnapshot, Viewer } from "../../src/domain/visibility.ts";
import { buildManagerView, type ManagerView, type SlotProposal, type ViewInput } from "../../src/ui/manager/view-model.ts";
import { customProjectActivity } from "../../src/rules/project-planner.ts";
import { actor, contextFactory, emptyState, GM_USER, KYRA, makeRegistry, PARTY_A, PLAYER_ONE, proposal, roster, VALEROS, currentIn } from "../fixtures/helpers.ts";

/**
 * Renders the real .hbs templates with the real view model, using the Handlebars library and the
 * shipped English strings. Foundry's own `localize` helper is replaced by an equivalent lookup.
 *
 * This proves the templates compile, bind to the fields the view model actually produces, and
 * escape untrusted text. It does not prove they look right inside Foundry: that is manual QA.
 */

const lang = JSON.parse(readFileSync(new URL("../../lang/en.json", import.meta.url), "utf8")) as Record<string, unknown>;

function lookup(key: string): string {
  let node: unknown = lang;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null) return key;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string" ? node : key;
}

function localize(key: string, data?: Record<string, string | number>): string {
  return lookup(key).replace(/\{(\w+)\}/g, (match, name: string) => (data && name in data ? String(data[name]) : match));
}

const hbs = Handlebars.create();
// Like Foundry's helper: hash arguments fill the {placeholders}.
hbs.registerHelper("localize", (key: unknown, options?: { hash?: Record<string, string | number> }) => localize(String(key), options?.hash));

function template(name: string): Handlebars.TemplateDelegate {
  return hbs.compile(readFileSync(new URL(`../../templates/${name}`, import.meta.url), "utf8"), { strict: false });
}

const registry = makeRegistry();
const HOSTILE = `<img src=x onerror="alert(1)">`;

function build(viewer: Viewer, overrides: Partial<ViewInput> = {}): ManagerView {
  const ctx = contextFactory();
  const members = [VALEROS, KYRA];
  let state = assignActivity(emptyState(), { rosterKey: PARTY_A, actorUuid: KYRA, activityId: "pf2e.treat-wounds", memberUuids: members }, ctx.next(), registry).state;
  state = assignActivity(state, { rosterKey: PARTY_A, actorUuid: VALEROS, activityId: "pf2e.scout", note: HOSTILE, memberUuids: members }, ctx.next(), registry).state;
  const rosters: RosterSnapshot[] = [
    roster(PARTY_A, `Party ${HOSTILE}`, [
      actor(VALEROS, `Valeros ${HOSTILE}`, { isOwner: true, canObserve: true, nativeExploration: [{ itemId: "i1", name: `Scout ${HOSTILE}`, sourceUuid: null }] }),
      actor(KYRA, "Kyra", { isOwner: viewer.isGM, canObserve: true }),
    ]),
  ];
  const valerosCurrent = currentIn(state, PARTY_A, VALEROS, "exploration")!;
  const proposals: SlotProposal[] = [
    { actorUuid: VALEROS, slot: "exploration", raw: proposal({ baseAssignmentId: valerosCurrent.id, baseRevision: 0, note: HOSTILE }), attestedUserId: PLAYER_ONE },
  ];
  return buildManagerView({
    state,
    storeStatus: "ok",
    storeProblem: null,
    canWrite: viewer.isGM,
    rosters,
    selectedRosterKey: PARTY_A,
    viewer,
    policy: "party",
    registry,
    proposals,
    worldTime: 1000,
    capabilities: viewer.isGM
      ? [{ id: "native-rolls", labelKey: "PF2EAM.Capability.nativeRolls", available: false, detailKey: "PF2EAM.Capability.notImplemented" }]
      : [],
    privateNotes: {},
    localize,
    userName: (id) => (id === PLAYER_ONE ? `Sam ${HOSTILE}` : "GM"),
    formatTimestamp: () => "1 Jan 2026, 00:00",
    showWorldClock: true,
    formatWorldClock: () => "03:14",
    ...overrides,
  });
}

const tab = (id: string) => ({ id, group: "primary", active: true, cssClass: "active" });
const GM: Viewer = { userId: GM_USER, isGM: true };
const PLAYER: Viewer = { userId: PLAYER_ONE, isGM: false };

describe("templates render with the real view model", () => {
  it("header: roster picker and GM roster controls", () => {
    const html = template("manager/header.hbs")({ view: build(GM), clock: "14:20" });
    expect(html).toContain("data-roster-select");
    expect(html).toContain(`value="${PARTY_A}" selected`);
    expect(html).toContain('data-action="newRoster"');
    expect(html).toContain("14:20");
    expect(html).not.toContain('data-action="recoverState"');
  });

  it("header: the clock is left out entirely when the viewer may not see it", () => {
    const html = template("manager/header.hbs")({ view: build(PLAYER, { showWorldClock: false }), clock: null });
    expect(html).not.toContain("pf2eam-clock");
    expect(html).not.toContain("<time");
  });

  it("tabs: real buttons, so the sections are reachable from the keyboard (found in runtime QA)", () => {
    const html = template("manager/tabs.hbs")({
      tabs: {
        exploration: { id: "exploration", group: "primary", active: true, cssClass: "active", label: "PF2EAM.Tab.exploration", icon: "fa-solid fa-compass" },
        history: { id: "history", group: "primary", active: false, cssClass: "", label: "PF2EAM.Tab.history" },
      },
    });
    expect(html.match(/<button type="button"/g)).toHaveLength(2);
    expect(html).not.toContain("<a ");
    expect(html).toContain('data-action="tab" data-group="primary" data-tab="exploration"');
    expect(html).toMatch(/data-tab="exploration"\s+aria-pressed="true"/);
    expect(html).toMatch(/data-tab="history"\s+aria-pressed="false"/);
    expect(html).toContain("Exploration");
    expect(html).toContain('aria-label="Activity Manager sections"');
  });

  it("header: players get no roster management controls", () => {
    const html = template("manager/header.hbs")({ view: build(PLAYER), clock: "14:20" });
    expect(html).not.toContain('data-action="newRoster"');
    expect(html).not.toContain('data-action="deleteRoster"');
  });

  it("header: unreadable state shows the warning and the explicit recovery action to a GM only", () => {
    const corrupt = { storeStatus: "corrupt" as const, storeProblem: "revision is not a number", canWrite: false };
    const gm = template("manager/header.hbs")({ view: build(GM, corrupt), clock: "" });
    expect(gm).toContain('role="alert"');
    expect(gm).toContain("revision is not a number");
    expect(gm).toContain('data-action="recoverState"');
    const player = template("manager/header.hbs")({ view: build(PLAYER, corrupt), clock: "" });
    expect(player).toContain('role="alert"');
    expect(player).not.toContain("revision is not a number");
    expect(player).not.toContain('data-action="recoverState"');
  });

  it("exploration tab (GM): rows, statuses, controls and the automation notice", () => {
    const view = build(GM);
    const html = template("manager/mode-tab.hbs")({ view, tab: tab("exploration"), mode: view.modes.exploration, partId: "x" });
    expect(html).toContain('data-tab="exploration"');
    expect(html).toContain('data-mode="exploration"');
    expect(html).toContain("Assisted activities roll with the system");
    expect(html).toContain("Treat Wounds");
    expect(html).toContain("10 min left on the world clock");
    // Treat Wounds is assisted: its toolkit requirement is checked, not listed for confirming by hand.
    expect(html).not.toContain("healer's toolkit worn or held".replace("'", "&#x27;"));
    expect(html).toContain("Ward Medic");
    expect(html).toContain(`data-actor-uuid="${KYRA}"`);
    for (const action of ["assignOrPropose", "pause", "complete", "cancel", "acceptProposal", "rejectProposal", "privateNote"]) {
      expect(html, action).toContain(`data-action="${action}"`);
    }
    expect(html).not.toContain('data-action="withdrawProposal"');
    // Each lane's base is "assignmentId:revision", so a stale lane is detected per lane.
    expect(html).toMatch(/data-action="assignOrPropose"\s+data-base-assignment-id="[A-Za-z0-9]{16}" data-base-revision="0"\s+data-base-travel="[A-Za-z0-9]{16}:0" data-base-task="" data-base-downtime="">\s*Assign\s*</);
    expect(html).toMatch(/data-base-travel="" data-base-task="[A-Za-z0-9]{16}:0" data-base-downtime=""/);
    // Every option belongs to this mode.
    expect(html).toContain('<option value="pf2e.treat-wounds">');
    expect(html).not.toContain('<option value="pf2e.earn-income">');
  });

  it("exploration tab (player): propose and withdraw only", () => {
    const view = build(PLAYER);
    const html = template("manager/mode-tab.hbs")({ view, tab: tab("exploration"), mode: view.modes.exploration, partId: "x" });
    expect(html).toMatch(/data-action="assignOrPropose"[^>]*>\s*Propose\s*</);
    expect(html).toContain('data-action="withdrawProposal"');
    for (const action of ["pause", "resume", "complete", "cancel", "acceptProposal", "rejectProposal", "privateNote"]) {
      expect(html, action).not.toContain(`data-action="${action}"`);
    }
    // Exactly one activity picker: the player owns one of the two characters.
    expect(html.match(/data-activity-select/g)).toHaveLength(1);
  });

  it("downtime tab: explains per-character day budgets", () => {
    const view = build(GM);
    const html = template("manager/mode-tab.hbs")({ view, tab: tab("downtime"), mode: view.modes.downtime, partId: "x" });
    expect(html).toContain("Each character&#x27;s days are their own");
    expect(html).toContain('data-action="grantDays"');
    expect(html).toContain('data-action="workDays"');
    expect(html).toContain('<option value="pf2e.earn-income">');
    expect(html).not.toContain('<option value="pf2e.scout">');
    expect(html).toContain("No activity chosen");
  });

  it("downtime tab: the calendar and projects only where the system has them (not sf2e)", () => {
    const sf2e = build(GM, { registry: makeRegistry("sf2e"), calendarAvailable: false });
    const html = template("manager/mode-tab.hbs")({ view: sf2e, tab: tab("downtime"), mode: sf2e.modes.downtime, partId: "x" });
    expect(html).not.toContain('data-action="openCalendar"');
    expect(html).not.toContain('data-action="startProject"');
    expect(html).toContain('data-action="workDays"');
    expect(template("manager/library.hbs")({ view: sf2e })).not.toContain('data-action="addExampleTemplates"');

    const withRules = makeRegistry("pf2e");
    withRules.register(customProjectActivity());
    const pf2e = build(GM, { registry: withRules, calendarAvailable: true });
    const full = template("manager/mode-tab.hbs")({ view: pf2e, tab: tab("downtime"), mode: pf2e.modes.downtime, partId: "x" });
    expect(full).toContain('data-action="openCalendar"');
    expect(full).toContain('data-action="startProject"');
    expect(template("manager/library.hbs")({ view: pf2e })).toContain('data-action="addExampleTemplates"');
  });

  it("history tab: entries newest first, and an empty state", () => {
    const view = build(GM);
    const html = template("manager/history.hbs")({ view, tab: tab("history") });
    expect(html).toContain("<table");
    expect(html.indexOf("Scout")).toBeLessThan(html.indexOf("Treat Wounds"));
    expect(html).toContain('data-action="exportHistory"');
    const empty = template("manager/history.hbs")({ view: { ...view, history: [], hasHistory: false, historyTotal: 0 }, tab: tab("history") });
    expect(empty).toContain("Nothing recorded yet.");
    expect(empty).not.toContain("<table");
    // A filter that matches nothing says so, and keeps the filter on screen.
    const filtered = template("manager/history.hbs")({ view: { ...view, history: [], hasHistory: false }, tab: tab("history") });
    expect(filtered).toContain("No entries of that kind.");
    expect(filtered).toContain("data-history-filter");
  });

  it("library tab: capability status and every activity with its source", () => {
    const view = build(GM);
    const html = template("manager/library.hbs")({ view, tab: tab("library") });
    expect(html).toContain("Rolling checks");
    expect(html).toContain("Not available yet.");
    expect(html).toContain("Pathfinder Player Core");
    expect(html).toContain("Compendium.pf2e.actionspf2e.Item.1kGNdIIhuglAjIp9");
    expect(html.match(/<tr>/g)!.length).toBe(registry.all().length + 1);
  });

  it("dialogs render", () => {
    const rosterHtml = template("dialogs/roster.hbs")({ name: `Crew ${HOSTILE}`, candidates: [{ uuid: VALEROS, name: `V ${HOSTILE}`, type: "character", checked: true }] });
    expect(rosterHtml).toContain('name="actor"');
    expect(rosterHtml).toContain(`value="${VALEROS}" checked`);
    expect(rosterHtml).not.toContain(HOSTILE);
    const noteHtml = template("dialogs/note.hbs")({ note: `</textarea>${HOSTILE}` });
    expect(noteHtml).not.toContain(HOSTILE);
    expect(noteHtml).not.toContain("</textarea><");
  });
});

describe("untrusted text is always escaped", () => {
  it.each([
    ["GM", GM],
    ["player", PLAYER],
  ])("no template emits raw markup from names, notes or user names (%s view)", (_label, viewer) => {
    const view = build(viewer);
    const rendered = [
      template("manager/header.hbs")({ view, clock: HOSTILE }),
      template("manager/mode-tab.hbs")({ view, tab: tab("exploration"), mode: view.modes.exploration, partId: "x" }),
      template("manager/mode-tab.hbs")({ view, tab: tab("downtime"), mode: view.modes.downtime, partId: "x" }),
      template("manager/history.hbs")({ view, tab: tab("history") }),
      template("manager/library.hbs")({ view, tab: tab("library") }),
    ].join("\n");
    expect(rendered).not.toContain(HOSTILE);
    expect(rendered).not.toContain("<img src=x");
    // Handlebars escapes "=" as well as the angle brackets.
    expect(rendered).toContain("&lt;img src&#x3D;x");
  });

  it("no template uses triple-stash (unescaped) output", () => {
    for (const name of ["manager/header.hbs", "manager/tabs.hbs", "manager/mode-tab.hbs", "manager/history.hbs", "manager/library.hbs", "dialogs/roster.hbs", "dialogs/note.hbs"]) {
      const source = readFileSync(new URL(`../../templates/${name}`, import.meta.url), "utf8");
      expect(source, name).not.toMatch(/\{\{\{/);
    }
  });
});
