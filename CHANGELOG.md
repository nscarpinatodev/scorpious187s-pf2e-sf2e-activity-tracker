# Changelog

All notable changes to this module.

## Unreleased

- **Now requires Scorpious187's Module Library** (`scorpious187s-lib` 0.3.0 or later). Foundry
  offers to install it when you install or update this module. It tells a GM when a newer version of
  this module is out; nothing else about the module changes.

## 0.3.1 — 2026-12-13

- **Fixed: a player's plan that keeps an accepted activity and adds another could not be accepted.**
  The GM's Accept failed with "That task is no longer on the calendar" (accepted activities with no
  days worked were deleted before the new days were applied), so the player stayed at "Waiting for
  the GM". Activities the new plan still uses are now kept.
- **The GM always knows what players have sent.** Before, a request showed only in that
  character's row, on the tab for its kind, in the party that was selected, and a downtime plan only
  inside the calendar window; nothing announced either. Now:
  - **Waiting for you**, at the top of the Activity Manager on every tab, lists every activity
    request and downtime plan from every party, each with a **Show** button that goes to where it
    is answered (the right party and tab, or the calendar on that character's tab).
  - When a request or plan arrives, the GM gets a notification and a chat card only GMs see, which
    stays in the chat log. A request that was accepted automatically says so the same way.
  - A GM who logs in while requests are waiting gets a notification that stays until dismissed.
  - The Downtime calendar button shows how many plans are waiting, and the calendar marks those
    characters' tabs **Plan waiting** and opens on one of them.
- A long "Changes that need you" list now scrolls in its own box instead of squeezing the tabs out
  of the window.
- **Fixed: long dialogs ran off the screen with no scroll bar.** The "Run downtime" preview for a
  large party could be taller than the window, hiding its button. Its list of characters now
  scrolls, with the clock choice and the button kept in view, and the dialog is wider. Every other
  dialog of the module scrolls too when it is taller than the screen.
- **The player is told what the GM decided.** Accepting or rejecting a plan posts a chat card to
  the character's players, with a notification. After an accept, the player's calendar shows the
  accepted activities instead of the old draft (which could be sent again by mistake, proposing the
  same activities twice).

## 0.3.0 — 2026-11-29

- **SF2e credits.** In an SF2e world money is shown, entered and paid in credits: income goes onto
  the character's credstick (one is created if needed), and costs come off credsticks, then UPBs,
  each change with its receipt so it happens once.
- **SF2e Earn Income is assisted**, with SF2e's own Income Earned table (Starfinder Player Core pg.
  186), not PF2e's. It runs on the downtime calendar too, which now shows in SF2e.
- **Custom projects in SF2e**, in credits, with SF2e's skills (Computers, Piloting) in the template
  editor and four SF2e examples: Fund an expedition, Endow an institution, Back a business
  (investments: per the Starfinder GM Core they change the setting and pay no interest, so their
  rewards are notes) and Starship refit.
- **Cost of living** (both systems, each from its own GM Core): pick a standard of living for a
  character on the Downtime tab; each downtime day that passes costs a seventh of the weekly rate,
  taken after the day's income. Days on Subsist are free.
- **Downtime events** (both systems): choose a roll table on the Downtime tab and how often (once a
  week or once a month, module settings); an event is drawn for each character as the days pass and
  whispered to the GMs.
- **Average progress** (both systems): Earn Income's "Long stretch" option lets a failed check be
  tried again after a week or a month of work.
