# PF2e Activity Manager — Codex prompt package

Target: Foundry VTT v14 / Pathfinder 2e Remastered. Working module ID: `pf2e-activity-manager`.

## Use this package

1. Create or open the module's Git repository in Codex. Copy the contents of this package into its root (preserve `prompts/`). If the repository already has AGENTS.md, merge instructions rather than overwriting it.
2. Start Codex with the launch prompt in `MASTER-PROMPT.md`. The other documents are specification files, not independent code implementations.
3. Review the compatibility and implementation audit from Phase 0. Then use each phase prompt in order; start a fresh Codex task when appropriate. Keep `docs/IMPLEMENTATION-STATUS.md` current so later tasks can resume without relying on chat history.
4. Use a disposable PF2e test world, not a live campaign, for runtime validation. Do not publish a module or release until manually authorized.

The project is deliberately staged: working scheduling and safe roll resolution first, more complicated Craft and feat interactions next, then extensions and release readiness. Every phase must deliver working code and tests, not just a proposed architecture. A missing API or ambiguous rule is a documented manual-resolution case, not an excuse to fabricate behavior.

## Files

- `AGENTS.md`: standing instructions for Codex across tasks.
- `MASTER-PROMPT.md`: initial build prompt.
- `PRODUCT-SPEC.md`: workflows, UI and requirements.
- `TECHNICAL-SPEC.md`: architecture, persistence, security and APIs.
- `RULES-SPEC.md`: PF2e Remaster activity contracts and verification checklist.
- `ACCEPTANCE-TESTS.md`: tests and definition of done.
- `prompts/01-foundation.md` through `07-release.md`: sequential implementation prompts.

## Decisions made for this package

Module name/ID, TypeScript + lightweight build tooling, party-oriented design, explicit GM approval for state-changing outcomes by default, no external service, and phased delivery are proposed defaults. Reuse existing repository conventions when they meet the requirements. No repository, author, license choice, exact local Foundry installation, or release URLs were supplied. This package does not create or publish the actual module. Compatibility target for investigation: PF2e 8.7.0 / Foundry 14.370 (published package listing checked November 28, 2026); use the actual installed versions when testing, and never claim untested verification.
