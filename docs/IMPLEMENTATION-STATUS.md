# Implementation status

Last updated: 2026-11-29 (version 0.2.0 plus unreleased work: SF2e credits, long downtime). Current phase: **Phase 7 (audit, QA and release preparation).**

| System | State |
|---|---|
| `pf2e` | Phases 1–6 implemented. Two runtime QA runs in Foundry (`MANUAL-QA.md`, "Run 1" and "Run 2"). Several activities and situations are still not tested at runtime (listed below) |
| `sf2e` | **Earn Income assisted** (SF2e's own credits table, with average progress), custom projects in credits (with investment examples), the downtime calendar (Earn Income only), cost of living and downtime events. Everything else track only; no encounter handoff. Runtime-tested in Foundry in Run 11 (track only) and Run 12 (credits, long downtime). Nothing below about PF2e automation applies to SF2e |

Later tasks should start here, then read `API-AUDIT.md`, `COMPATIBILITY.md`,
`RULES-TRACEABILITY.md` and `MIGRATION-RECOVERY.md`.

"Mock" below means tested against hand-written in-memory stand-ins for Foundry and the system.
Mock tests show the module's logic is right; they do not show that Foundry or PF2e behave as
assumed. "Runtime" means seen working in the real software.

## Summary

The module is a party-oriented manager for exploration and downtime activities.

- **Phase 1, foundation:** rosters (party actors and GM-defined rosters), assignments, player
  proposals with GM review, history, the manager window, the public API. Both systems.
- **Phase 2, scheduler and clock:** three lanes per character (travel, task, downtime), queueing,
  overriding with a logged reason, timed tasks that become due from the world clock, clock preview
  and advance, rewind detection, per-character downtime budgets, cooldowns, the operations ledger
  with step receipts, and GM-only secret check records. Both systems for scheduling; checks are
  PF2e only.
- **Phase 3, exploration (assisted, PF2e only):** Treat Wounds, Refocus, Repair, Identify Magic,
  checks made during travel, and the encounter handoff.
- **Phases 4–5, downtime (assisted, PF2e only):** Earn Income, Craft, Subsist, Treat Disease,
  Create Forgery, Learn a Spell, Long-Term Rest, Retraining.
- **Phase 6, custom projects (house rules, PF2e only):** GM-defined project templates, projects
  with phases, contributions, costs and rewards, a JSON template editor, import and export, four
  example templates, and history filters.

"Assisted" means: the module rolls with the system's own roller on the GM's client (or takes a
GM-entered result), shows a preview of every change, and changes documents only after the GM
clicks Apply. Nothing is applied automatically when a timer runs out.

Where the registration happens: `src/main.ts` registers the planners, the custom project activity
and the secret query handlers. Planners and `pf2eam.custom-project` are registered only when
`game.system.id === "pf2e"`. The encounter handoff button is shown only when
`game.system.id === "pf2e"` (`handoffSupported` in `src/ui/manager/manager-app.ts`).

## Tested versions

| Item | Version |
|---|---|
| Foundry VTT (source audited; schema code executed for manifest validation; runtime) | 14.371 |
| PF2e (source audited at tag `pf2e-8.7.2`, commit `42040d8b`; installed bundle checked) | 8.7.2 |
| SF2e (source audited at tag `sf2e-1.7.2`, the same commit; installed compendium read and matched) | 1.7.2 |
| Node.js | 24.15.0 |
| TypeScript / Vite / Vitest / ESLint | 5.9.3 / 8.4.0 / 5.1.2 / 10.16.0 |
| Runtime test inside Foundry, PF2e | Run 1 and Run 2, both 2026-11-28, Foundry 14.371 / PF2e 8.7.2, world "PF2e Bugtest World", other modules active |
| Runtime test inside Foundry, SF2e | Run 11 and Run 12, 2026-11-29, Foundry 14.371 / SF2e 1.7.2 / Calendaria 1.4.11, world "SF2e System Test", GM (and one player in Run 11), other modules active |

## Commands and results (2026-11-28)

| Command | What it does | Result |
|---|---|---|
| `npm install` | Installs dev dependencies. There are no runtime dependencies | OK when last run. Not re-run for this update |
| `npm run lint` | ESLint over source, tests and tools | Pass, 0 problems (re-run for this update) |
| `npm run typecheck` | `tsc --noEmit`, strict | Pass, 0 errors (re-run for this update) |
| `npm run test` | Vitest, unit and integration | **32 files, 937 passed, 3 todo, 0 failed, 0 skipped** (re-run for this update) |
| `npm run build` | Bundles to `dist/scripts/main.js`, copies manifest, templates, styles, lang | Pass (re-run for this update) |
| `npm run validate:manifest -- "<Foundry app dir>"` | Validates `module.json` with Foundry's real `BaseModule` schema | Pass against 14.371 when last run. Needs a local Foundry install (`FOUNDRY_APP_DIR` or an argument). Availability: `UNKNOWN` (expected: no `verified` field) |
| `npm run package` | Builds and zips `dist/` to `package/pf2e-activity-manager.zip` | Pass when last run (18 files including the source map). Not re-run for this update |
| `npm run check` | lint + typecheck + test + build | Pass when last run |

Every one of the 826 tests is a mock test: in-memory fakes for Foundry, the system, documents and
storage. None runs inside Foundry.

The 3 todo tests are known open gaps, written down as tests that do not run yet (the old "SF2e
coins" gap is closed: SF2e pays credits through `src/adapters/credits.ts`):

1. **SF2e encounter handoff.** `planHandoff` only knows PF2e activity IDs and PF2e effect UUIDs,
   so in an SF2e world it would plan nothing (`tests/unit/controller-resolution.test.ts`). The
   handoff button is hidden in SF2e worlds.
2. **Effect durations that are not a whole number of minutes.** A step duration such as 6 seconds
   is dropped and the compendium's default duration kept (`tests/unit/executors.test.ts`). No
   current planner asks for such a duration.
3. **Days spent but the clock not advanced.** With "advance the clock", if another GM moves the
   clock during the write that spends the days, the days stay spent and the clock is not moved:
   `clock-moved` is only detected after the write (`tests/unit/controller-resolution.test.ts`).
   The GM sees the error and can advance the clock by hand.

## What exists

| Area | Files | State |
|---|---|---|
| Manifest | `module.json` | v14 only, `pf2e` and `sf2e`, no `verified`, no author, URLs or license (owner decisions). Description updated to the current scope |
| Toolchain | `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `eslint.config.js`, `tools/` | Working |
| Domain (pure, no Foundry globals) | `src/domain/` | Types, status machine, registry, validation, migrations (schema 1 → 2 → 3 → 4 → 5), downtime calendars (`plans.ts`, `plan-proposals.ts`), operations, scheduler and clock (`clock.ts`), downtime budgets (`downtime.ts`), resolution and the operations ledger (`resolution.ts`), secret records (`secrets.ts`), projects (`projects.ts`, `project-state.ts`, `project-io.ts`) |
| Rules (pure) | `src/rules/` | Built-in activities per system (`builtin.ts`), tables pinned to PF2e 8.7.2 (`tables.ts`), degree of success for hand-entered totals (`degree.ts`), planners (`exploration.ts`, `encounter.ts`, `downtime-planners.ts`, `earn-income.ts`, `craft.ts`, `downtime-misc.ts`, `project-planner.ts`), example templates (`project-templates.ts`) |
| Adapters | `src/adapters/` | Foundry access, system reads, state store, private notes, proposal channel, world time, live readings and system rollers (`runtime.ts`), step executors with receipts (`executors.ts`), GM-only secret store with `User#query` sharing (`secret-store.ts`) |
| Controller | `src/app/controller.ts` | All user-initiated changes, with ports for testing |
| Manager window | `src/ui/manager/`, `templates/`, `styles/` | ApplicationV2: Exploration, Downtime, History (with category filter) and Library tabs; resolve, preview, clock, days and handoff dialogs; "Changes that need you" panel for GMs; project and template views |
| Launchers | `src/ui/launcher.ts`, `src/ui/party-integration/` | Token-controls button, launch macro, party sheet header button |
| Public API | `src/api.ts`, `docs/EXTENSION-API.md` | `open`, `getActivities`, `submitProposal`, `registerActivity`, `onStatusChange` |
| Localization | `lang/en.json` | English. Coverage is tested |
| Tests | `tests/` | 24 files: unit and integration (mock), plus sourced PF2e and SF2e fixtures |

## Design decisions

1. **State lives in one world setting; proposals live in actor flags.** World settings are the only
   store a player cannot write. Actor flags are the only store a player can write that the server
   ties to an actor they own. See `COMPATIBILITY.md`, section 2.
2. **No module sockets.** A socket message is not authentication. The one GM-to-GM channel is
   Foundry's `User#query`, whose sender identity is set by the server (`API-AUDIT.md`).
3. **No secrets in world data.** Foundry sends all world data to every client. Public state stores
   no secret degree, total or DC. Secret check details live in client-scoped GM storage only.
4. **GM review is the default.** Auto-accepting player choices is an opt-in setting, applies only
   to track-only activities with no planner, and runs only on the single active GM's client.
5. **Operations are pure functions with IDs and revisions.** Every state change carries an
   operation ID (replays are no-ops) and a base revision (stale requests are refused).
6. **Document changes go through the operations ledger.** All steps are written to state before
   the first document changes. Each step leaves a receipt on the document it changes, in the same
   update. Steps run strictly in order; a failed, uncertain or manual step stops everything after
   it until a GM decides ("It happened", "Skip", "Retry").
7. **Apply re-checks before writing.** Requirement problems need an override reason; a moved clock
   is refused (`clock-moved`); a secret outcome with no GM-only store is refused (`unsupported`).
8. **Time only makes work start or become due.** It never resolves, rolls or applies anything.
   A rewind is recorded and warned about, never undone.
9. **The system's own tools are used where they fit, and not where they would double an
   outcome.** Checks use `Statistic#roll`; dice use the system's `DamageRoll`; dying creatures and
   damage are left to the system's own chat-card buttons. The system's Earn Income, Craft and
   Create Forgery helpers are not reused (`RULES-TRACEABILITY.md`).
10. **Unreadable or newer state makes the module read-only.** It is never overwritten
    automatically. Reset is an explicit, confirmed GM action that backs up first.
11. **Activity definitions are identified by compendium document ID**, per system.
12. **Custom projects are house rules and public.** GM-only projects are refused because world
    data reaches every browser.
13. **No third-party Foundry typings.** `src/types/foundry.d.ts` declares only what was audited.

## Acceptance tests

Status per `ACCEPTANCE-TESTS.md`. "Runtime" refers to PF2e only. SF2e has no runtime result for any row.

| ID | Status (PF2e) | Evidence | Gap |
|---|---|---|---|
| A1 Install and launch | Mostly met | Manifest passes Foundry's schema. Runtime: loads with no module errors (Run 1, Run 2) | Unsupported-system world not launched. Not run with other modules disabled |
| A2 Opening, visibility, isolation, persistence | Met with one player | Runtime Run 1 and Run 2 | Only one player client connected; the test asks for two |
| A3 Keyboard, themes, localization, CSS scope | Mostly met | Runtime Run 1; static tests | Light theme only approximated; resize by dragging not checked |
| A4 Review path and hostile input | Met on PF2e | Runtime Run 1 from a real player client, plus mock tests | — |
| B1 Parallel ten-minute tasks | Met (mock); partly runtime | Mock: three tasks, one 600 s advance, all due once. Runtime: one Treat Wounds became due after a 10-minute advance and was listed in the preview | Three simultaneous tasks not run in Foundry |
| B2 Conflicts and sequential tasks | Met (mock); partly runtime | Mock: busy lane refused, override with reason logged, 10 + 20 minute queue. Runtime: cooldown refusal and override with a logged reason | Queueing not exercised in Foundry |
| B3 Duplicates, stale, failure injection, rewind | Partly met | Mock: replay suppression, failed writes, failed steps, reconcile, rewind recorded. Runtime: failed payment held and retried; duplicate handoff refused; double clicks act once | Two real GMs, restart mid-operation, disconnect after payment: not run |
| B4 Downtime day budgets | Met (mock and runtime) | Runtime: 7 days granted to each character with the clock unmoved; 3 days worked moved the clock once by 259200 s | Allocation with four characters only in mock |
| C1 Degree of success | Met (mock) | System degree used when rolled; core calculator for hand-entered totals tested at the boundaries | Native degree adjustments and Assurance not tested |
| C2 Native rolls and single mutation | Partly met | Runtime: system rolls for Treat Wounds, Earn Income, Identify Magic, project check; one healing change with one receipt | Modifiers and rule elements not compared in detail |
| C3 Secret data | Met for the case tested | Runtime: secret Identify Magic left no chat message on any client and no total, DC, degree or result text in the player's synced data | Second GM not tested; `secretChatCards` on not tested at runtime |
| D1 Treat Wounds degrees and tiers | Partly met | Runtime: failure and success, expert tier, healing capped, wounded removed. Mock: all degrees and tiers | Critical success, critical failure and dying patient not run in Foundry |
| D2 Immunity from the start | Met | Runtime: effect start set to treatment start; re-treatment refused until start + 3600. Mock: cooldown recorded from the rule-defined start | Continual Recovery, Ward Medic, Assurance not automated (GM decisions) |
| D3 Refocus | Met (mock) | Mock | Not run in Foundry |
| D4 Repair, Identify Magic | Partly met | Runtime: secret Identify Magic. Mock: Repair HP and Hardness | Repair not run in Foundry |
| D5 Scout, Avoid Notice, Search, handoff | Partly met | Runtime: Avoid Notice initiative change with receipt, Defend without a shield applied nothing, duplicate handoff refused | Scout effect not seen at runtime. Initiative is not restored automatically after the encounter |
| E1 Earn Income | Met (mock); partly runtime | Runtime: failure rate, accrual over 3 days, payout once with receipt | Other degrees and ranks mock only |
| E2 Craft | Met (mock) | Mock: lifecycle, costs, failure, delivery once | Not run in Foundry |
| E3 Subsist, Retrain, Treat Disease, Long-Term Rest, Learn a Spell | Met (mock) | Mock | Not run in Foundry |
| E4 Custom projects | Met (mock); partly runtime | Mock: two contributors, cycles, replays, invalid import. Runtime: start, failed then retried cost, critical success progress, player read-only view | Import, export and the template editor not run through the UI |
| F1 Reproducible build and ZIP | Met when last run | `npm run package`; archive checked | License and attribution files missing (owner decision) |
| F2 Upgrade migration | Met for schema 1 → 2; schema 2 → 3 (calendars) upgraded at runtime in Run 7 | Mock: repeat-safe, preserves data. Runtime: stored v1 state (revision 32, 14 assignments) upgraded on the first write (revision 33) | The schema-1 value is saved to `stateBackups` before the first upgraded write (unit-tested; added after Run 2, not re-checked at runtime) |
| F3 Runtime QA matrix | Recorded with gaps | `MANUAL-QA.md` | Clean pass with other modules disabled; two players; second GM; SF2e |

## Changelog of defects fixed during Phase 7 testing

Found by the automated test review (mock tests written by test subagents) and fixed in code, with
regression tests:

1. A Treat Wounds tier accepted object-prototype keys such as `"__proto__"` and `"toString"`. Now
   only the four own tier keys are accepted.
2. A critically failed Identify Magic left a public cooldown, which would show players the attempt
   failed. The wait is now GM-only.
3. Earn Income GM notes (for example "the employer shortens the job") were dropped from the preview.
4. Earn Income checks could be marked secret, although the job's rate is public and reveals the
   degree. Secret Earn Income checks are now refused.
5. Encounter handoff step IDs could collide for two actors whose IDs differ only by letter case.
6. `continueOperation` ran later steps after a failed one. Steps now run strictly in order.
7. A manually entered secret check lost its DC in the GM-only record.
8. Apply ignored requirement problems and clock changes made since the preview.
9. Spending downtime days with "advance the clock" checked the clock port and span only after
   spending. They are now checked first (one narrower case remains: todo 4 above).
10. A duplicate encounter handoff could apply twice.
11. A creation blocked by a hook was reported as success.
12. Removing a condition without the system's condition helpers was reported as success.
13. `planPayment` accepted negative amounts.
14. An override reason given at Apply was not logged.
15. Activities that are always secret could roll their dice publicly.

Found in runtime QA Run 2 and fixed (each re-checked in Foundry unless noted):

1. Assisted activities still used track-only wording (due text, "confirm at the table" requirements).
2. Natural Medicine was listed as not handled. It is now partly handled (Nature accepted).
3. There was no way to finish an active task early. Resolving early now needs a reason, which is logged.
4. A job with no check yet was labelled "Resolve"; it now reads "Roll check".
5. Earn Income defaulted to an untrained skill. Unit-tested; not re-checked at runtime.
6. "Mark finished" on assisted jobs could skip pay.
7. Step errors showed raw codes. Not re-checked at runtime.
8. A second Treat Wounds immunity effect was created next to the first; the existing one is now
   refreshed in place.

## Known gaps and limitations

- **Working with other modules** (`COMPATIBILITY.md`, "Working with other modules"): PF2e Automations,
  PF2e Avoid Notice and PF2e Toolbelt are detected and left their part. Treat Wounds with PF2e
  Automations was runtime-tested (Run 3); the Avoid Notice shield and Toolbelt identify paths are
  unit-tested only. Detection relies on those modules' current setting keys and behaviour, audited
  at the versions listed; a later version could change them.

- **SF2e:** Earn Income, custom projects, the calendar (Earn Income only), cost of living and
  events. Run 11 covered the track-only basics; Run 12 credits paid and charged on credsticks, Earn
  Income with SF2e's table and a retry, cost of living, events, an SF2e project's stockpile and phase,
  and the calendar's activity list. Not run in SF2e: secret checks, a second player, other modules
  disabled, UPB payments (unit-tested only), a full calendar run, project checks and rewards, an NPC
  working a project. SF2e Craft, Learn a Spell and Subsist stay track only.
- **Project crews** (NPC background work): runtime-tested in SF2e (Run 13: banking with the clock,
  a due card, a real NPC roll, moving on to the next phase, a month away, a materials halt and
  Resume). Not run in PF2e (unit tests only), nor with a phase that needs more contributors at
  runtime. Crews advance only on the active GM's client when the clock changes; a clock moved while
  no GM is connected is counted at the next change a GM sees.
- **Long downtime in PF2e** (cost of living, events, Earn Income retry): unit-tested only; not yet
  run in the PF2e world.
- **Cost of living** is charged per day at the weekly rate ÷ 7; month and year rates are shown, not
  charged. In PF2e the book prices short stays at inns instead (a documented simplification).
- **Runtime coverage on PF2e:** not tested in Foundry: Craft, Subsist, Treat Disease, Create
  Forgery, Learn a Spell, Long-Term Rest, Retraining, Refocus, Repair; a second GM; two players
  at once; concurrency; restart in the middle of an operation; template import and export through
  the UI; the template editor. No pass with other modules disabled.
- **Secret checks** need a GM client. Records are per browser and shared only with GMs who are
  connected (`COMPATIBILITY.md`, section 1).
- **Identify Magic on an item:** a success marks the item identified, which its owner can see;
  a critical failure leaves it unidentified. The GM narrates around this.
- **A rolled secret check saves two GM-only records** (one at roll time, one with the outcome).
  Minor; both stay GM-only.
- **Initiative is not restored after an encounter.** The handoff records the previous initiative
  statistic in its receipt; a restore planner exists (`planRestore`) but is not wired to the UI.
  Restore by hand.
- **GM-only custom projects are refused.** Templates and projects are readable by every client.
- **Craft batch size:** the batch calculator (`batchSize`) is not used by the planner; the GM
  enters the quantity.
- The party sheet button depends on a deprecated ApplicationV1 hook.
- Two GMs writing state at the same instant can overwrite each other (`COMPATIBILITY.md`, section 3).
- GM private notes are per browser and not shared between GMs.
- Proposal authorship is unknown after the GM reloads.
- Book page references are not recorded (`RULES-TRACEABILITY.md`).
- English only.

## Owner decisions

Made 2026-11-28 (`RELEASE-CHECKLIST.md`, section 1): MIT License; authors Scorpious187; GitHub
release URLs on the project repository; Paizo Community Use Policy statement and ORC attribution
(`NOTICES.md`); version 0.1.0; title "Scorpious187's PF2e & SF2e Activity Manager"; public
release. Still open: listing the module on foundryvtt.com.

## Next steps

1. Owner decisions above.
2. Runtime QA for the items listed as not tested, with two player clients and a second GM, in a
   disposable world with other modules disabled (`MANUAL-QA.md`).
3. PF2e runtime pass for cost of living, events and the Earn Income retry. SF2e: more runtime QA
   (secret checks, two players, UPBs, a full calendar run); audit SF2e Craft before assisting it.
4. Fix the stale Library capability list and the manifest description.
5. Then follow `RELEASE-CHECKLIST.md`. No push, publication or release without the owner's approval.
