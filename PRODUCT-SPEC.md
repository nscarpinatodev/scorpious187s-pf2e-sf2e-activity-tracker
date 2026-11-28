# Product specification

## Goal

Give a GM and players a single place to choose, schedule, resolve and review exploration and downtime activities; automatically calculate rules-backed outcomes where supported. It must work in conventional dungeon crawls, overland travel and multi-day downtime, including custom collaborative settlement/fortress projects. Do not require a particular setting or campaign.

## Access and layout

Provide an independent ApplicationV2 window with a discoverable launch control and macro API. Integrate a button or tab into the native party sheet if a stable v14/PF2e extension point is verified. Do not replace the system sheet; the standalone manager must remain usable if sheet integration fails. Support multiple parties, explicit party selection, membership changes and actors not in a party through an explicit GM-selected roster. Scope CSS to module root; support Foundry dark/light, keyboard navigation, clear focus, responsive sizing, accessible progress text, tooltips and reduced motion. No remote fonts or CDN dependencies.

Tabs:
- Exploration: party members, portrait, active travel activity, timed task, remaining time, applicable skill/target, eligibility, effect/cooldown, resolution status. GM controls: start/pause/cancel; advance 10 min/1 hour/custom; preview due tasks; resolve selected/all; enter encounter; refresh. Distinguish continuous activities from timed checks and trigger-only events.
- Downtime: available time/calendar interval, per-actor assignments, ongoing projects, progress, materials, remaining cost, next decision, roll status. GM awards or schedules days, bulk assigns/advances, reviews checks/rewards, manages shared projects. Players choose skills/items, submit intentions, see owned/public results.
- History: timestamped operation IDs, actor/target, activity, duration, roll or manual status, degree (if visible), applied deltas, override reason, failed/recovery state. Filter/export player-safe history separately from GM history.
- Library/Settings (GM): custom activity templates, editable DC and duration policies, automation policy, supported feat status, world time settings, migrations/export. Show provenance and explicit house-rule labels.

## Gameplay flows

1. GM opens manager for party. Players choose continuous activities (Search, Scout, Avoid Notice, etc.), GM sees choices live. Native exploration flags/effects are read/reconciled if supported; conflicting external changes must be visible.
2. After combat, GM schedules concurrent Treat Wounds, Repair and Refocus across different characters. Validate overlap, target eligibility, tools and cooldowns; show preview of the elapsed time (10 minutes, not 30). Advance world time once; mark tasks due, then resolve once. An unresolved task is not automatically successful.
3. On encounter start, transition continuous exploration intentions into explicitly previewed encounter handoffs; no automatic hostile initiative, indiscriminate detection rolls or token revelation. Consume only the relevant one-time effects; don't stack with native handling.
4. GM grants or schedules seven downtime days. Players choose Craft, Earn Income, Subsist, Retrain or custom project tasks. The timeline uses parallel actor allocations, not summed party-days; show conflicting assignments, prerequisites, remaining costs and daily check cadence.
5. GM reviews native check results, confirms state-changing outcomes (default), or manually adjudicates. State updates are logged and deduplicated. Players see only their permitted results.
6. On reload or GM disconnect, resume queues and display incomplete transactions; do not silently reroll, double charge, duplicate healing or advance time again.

## Automation levels

Per activity and world policy: track only, assisted (native roll + outcome proposal), and auto-apply verified effects when explicitly enabled. GM controls secret checks and can override DC/duration/outcome with required reason; log RAW vs override. Never automatically mutate critical or ambiguous state merely because a time interval elapsed.

## Custom project editor

GM defines named projects with description, phases/dependencies, eligible skill choices, fixed/level-based/GM DC, duration and check cadence, per-degree progress increments, optional costs and rewards (typed currency/items/notes), progress target, required contributors, visibility and interruption policy. Support shared progress with individual time budgets, no duplicate contributions, deterministic completion and manual rewards. Validate finite values, valid item references and acyclic dependencies; safe JSON export/import with schema validation. No executable user-provided JavaScript or arbitrary macro execution in v1. Example templates: fortification repair, construction, research and supply procurement; templates are illustrative house-rule projects, not RAW.

## Non-goals for v1

No complete travel simulator, automatic map pathfinding, kingdom subsystem, generic campaign manager, encounter combat automation, every class/skill feat, legacy crafting variants, external server, or arbitrary script builder. Provide hooks for expansion without advertising unsupported automation.
