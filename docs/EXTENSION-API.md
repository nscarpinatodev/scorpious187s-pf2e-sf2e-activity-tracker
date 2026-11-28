# Extension API (version 1)

Last updated: 2026-11-28.

Status: implemented and unit-tested against a simulated Foundry. `api.open()` was used in a
running PF2e world (`MANUAL-QA.md`, Run 1); the other methods have not been exercised from another
module in a running world. The surface is small on purpose; `api.version` changes if it breaks.

```js
const api = game.modules.get("pf2e-activity-manager")?.api;
```

The API is available from the `init` hook onward on supported worlds (Foundry v14, `pf2e` or
`sf2e` system). On unsupported worlds it is `undefined`. The object is frozen. The same API is
offered in both systems; what it returns differs by system (each system has its own activity list).

## Permission model

The API gives a caller nothing the current user does not already have.

- Reads are limited to what that user can see in the manager.
- `submitProposal` creates a request for a GM to review. It cannot change activity state.
- There is no method that performs a GM action, rolls a check, applies an outcome, or moves the clock.
- Nothing in the API exposes GM private notes or secret check records. Those live only in GM
  browsers (`COMPATIBILITY.md`, section 1). Everything the API returns is public data.

## Methods

### `api.version: number`

Currently `1`.

### `api.open(options?): Promise<void>`

Opens the manager window. `options.rosterKey` selects a roster (a party actor UUID, or
`roster:<id>` for a custom roster) if the user can see it. `options.tab` is one of
`"exploration"`, `"downtime"`, `"history"`, or `"library"` (GM only).

This is what the launch macro runs:

```js
game.modules.get("pf2e-activity-manager")?.api?.open();
```

### `api.getActivities(): ActivityDescriptor[]`

Plain-data descriptions of every registered activity: `id`, `labelKey`, `mode`, `kind`,
`duration`, `statistics`, `targets`, `prerequisiteKeys`, `overlap`, `feats`, `secrecy`, `rules`,
`automation`, `resolution`, `houseRule`, `origin`. Contains no functions. The result is a copy.

`automation` is `"assisted"` for the PF2e activities the module rolls and applies (and for
`pf2eam.custom-project`), and `"track-only"` for everything else, including every SF2e activity.

### `api.submitProposal({ rosterKey, actorUuid, activityId }): Promise<string>`

Asks for an activity on an actor **the current user owns**. Writes a proposal onto that actor for
GM review and resolves to the proposal ID. Rejects with an error whose `code` is, for example,
`not-permitted`, `not-a-member` or `unknown-activity`. Proposals for assisted activities are never
auto-accepted, whatever the world setting.

### `api.registerActivity(definition): void`

Adds an activity definition. **For trusted module code only**: it takes JavaScript objects from
code already running with full access. It is not a way for users to enter definitions, and the
module never evaluates user-supplied code.

- Only during startup. Call it from the `pf2e-activity-manager.registerActivities` hook, which
  fires during `setup` with the API as its argument. After `ready` it throws.
- The definition is validated; an invalid one throws with the list of problems.
- External definitions are stored as `origin: "external"`, `automation: "track-only"`,
  `resolution: "manual"`, whatever they declare. The API offers no way to register a planner, so
  an external activity is never rolled or applied. It is labelled "Added by another module".
- Set `houseRule: true` for anything that is not rules as written.
- Check `game.system.id` yourself and register only activities that exist in that system.

```js
Hooks.once("pf2e-activity-manager.registerActivities", (api) => {
  if (game.system.id !== "pf2e") return;
  api.registerActivity({
    id: "my-module.fortify-keep",          // "<namespace>.<slug>", lowercase
    labelKey: "MYMODULE.FortifyKeep",      // a key in your own localization file
    mode: "downtime",                      // "exploration" | "downtime"
    kind: "project",                       // "continuous" | "timed" | "trigger" | "project"
    duration: { type: "gm-set" },          // or { type: "continuous" } / { type: "fixed", seconds: 600 }
    statistics: [],
    targets: "none",                       // "none" | "creature" | "item" | "gm-decides"
    prerequisiteKeys: [],
    overlap: "exclusive",
    feats: [],
    secrecy: "public",                     // "public" | "secret" | "gm-decides"
    rules: { publication: "My campaign", remaster: false, compendiumUuid: null },
    automation: "track-only",
    resolution: "manual",
    houseRule: true,
  });
});
```

For GM-defined downtime projects, prefer custom project templates (Library tab), which need no code.

### `api.onStatusChange(listener): () => void`

Calls `listener(status)` after activity state changes. Returns a function that unsubscribes.
`status` is a fresh copy, already limited to what the current user can see:

```ts
{
  revision: number,
  assignments: { rosterKey: string, actorUuid: string, activityId: string, mode: string, status: string }[]
}
```

Only current (not finished or cancelled) assignments are included.

## Hooks

| Hook | When | Arguments |
|---|---|---|
| `pf2e-activity-manager.registerActivities` | Once, during `setup`, on supported worlds | `api` |

## User queries (not part of the API)

The module registers two `CONFIG.queries` handlers for GM-to-GM sharing of secret records:
`pf2e-activity-manager.secretPull` and `pf2e-activity-manager.secretPush`. They refuse any sender
the server does not report as a GM. They are internal: do not call them from other modules.

## Not part of the API

Module settings, the shape of stored state, actor flags used for proposals, document receipts
(`flags.pf2e-activity-manager.receipts` and `.receipt`), the template export format, CSS class
names and template paths are internal and may change without notice.