- **Work sounds last as long as the time skip**: the clips loop and fade out when Calendaria's
  cinematic ends (or after one cinematic panel's length when no cinematic plays), instead of
  playing their whole length.
- **Starfinder work sounds**: SF2e worlds get their own clips (3D printers and CNC machines,
  servos and drills, a plasma cutter and a welder, lab equipment, keyboards and computer chatter, a
  nightclub, a starship's hum; 31 clips), chosen from a listening page; PF2e keeps its own. New kinds of work:
  Performance and Piloting. In SF2e the day's second clip is the city around the work (skycar
  flybys, crowds and streets, a neon hum, a station announcement), with a setting to turn it off. Earn Income jobs now remember their
  skill, so Work days sound like the job.
- **NPC crews on projects** (house rule): put an NPC to work on a project phase; it banks a
  work-day for every day the world clock moves on, while the party is away. When a check is due the
  GM is told and makes it (rolled for the NPC, or entered); days keep banking meanwhile. A crew moves
  on to the next phase, starting it from the stockpile, and halts with a reason when it cannot (no
  materials, phase full, too few contributors, nothing open). Resume when fixed.
- World state schema 7 (`living`, `crews`). Older states are upgraded on the next change.

## 0.2.0 — 2026-11-29

- **SF2e, tested in Foundry for the first time** (SF2e 1.7.2, track only). Fixed: a player's roll
  from a check request was never picked up in SF2e (the system keeps a roll's check context under
  `flags.sf2e`, not `flags.pf2e`), so the GM waited forever; Hero Point rerolls had the same
  problem. The downtime calendar button, the Projects section and the project templates are no
  longer shown in SF2e, where they could not run anything. Work sounds now play for SF2e downtime
  activities. The Library no longer says checks cannot be rolled in SF2e: they roll with the
  system and are recorded.
- **Calendaria's cinematic** plays only for clock moves longer than 10 minutes.
- **Calendar dates:** the downtime calendar shows each character's days as a month-style calendar
  with the world's real dates (Calendaria's calendar when it is active, otherwise the system's world
  clock), plus a whole-party view. Players who may not see the world clock see day numbers.
- **Checks as the days come** (setting): a calendar can run until a day needs a check, stop, ask for
  it, and carry on. Earn Income is paid for each part.
- **Calendaria:** when active, the clock moves with its cinematic time skip, and downtime days end at
  dawn of the next day, one skip per day.
- **Work sounds:** short CC0 sounds of work (sawing, hammering, the anvil, bubbling, pages) play for
  everyone as downtime days pass, chosen by the day's work or at random, with 0.3 s fades and a
  volume setting for each user. GMs can use folders of their own sounds.
- World state schema 5.
- **Requests that replace work:** a player's request for a character whose current work it cannot
  queue behind used to be stuck, labelled with an untranslated "lane-busy" key. The row now says
  accepting replaces the current work, and **Accept** asks the GM for a reason, which is logged.
- **Craft:** the item to craft is dragged onto the dialog (from a sheet, the Items directory or a
  compendium) instead of pasting its UUID. Feats, spells and other non-items are refused.
- **Crafted items stack:** delivery now adds to a matching stack the character already has, as the
  system's own crafting does, and makes the item identified and sized for the crafter. An item
  dragged in from a sheet no longer brings its container or carrying state with it. Still exactly
  once: the receipt is on the stack and on the character.
- **Result cards** for a rolled, non-secret downtime check now show the total, the DC and the
  degree.
- **Projects, reworked:** phases now need a number of work-days; everyone working on a phase adds
  their own days, so more helpers finish it sooner without moving the world clock. Each check covers
  a configurable number of work-days and scales them by degree (configurable percentages).
  Materials (coins and items) come from a per-project **stockpile** that party members put things
  into from their sheets; **Start phase** uses them. Phases can require a skill rank, a level, a
  feat, or a tool held or worn. A form-based **template editor** with drag and drop replaces the JSON
  editor. Old templates and projects are converted (world state schema 4).
