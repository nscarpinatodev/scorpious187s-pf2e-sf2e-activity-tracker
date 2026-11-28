# Technical specification

## Platform and toolchain

Use TypeScript, ESM, a lightweight local build (e.g. Vite), a test runner (e.g. Vitest) and native ApplicationV2/Handlebars unless the repo has an equivalent established stack. Bundle runtime dependencies locally. Use a v14 manifest with correct PF2e relationship and compatibility fields verified against the actual schema; package ID `pf2e-activity-manager`. Do not set an invented verified build or release URL. Gate startup on supported system/version and provide actionable warnings. Keep manifest assets and localization files in distribution. No direct core/system modifications.

Sources to inspect (pin exact installed version/tag, not a floating development branch):
- https://foundryvtt.com/api/v14/
- https://foundryvtt.com/api/v14/classes/foundry.helpers.GameTime.html
- https://foundryvtt.com/api/v14/interfaces/foundry.packages.types.ModuleManifestData.html
- https://foundryvtt.com/packages/pf2e
- https://github.com/foundryvtt/pf2e (source, tags and license)
- https://github.com/foundryvtt/pf2e/wiki/Making-a-PC

The package listing checked 2026-11-28 listed PF2e 8.7.0 with Foundry v14.370 verified. This is a research baseline, not a claim that our module has been tested. Confirm the actual local version and exact methods at runtime. Foundry v14 documents `game.time`/GameTime `worldTime`, `advance` and `set`; use public APIs after confirming signatures. Never use wall-clock time as in-game elapsed time.

## Suggested layout

```
module.json
src/{main,settings,api}.ts
src/domain/{types,registry,scheduler,projects,ledger,validation,migrations}.ts
src/rules/{exploration,medicine,crafting,earn-income,downtime,custom}/
src/adapters/{foundry,pf2e,storage,authority,time,chat}.ts
src/ui/{manager,dialogs,party-integration}/
templates/ styles/ lang/en.json
 tests/{unit,integration,fixtures}/
docs/{IMPLEMENTATION-STATUS,RULES-TRACEABILITY,COMPATIBILITY,MANUAL-QA}.md
```
Domain and rule calculators must be pure where possible, independent of browser globals. Native rolls, documents, permissions and time changes are adapter responsibilities. UI never computes money or rules itself. Feature-detect optional native action APIs; expose capability status.

## Registry contract

Each activity definition has stable ID, display localization key, mode, kind (continuous/timed/trigger/project), duration/cadence policy, skill/statistic options, target constraints, prerequisites, overlap policy, relevant feat capabilities, secret/public policy, rules reference, automation capability, validator, native roll preparation and outcome planner. Use typed input schemas. Outcome planner yields proposed effects, warnings and GM decisions rather than writing documents. Use explicit no-check/manual/rolled variants. Track native action side effects: if action already changes a document, receipt reflects native behavior and planner must not repeat it. Use actual native callbacks or structured roll results, never regex over chat markup. Manual roll input and manual outcome must be distinguished.

## Data model (conceptual; validate implementation)

- PartyState: schema version, party/roster UUID, revision, activity/project IDs, settings and allocation windows.
- Assignment: ID, actor UUID, activity ID, mode, inputs, target UUIDs, planned/start/due world time, duration/allocated day slots, status, revision, originating user if verified, source rule, visibility, current operation ID.
- Project: ID, owner/party, phase graph, progress, contributor allocations, receipts, resource escrow, checkpoints, completion/reward state.
- Cooldown: activity/scope key (target/source as rule requires), start and expiry world seconds, source operation, linked effect UUID if supported.
- Operation: unique stable ID, kind, assignment revision, status, intended deltas, per-step receipts, timestamps, sanitized public summary, restricted diagnostic record.

Statuses: proposed → scheduled → active → due → resolving → resolved/needs-adjudication/failed-partial; cancel/pause/interruption supported where legal. Disallow invalid transitions and stale revisions. Use integer copper for money; verify currency conversion and PF2e coin APIs. Do not use floating-point gold or item names as identifiers. Use UUIDs, schema versioning, migrations, safe import/export and bounded history. Handle deleted actors/items and corrupt state without discarding prior data.

## Authority and privacy

GM-owned authoritative documents/storage with actual platform ACLs for private records. Actor/party flags and world settings may be readable by players; do not store secrets there unless proven GM-restricted. Test reads from real non-GM clients. Keep a separate sanitized public projection. Only permitted actors/targets may be selected; native document ownership checked at execution time. Client requests are untrusted proposals: a GM reviews and initiates privileged mutations, or use a verified authenticated authority mechanism if available; no client assertion of sender ID is proof. On multiple GMs, designate a single active processor, reject stale revisions, fail closed on uncertain ownership/failover, and reconcile pending operations before resuming. Do not claim distributed exactly-once guarantees absent platform support.

## Time and transaction semantics

Preview elapsed interval and due work. Use canonical world seconds, advance once per explicit operation for parallel activities; downtime allocation-only mode does not move world time unless explicitly selected. External time advances mark tasks due or update progress according to policy, not reroll or spend again. Handle time rewind with warning and manual reconciliation, not automatic reversal of healing/currency. Track work by actual intervals/checkpoints, not just due date. Pause/interruption respects activity-specific rules. Day boundary/calendar settings must be documented.

Before applying: re-read authoritative state, check permissions, target existence, prerequisites, current resources and revision. Persist operation intent and planned steps; apply native mutations serially; store receipts and reconcile partial failure. Where possible use deterministic absolute updates with expected prior values rather than blind increments. For non-idempotent APIs with uncertain completion, stop and require reconciliation; never retry blindly. Undo only where safe, using explicit compensating operations with conflict checks; do not rewind global time or undo intervening unrelated changes. Public chat summaries must not leak secret rolls.

## Extension API

Expose a small versioned API via module's public API surface: open manager, read permitted activity descriptors, submit proposal, register validated activity definitions for trusted developer code (not arbitrary user scripts), subscribe to sanitized status changes. Document signatures and permission model. Provide a launch macro using the verified API. No secret or privileged execution exposed to unauthorized users.
