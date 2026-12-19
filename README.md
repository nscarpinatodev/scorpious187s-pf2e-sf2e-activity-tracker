# Scorpious187's PF2e & SF2e Activity Manager

A Foundry VTT v14 module for the Pathfinder Second Edition (`pf2e`, Remaster rules) and
Starfinder Second Edition (`sf2e`) systems. It gives a GM and players one window for choosing,
scheduling and resolving exploration and downtime activities per party.

**Status: 0.1.0, an early release.** Development phases 1–6 are implemented for PF2e and partly
tested in Foundry (three runtime QA runs on Foundry 14.371 / PF2e 8.7.2, with gaps). **SF2e is track
only and has not been tested in Foundry.** See `docs/IMPLEMENTATION-STATUS.md`.

## What it does

Both systems:

- Tracks who is doing which exploration or downtime activity, per party or GM-defined roster.
- Lets players propose activities for characters they own; a GM accepts or rejects.
- Schedules work in three lanes per character (travel, task, downtime), with queueing and GM
  overrides that are logged. Timed tasks become due from the world clock. The GM can preview and
  advance the clock once for everyone. Moving the clock backwards is recorded, never undone.
- Gives each character their own downtime days.
- Keeps a history of every change, with category filters and export.

PF2e only:

- **Assisted activities:** Treat Wounds, Refocus, Repair, Identify Magic, checks during travel,
  Earn Income, Craft, Subsist, Treat Disease, Create Forgery, Learn a Spell, Long-Term Rest and
  Retraining. Checks are rolled with the system's own roller on the GM's client. The module shows
  what would change and changes characters, items and coins only when the GM clicks Apply.
- **Encounter handoff:** Avoid Notice, Scout and Defend prepared for the start of an encounter.
- **Secret checks:** nothing is posted to chat by default; details stay in GM-only browser storage.
- **Custom projects (house rules):** GM-defined templates with phases, costs and rewards.

Everything else is labelled "Track only". Feats and variants the module does not handle are shown
to the GM as decisions. See `docs/RULES-TRACEABILITY.md`.

## Requirements

- Foundry VTT 14 (audited and tested against 14.371)
- PF2e system (audited and partly tested against 8.7.2) or SF2e system (audited against 1.7.2, not tested)
- [Scorpious187's Module Library](https://github.com/nscarpinatodev/scorpious187s-lib) 0.3.0 or later, for
  update notifications. Foundry offers to install it with this module. No other modules required

## Install

In Foundry's **Install Module** dialog, paste this manifest URL:

```
https://github.com/nscarpinatodev/scorpious187s-pf2e-sf2e-activity-tracker/releases/latest/download/module.json
```

Then enable "Scorpious187's PF2e & SF2e Activity Manager" in a world. To install a local build instead: `npm install`, `npm run
build`, then copy `dist/` to `<Foundry user data>/Data/modules/pf2e-activity-manager`.

**Upgrading from a development build:** the first change after the upgrade saves the old state in
`stateBackups` before replacing it. See `docs/MIGRATION-RECOVERY.md`.

## Use

The full walkthrough for GMs is in [`docs/GM-GUIDE.md`](docs/GM-GUIDE.md). In short:

1. Open the manager from the Token controls, the party sheet's "Activities" button, the launch
   macro (Library tab), or `game.modules.get("pf2e-activity-manager").api.open()`.
2. Pick a roster. Assign activities in the Exploration and Downtime tabs (GM), or propose them for
   your own character (player).
3. GM: preview and advance the clock; grant and work downtime days; roll or enter a check; review
   the preview; Apply.
4. GM: anything that failed or needs a hand-made change appears under "Changes that need you".
5. Custom projects: Library tab (templates), then start a project and assign work in the Downtime tab.

Use a disposable world for testing, and work through `docs/MANUAL-QA.md`.

## What players can see

Foundry sends all world data to every connected browser. The module's activity state, including
job rates, cooldowns, project templates and progress, is readable by every player. Secret check
details are never stored there. See `docs/COMPATIBILITY.md`, section 1.

## Build

```
npm install
npm run check      # lint, typecheck, tests, build
npm run package    # writes package/pf2e-activity-manager.zip
npm run release:dry  # every release check and the release files, without publishing
npm run release      # tag, push to main and publish the GitHub release (tools/release.mjs)
```

To validate `module.json` against a local Foundry installation's own schema:

```
npm run validate:manifest -- "C:/Program Files/Foundry Virtual Tabletop/resources/app"
```

or set `FOUNDRY_APP_DIR` to that folder.

## Documentation

| File | Contents |
|---|---|
| `docs/GM-GUIDE.md` | How the module works at the table, from the GM's side |
| `docs/IMPLEMENTATION-STATUS.md` | What exists, test results, gaps, owner decisions |
| `docs/COMPATIBILITY.md` | Tested versions per system and platform limits, including secret checks |
| `docs/API-AUDIT.md` | Every Foundry and system API used, where it was verified, and its risk |
| `docs/RULES-TRACEABILITY.md` | Rules source and implementation status per activity and calculator |
| `docs/MANUAL-QA.md` | Runtime test checklist and the recorded runs |
| `docs/MIGRATION-RECOVERY.md` | Upgrading, backups, reset and checking state |
| `docs/RELEASE-CHECKLIST.md` | Steps and decisions before any release |
| `docs/EXTENSION-API.md` | Public API for other modules |
| `CHANGELOG.md` | Changes |

Project specifications are in the repository root (`PRODUCT-SPEC.md`, `TECHNICAL-SPEC.md`,
`RULES-SPEC.md`, `ACCEPTANCE-TESTS.md`, `AGENTS.md`, `prompts/`).

## License and attribution

The module's code and documentation are released under the MIT License (`LICENSE`).

This module uses trademarks and/or copyrights owned by Paizo Inc., used under Paizo's Community
Use Policy (paizo.com/licenses/communityuse). We are expressly prohibited from charging you to use
or access this content. This module is not published, endorsed, or specifically approved by Paizo.
For more information about Paizo Inc. and Paizo products, visit paizo.com.

Pathfinder Remaster mechanics are used under the ORC License; the ORC Notice and the attribution
notices are in `NOTICES.md`.

The module contains no artwork from Paizo or the PF2e system and no copied rules text. It names
activities from the systems' compendiums by their document IDs, and copies numeric tables (income,
DCs, Learning a Spell costs) from the PF2e system's source, as recorded in `src/rules/tables.ts`.
