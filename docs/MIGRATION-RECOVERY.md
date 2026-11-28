# Migration and recovery guide

Last updated: 2026-11-28. Applies to module 0.1.0 (working tree), state schema 2.

All commands below are for a **GM's** browser console (F12), in the world concerned. Try anything
destructive in a disposable copy of the world first.

```js
const MOD = "pf2e-activity-manager";
```

## Where the module keeps data

| Data | Where | Who can read it | Backed up by the module |
|---|---|---|---|
| Activity state: rosters, assignments, history, downtime budgets, cooldowns, operations, project templates, projects | World setting `state` | Every client | Before the first write after an upgrade, and by "Back up and start fresh" |
| Backups of state | World setting `stateBackups` (latest 3) | Every client | — |
| Pending player proposals | Actor flags `proposal-exploration`, `proposal-downtime` | Every client | No |
| Step receipts | Flags on the changed actors and items (`receipts`, `receipt`) | Every client | No (they are part of those documents) |
| Secret check records | Client setting `secretRecords` (this browser only) | That GM only | No; other connected GMs hold copies |
| GM private notes | Client setting `privateNotes` (this browser only) | That GM only | No |

Foundry's own world backups (Setup screen) include the world settings and documents, but not
client settings.

## Schema versions

| Schema | Module | What it holds |
|---|---|---|
| 1 | Phase 1 builds | Rosters, assignments (track only), history, proposals handled |
| 2 | Current | Adds lanes, durations, downtime budgets, outcomes, the operations ledger, cooldowns, the last world time seen, project templates and projects |

On every load the module reads the stored value and reports one of:

| Status | Meaning | What the manager does |
|---|---|---|
| empty | Nothing stored yet | Starts fresh |
| ok | Current and valid | Normal |
| migrated | Older schema, upgraded in memory | Normal; the upgraded state is written on the next change |
| newer | Written by a newer module version | **Read-only** for everyone. No recovery button |
| corrupt | Fails validation | **Read-only** for everyone. GMs see the reason and "Back up and start fresh" |

Loading never writes and never discards what it cannot read. Running the upgrade on its own output
changes nothing, so a repeated upgrade is safe.

## Upgrading from schema 1 to schema 2

What happens:

1. On load, schema-1 state is upgraded **in memory**. Nothing is written yet. Every client does
   this independently; all of them see the same result.
2. The first change a GM makes (any change, including the clock sync the active GM runs at
   startup when something is due) writes the upgraded state as schema 2.
3. The upgrade adds the new fields with empty values and keeps everything else. Lanes for existing
   assignments are set from a fixed list of the timed activities that existed under schema 1;
   every other exploration activity becomes a travel activity; downtime stays downtime. A timed
   task's duration is taken from its stored start and due time.

**Before that first write, the module saves the stored schema-1 value, exactly as it was, in
`stateBackups`** (with `reason: "before-migration"`). Only the latest 3 backups are kept, so
export it if you want to keep it longer. You can also make your own copy before you install the new
version:

```js
// With the OLD module version still installed and the world open:
const raw = game.settings.get(MOD, "state");
foundry.utils.saveDataToFile(JSON.stringify(raw, null, 2), "application/json", `pf2eam-state-v${raw.schemaVersion}-r${raw.revision}.json`);
```

Also make a Foundry world backup from the Setup screen.

Runtime check, 2026-11-28 (PF2e 8.7.2): stored schema-1 state at revision 32 with 14 assignments
was upgraded and written as schema 2 at revision 33 on the first write. Nothing was lost.

### Going back to an older module version

After schema-2 state is written, a schema-1 build sees "newer" state and becomes read-only. To go
back, restore the schema-1 copy you made (see "Restoring a copy by hand"), then install the older
build. Anything done since the upgrade is lost.

## Checking state

```js
const s = game.settings.get(MOD, "state");
({ schema: s.schemaVersion, revision: s.revision, rosters: Object.keys(s.rosterStates ?? {}).length,
   history: s.history?.length, operations: Object.keys(s.operations ?? {}).length,
   projects: Object.keys(s.projects ?? {}).length, templates: Object.keys(s.projectTemplates ?? {}).length });
```