- **Downtime calendar:** plan several days of downtime per character, one activity per day (Earn
  Income, Craft, Long-Term Rest, Subsist, Treat Disease, Retraining, Learn a Spell), with Fill all
  days. Planning the days grants them. Every check the days need is gathered first (players roll
  their own from the system's check request); then all the days run at once after a preview. Each
  task's changes apply on their own. Unfinished Craft and Retraining carry over to the next calendar.
- **Players plan their own days** on the calendar and send them to the GM, who accepts or rejects.
- **Income goes onto the sheet automatically** as Earn Income days are worked; no Pay out step.
- **Crafted items go into the inventory automatically** once nothing is left to pay.
- **Result cards:** every downtime result and calendar run is posted in chat to the GMs and the
  character's players.
- **Earn Income checks go to the player** by default when one is connected, and are never secret.
- World state schema 3 (calendars). Older module versions leave it read-only.
- **Earn Income fixes:** downtime days worked before the job's check now earn at the rate the check
  sets (they were dropped, so a job could finish with 0 cp). **Resolve** on a running job no longer
  asks for a roll it then ignored; it finishes the job and its preview shows the days worked, the
  rate and the total.
- **Hero Point rerolls:** a rolled check can be rerolled before it is applied, with a Hero Point,
  a Mythic Point, or keep new/lower/higher. Reroll from the check's chat card (the player or the
  GM) or with the preview's new **Reroll** button; the system rerolls and spends the point, and the
  preview updates to the kept roll. Secret checks with no chat card can be rerolled from the preview.
- **Ask the player to roll:** the resolve form can post the system's own check request to the
  character's players and take their roll into the preview. Secret checks use the system's secret
  roll, so the player's roll is blind. Only the requested roll is accepted.
- Added `docs/GM-GUIDE.md`, a walkthrough of the module at the table for GMs.
- The Library's activity list no longer says every activity is track only.

## 0.1.0 — 2026-11-28

First release. MIT License; Paizo notices in `NOTICES.md`. Verified for Foundry 14.371 with PF2e
8.7.2; SF2e 1.7.2 is supported at the tracking level and not yet tested.

### Systems

- `pf2e`: Phases 1–6 below. Runtime-tested in part on Foundry 14.371 / PF2e 8.7.2.
- `sf2e`: tracking, proposals, history and the scheduler only. Every SF2e activity is track only.
  **Not tested in Foundry.**

### Added

- Works with PF2e Automations (Treat Wounds immunity), PF2e Avoid Notice (Raise a Shield for
  Defend) and PF2e Toolbelt (identifying items): where one is active, the module leaves that part
  to it and lists it in the Library tab. None is required.

- Activity tracking per party actor or GM-defined roster; player proposals with GM review;
  history with export; the manager window; launchers (token controls, macro, party sheet button);
  a public API (`docs/EXTENSION-API.md`). Both systems.
- Scheduler: travel, task and downtime lanes per character; queueing; overriding busy work with a
  logged reason; timed tasks that become due from the world clock; clock preview and a single
  advance; rewind detection (recorded, never undone); per-character downtime days; cooldowns.
- Operations ledger: every document change is planned and written to state first, carries a
  receipt on the changed document, and runs strictly in order. Failed, uncertain and manual steps
  wait for a GM ("It happened", "Skip", "Retry", "Continue applying").
- Checks rolled with PF2e's own roller on the GM's client. Secret checks post nothing by default;
  their details stay in GM-only browser storage, shared between GMs through Foundry user queries.
  Optional setting to post the system's blind card, with its leak explained.
- PF2e exploration, assisted: Treat Wounds, Refocus, Repair, Identify Magic, checks during travel,
  and an encounter handoff (Avoid Notice, Scout, Defend).
- PF2e downtime, assisted: Earn Income, Craft, Subsist, Treat Disease, Create Forgery, Learn a
  Spell, Long-Term Rest, Retraining.
- PF2e custom projects (house rules): templates with phases, costs and rewards; a JSON template
  editor; import and export; four example templates; history filters by category.
- State schema 2, with an in-memory upgrade from schema 1.

### Fixed during testing

See `docs/IMPLEMENTATION-STATUS.md`, "Changelog of defects fixed during Phase 7 testing", and
`docs/MANUAL-QA.md` for the runtime runs.

### Upgrade notes

- Schema-1 state is upgraded in memory and written as schema 2 on the first change. **No automatic
  backup is made.** Copy your state first (`docs/MIGRATION-RECOVERY.md`).
- After the upgrade is written, an older build sees the state as "newer" and is read-only.

### Known limitations

See `docs/IMPLEMENTATION-STATUS.md`, "Known gaps and limitations".
