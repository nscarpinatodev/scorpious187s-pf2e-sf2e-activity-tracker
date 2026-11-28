# Acceptance tests

Automate pure rules and scheduler cases; exercise document mutations with mocked adapters AND real disposable-world QA. Fixture inputs must cite verified rule/table rows. Record actual test status and skipped reasons; mocks never establish compatibility.

## A. Foundation & user interface
- A1: Clean v14/PF2e test world installs and launches; correct manifest and no console errors; unsupported system exits gracefully.
- A2: GM opens manager through UI and launch macro; two players see only permitted characters and public activity data. Party A and B remain isolated. Reopening/reloading preserves valid assignments. Deleted UUIDs display recoverable warnings.
- A3: Keyboard navigation, resize, light/dark themes, localized labels; no global CSS collisions. Party integration failure leaves standalone UI functional.
- A4: Proposed action passes through GM review; forged actor UUID, stale revision, malformed numbers, unauthorized writes and secret reads fail safely. Test with actual non-GM client, not merely simulated UI.

## B. Clock & state
- B1: Three PCs simultaneously start ten-minute tasks. One advance moves world time by 600 seconds, not 1800; all eligible tasks become due once.
- B2: A PC cannot schedule conflicting substantive tasks; explicit feat exception/GM override is logged. Sequential tasks with a 10+20 minute duration finish at distinct boundaries; starting mid-interval does not credit prior time.
- B3: Duplicate clicks, concurrent GMs, stale requests, refresh after roll, disconnect after payment and external forward/rewind do not silently replay irreversible operations. Inject failure after each mutation and test reconcile workflow. Rewind warns rather than refunding or undoing unrelated state.
- B4: Seven days awarded to four PCs yields seven days each, not 28 days of world advancement; allocation-only mode leaves world clock unchanged. No overbooking or negative days.

## C. Native checks
- C1: With no other modifiers, total DC+10 / DC / DC-1 / DC-10 yields critical success / success / failure / critical failure. Natural 20 and 1 shift one degree and clamp, including extreme totals. Verify native degree adjustments and Assurance behavior separately.
- C2: Roll reflects actual skill rank, item/status/circumstance modifiers, target context and relevant native rule elements. No fake d20+modifier implementation. Native action with side effect produces one mutation, never a second module mutation.
- C3: Secret result, DC, total, hidden item label and history are inaccessible from non-GM UI, chat, socket traffic and readable documents. Only allowed public narrative is shared.

## D. Exploration
- D1: Treat Wounds baseline all degrees, selected DC tiers and toolkit/target eligibility. Success and crit success correct dice and bonus, wounded removal only as permitted; critical failure correct damage. Cap healing and respect native dying/HP behavior.
- D2: Immunity begins from rule-defined start, not completion; ordinary one-hour test allows next treatment at t+3600, rejects at t+3599. Failed attempt still applies cooldown. Test Continual Recovery, Ward Medic, Assurance and other supported feats using sourced fixtures; unsupported variants warn and require review.
- D3: Refocus restores one point per valid interval without exceeding cap; maxed pool cannot produce further resources; repeats use Remaster eligibility. Verify no extra slot recovery.
- D4: Repair uses correct item/DC and HP/hardness behavior; missing/destroyed item fails safely. Identify Magic secret success/failure does not leak or identify incorrectly.
- D5: Scout uses applicable circumstance bonus without duplicate stacking; Avoid Notice uses actual observer context and native initiative policy, not universal pass. Search never reveals hidden target automatically. Encounter transition handles suspended work and one-time handoffs.

## E. Downtime
- E1: Earn Income: all four outcomes and actual proficiency/task-level rows tested; critical success next-level boundary; failure rate and critical failure verified. Multiple workdays use persisted rate without extra rolls. Duplicate payout blocked; exact copper totals.
- E2: Craft: ordinary formula/no-formula duration, feat/tool/access/level validation, correct batch price and material escrow. Verify failure and critical-failure loss, partial refund, success/crit success daily reduction, immediate pay vs additional days, cost floor zero, and final delivery once. Test insufficient funds, deleted item, interrupted work and failure between payment and creation.
- E3: Subsist, Retrain, Treat Disease, Long-Term Rest, Learn a Spell supported paths tested against source; incomplete variants clearly manual, no automatic irreversible changes. Retrain completion does not delete character features.
- E4: Custom project two contributors progress simultaneously, correct per-degree increments, phase dependency validation and capped completion. Repeated receipt does not duplicate progress/rewards. Invalid import (cycles, negative values, unknown types, executable code) rejected without corrupting existing projects.

## F. Packaging and upgrade
- F1: Reproducible install/build/test commands; clean output ZIP contains module.json at root and required assets; no node_modules, credentials, test-world data or proprietary assets.
- F2: Upgrade migration preserves prior assignments/projects and is repeat-safe; backup/export and migration failure recovery documented.
- F3: Runtime QA matrix records exact Foundry/PF2e versions, GM/player checks, secret privacy, restart, conflicts and manual fallbacks. Test with other activity/time modules disabled first; optional compatibility matrix separately. Do not advertise untested compatibility.

## Release gate

Every advertised automated activity passes its associated tests and rule traceability review; manual-only activities explicitly labeled. No unresolved critical duplication, permission, secret-data or destructive migration bugs. Build/lint/typecheck/unit suite pass. Manual Foundry QA is recorded; if runtime unavailable, mark release unverified and do not claim ready for production.