The console also prints the schema version on startup:
`pf2e-activity-manager | ready (state schema v2, 28 activities)` (PF2e).

Operations that need a GM:

```js
Object.values(game.settings.get(MOD, "state").operations ?? {})
  .filter((op) => op.status === "applying" || op.status === "failed-partial")
  .map((op) => ({ id: op.id, kind: op.kind, status: op.status, steps: op.steps.map((st) => `${st.id}: ${st.status}`) }));
```

Receipts on one actor (replace the UUID):

```js
const actor = fromUuidSync("Actor.xxxxxxxxxxxxxxxx");
actor.flags[MOD]?.receipts;                                        // HP, focus, initiative changes
actor.items.filter((i) => i.flags[MOD]).map((i) => ({ name: i.name, flags: i.flags[MOD] }));  // coins, effects, items
```

Backups held:

```js
game.settings.get(MOD, "stateBackups").map((b) => b.savedAt);
```

## Interrupted or failed changes

Every document change is a step of an operation, written to state before the first change. If a
GM's browser closes mid-way, a step fails (for example insufficient funds), or a step is manual,
the operation appears under **"Changes that need you"** at the top of the manager, for GMs only.
Steps run strictly in order: nothing after a failed, uncertain or manual step runs until a GM
decides.

| Button | Use it when |
|---|---|
| Continue applying | The operation was interrupted. Each step checks its own receipt first, so a step that already happened is not repeated |
| It happened | You checked the sheet and the change is really there (or you made it by hand) |
| Skip | The change should not happen. For a custom project cost this waives the cost |
| Retry | Fix the cause first (for example, add the coins), then try the step again |

Not tested at runtime: reloading in the middle of an operation and then continuing.

## Read-only states

**Newer state.** Update the module to the version that wrote it. There is no recovery button,
because writing could destroy data the older version does not understand.

**Corrupt state.** A GM sees the reason in the manager. Options:

1. Find the cause (the reason names the path that failed validation) and fix it in a copy, then
   restore it (below).
2. Or use **"Back up and start fresh"** (GM only, shown only for corrupt state).

## What "Back up and start fresh" does

After a confirmation dialog:

1. Saves the stored value, exactly as it is, into `stateBackups` with a timestamp. Only the latest
   3 backups are kept; the oldest is dropped.
2. Only then writes an empty schema-2 state.

Afterwards the manager no longer shows: custom rosters, assignments, history, downtime budgets,
cooldowns, operations, project templates and projects. Party actors still appear as rosters.

It does **not** touch: actors, items and coins (healing, effects, crafted items and payments that
already happened stay), receipts on documents, player proposals on actors, secret records, or GM
private notes. Operations that were in progress are gone from the ledger; any of their steps that
already ran stay done, and nothing is re-applied, because new operations have new IDs. Check those
characters by hand. Leftover player proposals may show again; reject them if they are not wanted.

Export project templates first if you can (Library tab, Export), so they can be imported again.

## Restoring a copy by hand

Destructive: this replaces the current state for everyone. Use it only when the manager is
read-only or you have decided to throw away the current state. Copy the current value first.

```js
// From a backup the module made:
const backups = game.settings.get(MOD, "stateBackups");
await game.settings.set(MOD, "state", backups.at(-1).value);

// Or from a file you saved, pasted in as text:
await game.settings.set(MOD, "state", JSON.parse(`<paste the file contents here>`));
```

Every client reloads the value. If it is schema 1, it is upgraded again on load. If it still fails
validation, the manager stays read-only and shows the reason.

## Secret records and private notes

Both live in one GM's browser. They are not in Foundry's world backups.

- A GM on a new browser receives secret records from GMs who are connected when they log in, and
  new records from connected GMs as they are made. If the only GM holding a record clears site
  data, the record is lost.
- To keep a copy: `foundry.utils.saveDataToFile(JSON.stringify(game.settings.get(MOD, "secretRecords")), "application/json", "pf2eam-secret-records.json")`.
  Treat that file as secret: it holds hidden DCs and results.
- GM private notes are not shared with other GMs at all.
