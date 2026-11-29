# Manual QA checklist

**Status (2026-11-28): two runs on PF2e, both with gaps. None on SF2e.**

| Run | Date | Foundry | System | Scope | Result |
|---|---|---|---|---|---|
| Run 1 | 2026-11-28 | 14.371 | PF2e 8.7.2 | Phase 1: A1–A4, B (display only), F2 | Pass after eight fixes, with gaps |
| Run 2 | 2026-11-28 | 14.371 | PF2e 8.7.2 | Phases 2–6: migration, clock, Treat Wounds, secret check, downtime, Earn Income, projects, player view, handoff | Pass after eight fixes, with gaps |
| SF2e | — | — | SF2e 1.7.2 | — | **Not run.** The owner will test SF2e later |

Automated tests use in-memory fakes. They cannot show that Foundry enforces permissions, that the
window renders, or that PF2e data looks the way the audit says. This checklist is what establishes
that. Until a clean pass, do not add `compatibility.verified` to `module.json`.

The checkboxes below are left unticked; the result tables at the end are the record. Items marked
**(unverified)** have never been run in Foundry.

## Setup

1. Use a **disposable** world. Never a live campaign.
2. Foundry VTT 14.371, PF2e 8.7.2 (or SF2e 1.7.2 for the SF2e run). Record the exact versions.
3. Disable every other module for the first pass.
4. Build and install: `npm install`, `npm run build`, copy or symlink `dist/` to
   `<Foundry user data>/Data/modules/pf2e-activity-manager`, restart Foundry, enable the module.
5. Users: one Gamemaster, **two** Players (P1, P2), and for the concurrency items a second GM or
   Assistant GM.
6. Actors: a party with two characters (C1 owned by P1, C2 owned by P2); a second party with C3
   (owned by nobody); C4 in no party. For Phases 3–6 give C1 trained Medicine, a healer's toolkit,
   a repair toolkit, a damaged item, an unidentified magic item, a focus pool, some coins, and
   trained Crafting.
7. Use separate browsers or host names (`localhost` and `127.0.0.1`) so every user is connected at once.
8. Keep the browser console (F12) open on every client.

## A1 — Install and launch

- [ ] Module listed; compatibility unknown, not an error.
- [ ] No console errors from `pf2e-activity-manager`.
- [ ] Ready line: `pf2e-activity-manager | ready (state schema v2, 28 activities)` in PF2e (27
      built in plus the custom project activity); `29 activities` in SF2e.
- [ ] No version warning on the audited versions. On other versions a GM warning is expected; record it.
- [ ] In a world on another system: one GM error notification, nothing for players, no launcher.

## A2 — Opening, rosters, visibility, persistence

- [ ] Token-controls button, launch macro (Library tab), `api.open()` and the party sheet
      "Activities" button each open the manager.
- [ ] Rosters: both parties listed, active party first; custom roster create, edit, delete.
- [ ] P1 and P2 each see only their party; pickers only on their own character; no GM controls; no
      Library tab; History filter present.
- [ ] "Only characters they can observe" hides other characters.
- [ ] Reload every client: assignments, history, budgets and projects intact.
- [ ] Deleted party member: the orphaned activity is listed with a working Cancel.

## A3 — Interface

- [ ] Every control reachable by keyboard, focus visible.
- [ ] Resize by dragging; long names wrap; tabs scroll independently.
- [ ] Light and dark themes through the user's own theme setting.
- [ ] No untranslated `PF2EAM.` keys; step errors read as text, not codes.
- [ ] No other window changes appearance.

## A4 — Proposals and authority (real player clients)

Unchanged from Phase 1; see the Run 1 record. Repeat with P2 at the same time as P1.

- [ ] Propose, withdraw, accept, reject, out-of-date proposal refused.
- [ ] From P1's console: writing state or settings, flags on C2, a forged target, malformed numbers
      and markup all fail or are shown as invalid.
- [ ] Auto-accept applies only track-only activities with no planner (for example Detect Magic),
      never an assisted one.

## B — Clock, lanes and downtime (Phase 2)

- [ ] Three characters start a ten-minute task at the same time. Preview "10 minutes" lists all
      three as due. One advance moves the clock 600 s and all three become due once. **(unverified
      with three)**
- [ ] A second task for a busy character is refused; "queue" places it after the first; an
      override with a reason replaces it and the reason is in History. **(queueing unverified)**
- [ ] A task suspends the character's travel activity, which resumes when the task ends. **(unverified)**
- [ ] Rewind the clock: a warning, a History entry, nothing undone.
- [ ] Another GM (or a macro) moves the clock between preview and advance: the advance is refused.
      **(unverified)**
- [ ] Grant 7 days to every character: each has 7; the clock does not move.
- [ ] Work 3 days with "advance the clock": the clock moves exactly 259200 s once; only characters
      with downtime work spend days; nobody goes below 0.
- [ ] Treat Wounds cooldown: re-assigning the same patient before it ends is refused; an override
      with a reason works and is logged.

## C — Checks and secrets

- [ ] A public check posts the system's own card; the degree matches the system's.
- [ ] A secret check (Identify Magic) posts **no** message on any client with `secretChatCards` off.
- [ ] Public state shows degree `null` and "Resolved by the GM."; GM `secretRecords` holds total, DC
      and degree; P1's `secretRecords` is empty.
- [ ] Search P1's synced data for the total, DC, degree and result text:
      `JSON.stringify(game.settings.get("pf2e-activity-manager","state"))`, `game.messages`, actors, items.
- [ ] Turn `secretChatCards` on: the system's blind card is posted, and its data is present on P1's
      client (the documented leak). Turn it off again. **(unverified)**
- [ ] Second GM on a new browser: after login, the secret records from the first GM appear in the
      second GM's `secretRecords`. A record made while the second GM is connected reaches them.
      **(unverified)**
- [ ] With no GM connected, nothing can be rolled or resolved. **(unverified)**

## D — Exploration (Phase 3, PF2e)

- [ ] Treat Wounds, every degree, every tier the healer qualifies for; toolkit and rank refusal;
      healing capped; wounded removed; critical failure damage left as a manual step on the card.
      **(critical success and critical failure unverified)**
- [ ] Dying patient: the healing step is manual and the module changes no HP. **(unverified)**
- [ ] Immunity effect start equals the start of treatment; a second treatment refreshes the
      existing immunity instead of adding a second one.
- [ ] Natural Medicine healer: Nature offered when ranked higher. **(unverified)**
- [ ] Refocus restores 1 Focus Point, never above the maximum; refused with a full pool. **(unverified)**
- [ ] Repair: HP restored by rank, capped; critical failure damage minus Hardness; destroyed or
      missing item fails safely. **(unverified)**
- [ ] Identify Magic: success marks the item identified; failure records a one-day public wait;
      critical failure records no public wait. **(only the success path run)**
- [ ] Encounter handoff: Avoid Notice sets Stealth for initiative with a receipt; Scout adds the
      Scouting effect once per character; Defend without a shield applies nothing; a second handoff
      at the same world time is refused. **(Scout unverified)**
- [ ] After the encounter, restore initiative by hand (not automated).

## E — Downtime (Phases 4–5, PF2e)

- [ ] Earn Income: job check, rate per degree, GM note on failure, accrual over several days,
      payout once with a receipt, payout no longer offered. Default skill is a trained one.
- [ ] Craft: start (materials charged once), setup days, check, extra days or pay the rest,
      delivery once. Insufficient funds, deleted item, failure and critical failure salvage.
      **(unverified)**
- [ ] Subsist, Treat Disease, Create Forgery (secret, no steps), Learn a Spell (cost by degree,
      manual add), Long-Term Rest (HP formula, capped), Retraining (manual checklist, nothing deleted).
      **(all unverified)**

## E4 — Custom projects (Phase 6, PF2e)

- [ ] Add the four examples; each shows "House rule".
- [ ] Start a project; assign two characters to the same phase; work days; each check adds its
      own degree's progress; a second check at the same world time is allowed once days are banked.
      **(two contributors unverified)**
- [ ] Cost with no money: the step fails safely and shows in "Changes that need you"; Retry after
      adding money pays once; Skip waives the cost.
- [ ] Rewards go once, to the character whose check completes the phase. **(unverified)**
- [ ] Template editor: invalid JSON, cycles, unknown keys and code-like strings are refused;
      saving a change needs a higher version. **(unverified)**
- [ ] Import: all or nothing; a same-ID template replaces only with a higher version; export then
      import round-trips. **(unverified)**
- [ ] Player sees the project read-only with progress; no template editing.
- [ ] Starting a GM-only project is refused.
- [ ] History filter by category (assignments, checks, changes, time, projects, admin).

## F — Recovery, restart, concurrency

- [ ] Stored schema-1 state upgrades to schema 2 on the first write; nothing lost.
- [ ] Unreadable state: read-only everywhere; "Back up and start fresh" backs up, then resets.
- [ ] Newer schema: read-only, no recovery button.
- [ ] Reload the GM client in the middle of an operation (after the first step): on return the
      operation is in "Changes that need you"; "Continue applying" finishes it without repeating the
      first step. **(unverified)**
- [ ] Two GMs click the same Apply or handoff at the same moment: only one applies. **(unverified)**
- [ ] Assistant GM without Modify Configuration Settings: read-only with an explanation. **(unverified)**

## SF2e run (separate, not yet done)

Run the whole checklist in an SF2e 1.7.2 world and record it separately, plus:

- [ ] Ready line reports 29 activities; no version warning on 1.7.2.
- [ ] Pickers offer Analyze Environment, Implant Augmentation, Install Upgrade, Livestream and
      Recharge, and not Sustain an Effect, Identify Alchemy or Long-Term Rest.
- [ ] Every activity is track only: no "Roll check", and no character, item or coin is changed.
- [ ] No encounter handoff button; no custom project activity.
- [ ] Treat Wounds and Treat Disease ask for a medkit.
- [ ] Clock preview, advance, downtime days and queueing work as in PF2e.
- [ ] Library tab sources read "Starfinder Player Core", no "Remaster" label.
- [ ] The header clock matches SF2e's world clock.

## Results

| Date | Tester | Foundry | System | Module | Other modules | Section | Result |
|---|---|---|---|---|---|---|---|
| 2026-11-28 | Claude (GM session) | 14.371 | PF2e 8.7.2 | 0.1.0, not loaded | 18 active | Pre-load checks | Pass |
| 2026-11-28 | Claude (GM and one player at once) | 14.371 | PF2e 8.7.2 | 0.1.0, working tree | 18 active | Run 1: A1–A4, B, F2 | Pass after fixes, with gaps |
| 2026-11-28 | Claude (GM and one player at once) | 14.371 | PF2e 8.7.2 | 0.1.0, working tree | Others active (a BBMM prompt appeared) | Run 2: Phases 2–6 | Pass after fixes, with gaps |
| 2026-11-28 | Claude (GM) | 14.371 | PF2e 8.7.2 | 0.1.0, working tree | PF2e Automations 1.4.13, PF2e Avoid Notice 14.0.2, PF2e Toolbelt 3.62.0 and socketlib enabled for the run, then disabled again | Run 3: working with other modules | Pass after fixes |
| 2026-11-28 | Claude (GM and QA Player 2 at once) | 14.371 | PF2e 8.7.2 | working tree after 0.1.0 | Others active | Run 4: player-rolled checks | Pass |
| 2026-11-28 | Claude (GM and QA Player 2 at once) | 14.371 | PF2e 8.7.2 | working tree after 0.1.0 | Others active | Run 5: rerolls | Pass |
| 2026-11-28 | Claude (GM) | 14.371 | PF2e 8.7.2 | working tree after 0.1.0 | Others active | Run 6: Earn Income fixes | Pass |
| 2026-11-28 | Claude (GM and QA Player 2 at once) | 14.371 | PF2e 8.7.2 | working tree after 0.1.0 | Others active | Run 7: downtime calendar, automatic income and delivery, result cards | Pass after fixes |
| 2026-11-29 | Claude (GM) | 14.371 | PF2e 8.7.2 | working tree after 0.1.0 | Others active | Run 8: projects (work-days, stockpile, requirements, editor) | Pass after a fix |
| 2026-11-29 | Claude (GM + QA Player 2) | 14.371 | PF2e 8.7.2 | working tree after 0.1.0 | Others active | Run 9: player view of downtime, requests that replace work, Craft item drop | Pass after fixes |
| 2026-11-29 | Claude (GM + QA Player 2) | 14.371 | PF2e 8.7.2, Calendaria 1.4.11 | working tree after 0.1.0 | Others active | Run 10: calendar dates, checks as the days come, Calendaria dawn skips, work sounds | Pass after fixes |
| 2026-11-29 | Claude (GM + QA Player) | 14.371 | **SF2e 1.7.2**, Calendaria 1.4.11 | 0.2.0 (working tree) | Others active | Run 11: first SF2e run, track only | Pass after fixes |
| 2026-11-29 | Claude (GM) | 14.371 | **SF2e 1.7.2**, Calendaria 1.4.11 | working tree after 0.2.0 | Others active | Run 12: SF2e credits, Earn Income, cost of living, events, average progress, projects, sound length | Pass after fixes |
| 2026-11-29 | Claude (GM) | 14.371 | **SF2e 1.7.2**, Calendaria 1.4.11 | working tree after e7fb3e5 | Others active | Run 13: NPC crews on projects | Pass after a fix |
| 2026-11-29 | Claude (GM) | 14.371 | **SF2e 1.7.2**, Calendaria 1.4.11 | working tree after 732c6f9 | Others active | Run 14: Starfinder work sounds and the city clip | Pass |

## Run 14 — 2026-11-29, Starfinder work sounds (SF2e)

World "SF2e System Test", GM only, after a real click to unlock the browser's audio. One Work day
for Navasi (Earn Income) with the clock moving: the cue named `sounds/sf2e/workshop-steppers.ogg`
and `sounds/sf2e/city-neon.ogg` (cinematic: true); the work clip started at 0.47 s, the city clip
1.2 s later, both looping; both began their fade at 5.72 s and Calendaria's cinematic ended at
6.05 s. Pass. Navasi's job was started before jobs recorded their skill, so it sounded like the
workshop; a new Piloting or Performance job was not run (unit-tested only). The owner chose 18
clips on a listening page of 48 candidates, then asked for the 13 marked "Maybe" too: 31 clips.

## Run 13 — 2026-11-29, NPC crews on projects (SF2e)

World "SF2e System Test", GM only. State upgraded from schema 6 to 7 on the first change.

| Check | Result |
|---|---|
| Add NPC worker | Pass. The dialog listed NPCs first (outside the party), the project's started phase, its skills, the party for rewards, "move on" ticked. Eclipse Engineer on "Outfit the expedition" (Society), rewards to Navasi; the crew row read "0 work-days banked; the next check covers 1 (society)" |
| Banking with the clock | Pass. `game.time.advance` by 3 days (outside the module): banked 3, status "Check due", one GM-only card "3 checks are due on Outfit the expedition: society, DC 16" |
| Rolled check | Pass. "Make the check", rolled with the system for the NPC: 6 against DC 16, critical failure; card "+0 work-days" (a setback cannot go below 0) |
| Entered checks and moving on | Pass after a fix. Five entered successes finished the phase; the NPC moved on to "The expedition is away" (no materials, already open). The card did not say so; it now names the phase moved to |
| A month away | Pass. 30 days: 30 work-days banked, one card "4 checks are due on The expedition is away: society" (7-day checks, DC set by the GM) |
| Materials halt and Resume | Pass. A new "Back a business" project with Akata: three successes finished "Draw up the plan", then "Halted: not enough in the stockpile to start Open for business: 5,000 credits" on the card and the row; Resume warned "Still halted" with the same reason |

Left in the SF2e test world: Eclipse Engineer on "QA Expedition to the Drift" (30 days banked,
checks due); project "QA Noodle Stand" with Akata halted; the clock moved about 36 more days.

## Run 12 — 2026-11-29, SF2e credits and long downtime

World "SF2e System Test" (sf2e 1.7.2, Calendaria 1.4.11), GM only (localhost). Stored state was
schema 5 and upgraded to 6 on the first change.

| Check | Result |
|---|---|
| Startup | Pass. 30 activities: 29 SF2e plus the custom project; SF2e Earn Income and the custom project "assisted", everything else track only |
| Credits as SF2e keeps them | Pass. Blee and Navasi each hold one credstick; source \`system.price.value.sp\` 750 and 1,470, prepared \`.credits\` the same, as the adapter expects |
| Cost of living picker | Pass after a layout fix: the row read "10 credits a week · 40 credits a month · 400 credits a year"; at narrow widths the label and the cost wrapped into each other, now one line for the picker and one for the cost |
| Events table picker | Pass. Listed the new test table; the hint read "once a week" after the setting was set |
| Earn Income, SF2e, untrained | Pass. Blee (untrained in everything) got "Not trained in that skill" in the preview; nothing applied |
| Earn Income, SF2e table | Pass. Navasi, task level 5, entered failure with Piloting (expert): DC 20 suggested, Absalom Lore first in the skill list; "Failure: 2 credits per day of work" (the SF2e table's failure value); job stored with \`table: "sf2e"\`, retry after 7 days |
| Work 7 days with the clock | Pass. Seven Calendaria dawn skips. Navasi 1,470 + 14 earned − 300 living (Fine) = 1,184; Blee 750 − 10 (Comfortable) = 740. Cards: income, two cost-of-living cards. Receipts on Navasi's credstick for the payout and the charge |
| Downtime events | Pass. One event per character after 7 days, drawn from the table and whispered to the GM only ("Downtime event: Blee", "rolled 3") |
| Average progress | Pass. After 7 days "Try the check again" appeared; a real SF2e Piloting roll (30 vs DC 20, critical success) set 20 credits a day (row 6, expert); no further retry offered |
| Part-day charges | Pass. One more day: Comfortable 1 credit (10 ÷ 7, the rest carried), Fine 42 credits |
| Charge label | Fail, then fixed: Work days charges were labelled "Cost of living (Downtime calendar)"; now "(Work days)" |
| Work sounds length | Fail (owner report: clips played far too long), then pass after a fix: clips now loop and fade out with Calendaria's cinematic. Measured on a one-day skip (panel 3,000 ms, end hold 2,000 ms): clip started at 0.35 s, cinematic 0.57–5.89 s, fade-out began at 5.57 s. A clip that had waited for the browser's audio unlock was stopped at once instead of playing late |
| SF2e project | Pass. "Add examples" added the four SF2e templates; "QA Expedition to the Drift" started from "Fund an expedition"; the stockpile dialog asked for credits; 1,000 credits from Navasi (1,139 → 139) showed as "Stockpile: 1,000 credits"; Start phase used them |
| Calendar in SF2e | Pass. The button shows; a 2-day plan offered only "New: Earn Income…"; cancelled, and its days were taken back |

Not run: PF2e with these changes (unit tests only), UPB payments, a full SF2e calendar run, project
checks and rewards in SF2e, an NPC in a custom roster working a project, a player client.

Left in the SF2e test world: a roll table "QA Downtime Events" (3 results); module settings
"Downtime events" once a week, table chosen; Blee Comfortable, Navasi Fine; Navasi's Earn Income
job (task level 5, 20 credits a day) active; the project "QA Expedition to the Drift" (first phase
started); Navasi at 139 credits, Blee at 739; the clock moved about 9 days.

## Run 11 — 2026-11-29, SF2e (first run)

World "SF2e System Test" (sf2e 1.7.2), GM (localhost) and a new player "QA Player" (127.0.0.1),
created with the owner's approval and given ownership of Blee. The module was enabled in the world.

| Check | Result |
|---|---|
| Load and manager | Pass. No errors from the module; 29 SF2e activities, all track only; the party "The Party" (Blee, Navasi) listed; the clock read from SF2e's own world clock |
| Sheet comparison | Pass. Scout assigned to Blee; after putting the system's Scout action on Blee's sheet the row read "Matches the character sheet: Scout" |
| Downtime tab | Fail, then pass after a fix: the Downtime calendar button, the Projects section and the Library's project templates showed although SF2e has no calendar activities or projects. Now hidden in SF2e |
| Clock with Calendaria | Pass after a change: +10 min moved the clock with no cinematic (the owner's rule: none for 10 minutes or less); +1 hour played it |
| Work days with the clock | Fail, then pass: Earn Income (track only) for Blee, Work 2 days: two dawn skips (to 07:49) and, after the fix (SF2e activity IDs), a workshop clip each day at 0.5 with 300 ms fades |
| Proposal | Pass. The player proposed Search for Blee ("Requested by QA Player"); the GM accepted; the player's view showed no clock (hidden from players) and no Library |
| Rolled check | Pass. GM rolled Perception DC 15 with the system (8, failure) and applied it; the Library's "Rolling checks: not available" was wrong for SF2e and was corrected |
| Player-rolled check | **Fail, then pass after a fix.** The request was posted and the player rolled, but the GM waited forever: SF2e stores the check context in `flags.sf2e`, the module read `flags.pf2e`. After the fix: the player's 9 (failure) arrived; a Hero Point reroll from the card (1 → 0 Hero Points) updated the preview to 11, "rerolled with a Hero Point" |
| Result card | Pass. Earn Income entered as a success: a card "Success." whispered to the GM and QA Player |

Not run in SF2e: secret checks, a second player, other modules disabled, dates without Calendaria
(the data it uses was confirmed present).

Left in the SF2e test world: the module enabled; user "QA Player" (no password) owning Blee; a
Scout action on Blee's sheet set as its exploration activity; Blee's Hero Point spent; Blee on
Search and Earn Income (2 days granted and worked); the clock moved about two days.

## Run 10 — 2026-11-29, calendar dates, checks as the days come, Calendaria, work sounds

GM (localhost) and QA Player 2 (127.0.0.1). Calendaria 1.4.11 enabled by the owner during the run.

| Check | Result |
|---|---|
| Dates without Calendaria | Pass. GM: "Starday 4 Erastus to Fireday 10 Erastus" (4726), matching the PF2e clock's "Starday, 4th of Erastus, 4726 AR"; the first day sat in the Starday column. The player saw Earth names, which turned out to follow the world's date theme (by then "CE") |
| Dates with Calendaria | Pass. Both clients: "Saturday 4 July to Friday 10 July", weeks Sunday to Saturday, matching Calendaria's "4 July, 2026" and its mini calendar |
| Checks as the days come | Pass. Yeet: Retrain all 7 days; QA Healer: Long-Term Rest days 1–2, Earn Income days 3–7. Get checks listed none; the run covered Saturday and Sunday ("stops before Monday 6 July, which needs a check"), then listed QA Healer's Earn Income check (2 of 7 days run). Rolled (14 vs 15, failure); the second run covered Monday to Friday; the calendar finished |
| Calendaria dawn skips | Pass. 7 skips: 04:44 → next dawn (83,934 s), then about 86,430 s each; a `calendaria.cinematicStart` and `cinematicEnd` per day (about 5–9 s each). Ended at 11 July, 04:06 |
| Work sounds | Pass. On the player's client (`game.audio.play` spied): days 1–2 one study clip each (Retrain; resting has none), days 3–7 a workshop clip (Earn Income, Crafting) and 1.2 s later a study clip; all at the player's volume 0.5, fade 300 ms, environment channel |
| Settings | Pass. The player's settings show only Work sound volume, a 0–1 slider |
| Fixes during the run | Long activity names were cut off in the day pickers (the full name is now shown above); "None of the planned days needs a check" was reworded; lines from a calendar run in parts now start with their days |

Not run at runtime: Work days with the clock moving (unit-tested), a GM sound folder, random sounds,
a player who may not see the clock (day numbers instead of dates), the cinematic setting off.

Left in the test world: Calendaria enabled; the party's 7-day calendar ran (QA Healer +1 sp, the
rest steps wait for the GM because QA Healer is at 0 HP; yeet's feat retraining checklist is open);
a 10-day calendar was created and cancelled; the clock is at 11 July 2026, dawn; the check-timing
setting was set back to All before the run.

## Run 9 — 2026-11-29, player view of downtime, requests that replace work, Craft item drop

GM client (localhost) and QA Player 2 (127.0.0.1). The module was installed by copying `dist/` into
`Data/modules`.

| Check | Result |
|---|---|
| Player proposes Earn Income for QA C2, who is on a project | Fail, then pass after a fix: the row showed the raw key "PF2EAM.Rejection.lane-busy" and the GM had no Accept. Now both clients read "Accepting this replaces the character's current work."; the GM's Accept asked for a reason, the project assignment was cancelled and the reason shown as "GM override" on the new Earn Income row |
| Check pushed to the player | Pass. Grant 3 days, Roll check, "Ask QA Player 2 to roll" (the default), Crafting DC 14. The request was whispered to QA Player 2 and the GM; the player rolled from it (9, failure), and the GM's wait turned into the preview with Reroll |
| Result card | Pass after a change: the card reached the player but said only "Not trained in that skill."; it now starts with "Check: 9 against DC 14, failure." (verified by unit test; not re-run in Foundry) |
| Craft delivers and stacks | Pass after a fix. Before: Run 7's 10 torches were a new stack (QA Healer had none), so stacking was never tried, and the code always made a new stack. After the fix, QA Healer (8 torches, 104 cp) crafted 5 torches: Torch dragged in from the compendium, formula, replacing the project with a reason; Start: pay materials (3 cp), 1 day of setup, Craft check entered by hand as a success, Pay the rest (2 cp). The torch stack went 8 → 13 (no second stack), coins 104 → 99, the receipt is on the stack and the actor, and the card listed both steps done |
| Craft item drop | Pass. In the Assign dialog for Craft, a dropped feat (Magical Crafting) was refused with a message; a dropped Healing Potion (Minor) from the equipment compendium filled the field and showed its name. Drop events were dispatched from script; the dialog was closed without assigning |

Left in the test world: QA C2 is on Earn Income (Crafting failure recorded; 1 day worked, 2 left);
the QA Watchtower assignment for QA C2 was cancelled with a logged reason. QA Healer's project
assignment was replaced by the finished Craft (13 torches, 99 cp, 0 days left).

## Run 8 — 2026-11-29, projects: work-days, stockpile, requirements, template editor

GM client only.

| Check | Result |
|---|---|
| Upgrade schema 3 → 4 | Pass. Two schema 1 projects read correctly: "QA North Wall" (2 of 20 progress, costs paid) showed 1 of 10 work-days and started; "Outer Walls" (costs unpaid) showed "5 gp still needed". The first change wrote schema 4 |
| Template editor | Pass. New template "QA Watchtower": phase 1 Foundation (6 work-days, a check every 2, 2 characters), materials 5 cp and a Torch dragged in from the equipment compendium (quantity set to 2), requirement Trained in the skill used; phase 2 Tower (4 work-days) added, starting after phase 1. Saved as a valid schema 2 template, version 1, the Torch stored by slug "torch" |
| Stockpile | Pass. Add to stockpile from QA Healer: the item list showed Torch (tagged needed, 10) first; 5 cp and 2 torches were taken from the sheet (109 → 104 cp, 10 → 8 torches) and the stockpile read "5 cp; 2 × Torch". Start phase appeared, and starting it used the materials (stockpile empty) |
| Requirements | Pass after a fix: assigning yeet and QA C2 (not trained in Crafting) first went through without showing the problem; the Assign work form now lists "Needs Trained in Crafting." and asks for a reason, which is logged |
| Work-days add up | Pass. Both worked 2 days: yeet Success "+2 work-days (2 of 6)", QA C2 Critical success "+3 work-days (5 of 6)". With 1 work-day left, yeet's next check came after 1 day: "+1 work-days (6 of 6), phase complete", and Tower unlocked (no materials, so straight to Assign work) |

Not run at runtime: a Mythic or Hero Point reroll of a project check, rewards on completion, maximum
workers refused, a skipped deposit step, import of a 0.1.0 template file (unit-tested).

Left in the test world: project "QA Watchtower" (Foundation done, yeet and QA C2 assigned); yeet's
and QA C2's earlier downtime work was replaced with logged reasons; QA Healer banked 1 day on
"Outer Walls", which was not otherwise changed.

## Run 7 — 2026-11-28, downtime calendar, automatic income and delivery, result cards

GM client and QA Player 2 (owner of "QA C2") in separate browsers.

| Check | Result |
|---|---|
| Upgrade | Pass. Stored schema 2 was read and upgraded to 3 on the first calendar change |
| Plan downtime (7 days) | Pass. Each member got a row of 7 days and 7 granted days |
| GM fills days | Pass. QA Healer: New: Earn Income (task level dialog) on day 1, the same task on day 2, New: Long-Term Rest on days 3–4, New: Craft (10 torches, formula) on day 5, the Craft task on days 6–7. The task list showed each task and its days |
| Player plan | Pass. QA Player 2 opened the calendar, could edit only QA C2, used Fill all days with New: Earn Income, and sent it. The GM saw "Proposed by QA Player 2" and accepted; the task level was parsed (1), the flag was cleared, and the history recorded QA Player 2 as the proposer |
| Get checks | Pass after a fix: QA C2 has no trained skill, so no skill was suggested and the step failed with "Choose a skill"; it now starts from one of the character's skills. Three checks were listed (QA C2 Earn Income, QA Healer Earn Income, QA Healer Craft); none for resting |
| Push to the player | Pass. Ask the players to roll posted `@Check[acrobatics|dc:15|traits:action:earn-income|options:pf2eam:request:<check>|roller:self]` as QA C2, whispered to the GM and QA Player 2. The player's roll (6, failure) was recorded on the GM's calendar by itself, credited to QA Player 2 |
| GM rolls and Hero Point reroll | Pass. QA Healer's checks were rolled with the system (6 failure; Craft 11 failure). The Craft card was rerolled with a Hero Point from its chat menu: 14, success, Hero Points 1 → 0, marked as rerolled |
| Run (7 days) | Pass with a finding. The preview listed QA C2 "Not trained in that skill" (a GM call), QA Healer: 2 days of income (4 cp), 2 days of rest, Craft started, succeeded and finished (10 torches), yeet 7 free days. Cards were posted to each character's owners and the GMs. Finding: QA Healer is at 0 HP, so the first rest step failed ("patient-dying", by design) and, because all of a character's changes were one strict sequence, held back the income and the torches. After Skip on both rest steps the rest applied: materials paid, 10 torches added, 4 cp added |
| Fix: one operation per task | Pass. A 2-day calendar (Earn Income, then rest) for QA Healer: the income was added (+2 sp) while the rest step failed and waits under Changes that need you; the card showed "✓ Add 2 sp…" and "Not done yet, the GM is checking: Restore 2 Hit Points" |
| Work days pays at once | Pass. yeet's running job (1 gp 4 sp owed): Grant 1 day, Work 1 day → 1 gp 6 sp added to the sheet, and a card "Earned 1 gp 6 sp (8 days worked at 2 sp a day), added to the character's coins" whispered to the GM and yeet's player |

Not run at runtime: Subsist and Treat Disease days, Retraining across calendars, Learn a Spell on the
calendar, Craft carried to a second calendar (unit-tested), a player Hero Point reroll of a calendar
check, Cancel calendar.

Left in the test world: QA Healer's last rest step waits under Changes that need you (QA Healer is at
0 HP); the last calendar is finished.

## Run 6 — 2026-11-28, Earn Income fixes

GM client only.

| Check | Result |
|---|---|
| Resolve on a running job | Pass. QA Healer (job at 2 cp a day, 5 days, 1 sp earned, 6 cp paid): Resolve went straight to the preview with no roll: "Job finished: 1 sp earned in total (5 days worked at 2 cp a day); 4 cp paid now." Applied: job ended, 4 cp added (10 cp on the sheet), operation applied |
| Days worked before the check | Pass. yeet (5 days worked, no job yet): Roll check, total 24 vs DC 14, "Critical success: 2 sp per day of work. 5 days already worked: 1 gp earned so far." with a Reroll button. Applied; the row read "Earning 2 sp a day · 1 gp earned · 0 cp paid". Resolve then previewed "Job finished: 1 gp earned in total (5 days worked at 2 sp a day); 1 gp paid now." (closed, not applied) |

Not run: Craft's check with **Reroll** at runtime (same resolve path as the checks in Run 5).

## Run 5 — 2026-11-28, rerolls

GM client and QA Player 2 (owner of "QA C2") in separate browsers. Hero Points set back to 1
afterwards; no preview was applied.

| Check | Result |
|---|---|
| GM-rolled public check, **Reroll** with a Hero Point | Pass. yeet's Treat Wounds: the preview showed Total 20 and a Reroll button; Reroll offered Hero Point, keep new, keep lower and keep higher (no Mythic Points on the sheet). The system replaced the card (the new card has `check:reroll` and `check:reroll:hero-points`), Hero Points went 1 → 0, and the preview reopened with Total 21 "· rerolled with a Hero Point" and no Reroll button |
| Secret check, no card, **Reroll** with a Hero Point | Pass. No chat message was posted; Hero Points went 1 → 0; the GM-only store held both rolls (23, then 24); the preview showed Total 24, Critical success, under "Only GMs see this" |
| Player rerolls a requested check from its card menu while the GM preview is open | Pass. QA C2's project check (Athletics DC 16), rolled 18 by QA Player 2. The player right-clicked the card and chose "Reroll using a Hero Point"; the GM's preview closed and reopened with Total 11, Failure, "· QA Player 2 · rerolled with a Hero Point" |

Not run: Mythic Point rerolls, keep higher/lower at runtime (unit-tested), a player reroll of a
blind (secret) card, a forged reroll card (unit-tested: refused when Hero Points did not go down).

## Run 4 — 2026-11-28, player-rolled checks

GM client and QA Player 2 (owner of "QA C2") in separate browsers.

| Check | Result |
|---|---|
| Option offered | Pass. "Ask QA Player 2 to roll" appeared for QA C2 between "Roll with the system" and "Enter the result" |
| Public request | Pass. A custom project check posted `@Check[athletics|dc:16|…|options:pf2eam:request:<id>|roller:self]` as QA C2, whispered to the GM and QA Player 2. The player's link read "DC 16 Athletics"; the system's roll dialog opened for them; they rolled 6. The GM's waiting window closed by itself and the preview showed "Total 6 against DC 16: Critical failure … · QA Player 2"; applying set the project's progress |
| Secret request | Pass. Identify Magic (secret by default) posted the request with `traits:…,secret` and `showDC:gm`. The player's link showed only "Arcana"; their roll was a blind roll ("only the GM sees the result", "???"). The GM preview showed the total and DC under "Only GMs see this"; after applying, the GM-only record held total 5, DC 18, critical failure, and the public record had no degree or numbers |
| Requirements still enforced | Pass. Applying for an untrained character was refused until a reason was given |

Not run: **Stop waiting**, two owners connected at once. (A player's Hero Point reroll: Run 5.)

## Run 3 — 2026-11-28, working with other modules

The four modules were off in the world; they were switched on for this run and back off afterwards.
An unlinked encounter (round 4) stays running in this world.

| Check | Result |
|---|---|
| Detection | Pass. The Library listed Treat Wounds immunity → PF2e Automations, Raise a Shield → PF2e Avoid Notice (its `raiseShields` was on by default), Avoid Notice results → PF2e Avoid Notice. Toolbelt's `identify.enabled` was off by default, so Identify Magic stayed with this module, as intended |
| Running immunity blocks a new Treat Wounds | Pass. During the encounter the old immunity had not expired (pf2e expires it at the patient's next turn start); the assign form said so, and an override with a reason worked |
| Treat Wounds during the encounter, system roll | Pass. PF2e Automations does nothing during combat; no immunity appeared, so this module applied its own (with its receipt). The GM's targets were restored after the roll |
| Treat Wounds outside an encounter, system roll | Pass after two fixes. To simulate no encounter without changing the world, `game.combat` was made to read as empty in the GM browser for that one roll (a client-side test shim; nothing saved). PF2e Automations applied its immunity; this module left the immunity step and the 1-hour wait out, and raised no "still immune" problem at apply |
| Cleanup | The manual damage step was skipped, the temporary token deleted, and the four modules switched off again; the encounter was left at round 4 |

Defects found in Run 3 and fixed:
- The first build left the immunity to PF2e Automations whenever the patient was targeted. During
  combat PF2e Automations does nothing, so the patient got no immunity at all. Now the immunity is
  left out only if it actually appears on the patient after the roll.
- PF2e Automations writes the short compendium UUID; this module did not recognise its effect and
  added a second. UUIDs are now compared in full form, here and in the executor's effect refresh.
- At apply, the immunity PF2e Automations had just given was reported as "still immune". An
  immunity from this same check is no longer a problem.

Not tested in Run 3: the Defend shield handoff with PF2e Avoid Notice (unit-tested), and PF2e
Toolbelt with its Identify tool on (unit-tested).

## Run 2 — 2026-11-28, PF2e Bugtest World

| | |
|---|---|
| Foundry VTT | 14.371 |
| PF2e | 8.7.2 |
| Module | 0.1.0, working tree, uncommitted |
| World | "PF2e Bugtest World" (disposable test world) |
| Clients | GM on `localhost:30000`; player "QA Player 2" on `127.0.0.1:30000`. **One player client only; `ACCEPTANCE-TESTS.md` asks for two. Gap.** No second GM |
| Other modules | Active, as in Run 1. Not the clean pass the checklist asks for |

All rows Pass unless marked.

### Migration and clock

| Item | Result | Notes |
|---|---|---|
| Stored v1 state upgraded | Pass | Revision 32, 14 assignments, upgraded to schema 2 on the first write (revision 33). The build tested then made no backup first; an automatic pre-upgrade backup was added afterwards (unit-tested, not yet run in Foundry) |
| Live Treat Wounds becomes due | Pass | Clock advanced 10 minutes; the preview listed it as due first |

### Treat Wounds

| Item | Result | Notes |
|---|---|---|
| Failure, expert tier | Pass | System roll 17 vs DC 20. The public card was posted by the system |
| Immunity start | Pass | Effect start 624 = start of treatment (PF2e had set its creation time; the module corrected it) |
| Cooldown | Pass | Until 4224 (624 + 3600). Re-assigning was refused ("can't be treated again for 50 min") |
| Override with a reason | Pass | Logged |
| Success, GM-entered, resolved early with a reason | Pass | 2d8+10 rolled by the system = 13. HP 5 → 13, capped at maximum. Wounded removed. Heal receipt `{from: 5, to: 13}`. Reason logged in History |

### Secret Identify Magic

| Item | Result | Notes |
|---|---|---|
| Roll | Pass | System roll, Arcana 23 vs DC 16, natural 20 |
| No chat message | Pass | None created on any client |
| Public outcome | Pass | Degree `null`, "Resolved by the GM" |
| GM-only record | Pass | GM's `secretRecords` held total, DC and degree |
| Player client | Pass | Received only state setting updates. Searching its synced data found no total, DC, degree or result text. Its `secretRecords` was empty |

### Downtime and Earn Income

| Item | Result | Notes |
|---|---|---|
| Grant 7 days | Pass | Each character 7; clock unmoved |
| Earn Income job check | Pass | Crafting 14 vs DC 15 = failure; 2 cp per day (level 1 failure row); GM note that the employer may shorten the job |
| Work 3 days, advance the clock | Pass | Clock moved exactly 259200 s, once. Only characters with downtime work spent days |
| Payout | Pass | 6 cp added to the system's coin item, with a receipt. Payout no longer offered afterwards |

### Custom projects

| Item | Result | Notes |
|---|---|---|
| Add examples | Pass | Four added |
| Start "QA North Wall" from Fortification repair | Pass | DC 16 (level 2) |
| Pay 5 gp with no money | Pass | Failed safely: insufficient funds, nothing removed, shown in the GM attention panel |
| Retry after adding 5 gp | Pass | Removed once. The receipt is kept on the emptied gold stack, which PF2e keeps |
| Work 2 days, check | Pass | Critical success, +4 (4/20). A second check stayed available at the same world time |
| Player view | Pass | Project shown read-only with progress |

### Player client

| Item | Result |
|---|---|
| No GM controls, no Library tab, History filter present | Pass |

### Encounter handoff

| Item | Result | Notes |
|---|---|---|
| Avoid Notice | Pass | Initiative statistic perception → stealth, with a receipt |
| Defend with no shield | Pass | Nothing applied |
| Second handoff at the same moment | Pass | Refused; still one handoff operation |
| Clean-up | — | The test character's initiative statistic was restored by hand afterwards (not automated) |

### Defects found in Run 2 and fixed

Each re-verified in Foundry unless noted.

1. Track-only wording on assisted activities (due text, "confirm at the table" requirements).
2. Natural Medicine listed as not handled.
3. No way to finish an active task early.
4. A job with no check yet was labelled "Resolve"; now "Roll check".
5. Earn Income defaulted to an untrained skill. Unit-tested; **not re-checked at runtime**.
6. "Mark finished" on assisted jobs could skip pay.
7. Step errors showed raw codes. **Not re-checked at runtime.**
8. A second immunity effect was duplicated; now refreshed in place.

### Open after Run 2 (minor)

- A rolled secret check saves two GM-only records: one at roll time, one with the outcome.
- A BBMM module prompt appeared. Unrelated to this module.

### Not tested in Run 2

Craft, Subsist, Treat Disease, Create Forgery, Learn a Spell, Long-Term Rest, Retraining, Refocus,
Repair; a second GM; two players at once; concurrency; restart in the middle of an operation;
template import and export through the UI; the template editor. They are in the checklist above,
marked unverified.

## Run 1 — 2026-11-28, PF2e Bugtest World (Phase 1)

| | |
|---|---|
| Foundry VTT | 14.371 |
| PF2e | 8.7.2 |
| Module | 0.1.0 (working tree). Rebuilt and reinstalled twice during the run |
| Clients | Gamemaster on `localhost:30000`, "QA Player 2" (Player) on `127.0.0.1:30000` |
| Other modules | 18 active: bbmm, lib-wrapper, pf2e-hud, ripper-system-abstraction, scorpious-pf2e-award-xp, scorpious187-agnostic-token-damage-effects, scorpious187s-compendium-scene-viewer, scorpious187s-customizable-shop, scorpious187s-lib, scorpious187s-loot-roller, scorpious187s-parchment-map, scorpious187s-quest-tracker, scorpious187s-scifi-character-hud, scorpious187s-smooth-camera, scorpious187s-token-library, scorpious187s-token-mounting, scorpious187s-token-movement, tokenizer-2 |
| Method | Real button clicks, dialogs and document writes; nothing stubbed |

Phase 1 behaviour only (schema 1, everything track only). Summary of results:

| Section | Result |
|---|---|
| A1 Install and launch | Pass; unsupported-system world not run |
| A2 Opening, rosters, visibility, persistence | Pass. PF2e removes deleted actors from party member lists itself |
| A3 Interface | Keyboard reach failed, fixed, then passed. Dark theme pass; light theme approximated; resize by dragging not done |
| A4 Proposals and authority | Pass. Out-of-date proposal detection failed, fixed, then passed. Every forged or unauthorized write was refused by Foundry or the module; no markup ran; the GM private note was nowhere on the player's client |
| B Clock (display only in Phase 1) | Pass. Two real GM clients and an Assistant GM not run |
| F2 Recovery | Pass. A player proposal while state was unreadable was found and is now refused |

Defects found and fixed in Run 1: out-of-date proposals after a replacement; section tabs not
keyboard reachable; header clock disagreed with PF2e's clock; time of day shown to players although
PF2e hides it; "Character sheet differs" shown for timed tasks; proposal possible while state was
unreadable; spurious warning on double click; Library headings at 28 px.

What Run 1 taught about the platform: Foundry and PF2e behaved as the source audit said; the party
actor is not writable by a member's owner (the server refused); PF2e removes deleted actors from
the party; two sessions in one browser work with `localhost` and `127.0.0.1`.

### Pre-load checks, 2026-11-28

Run from a real GM session before the module was loaded: `game.release` 14.371, `game.system`
pf2e 8.7.2; every ApplicationV2, DialogV2 and helper method the manager uses exists; Foundry's
Handlebars compiles the templates; module files are served; world time is a whole number; scene
controls have `tokens`; party and exploration data have the audited shapes; all 27 PF2e activity
IDs exist in the installed compendium (0 mismatches); the GM has `SETTINGS_MODIFY` and
`MACRO_SCRIPT`. All confirmed.

## Test data in "PF2e Bugtest World"

| Kind | Name | Notes |
|---|---|---|
| User | QA Player 2 | Player role |
| Actor folder | Activity Manager QA | |
| Character | QA C2 (Player 2) | Owned by QA Player 2, in "The Party" |
| Character | QA C3 (unowned) | In "QA Party B" |
| Character | QA C4 (no party) | Owned by TestPlayer |
| Party | QA Party B | Second party |
| Project | QA North Wall | From the Fortification repair example (Run 2) |

Existing data used as-is: user "TestPlayer", character "yeet". The world also holds the four
example templates, history and document receipts from both runs, and an unreadable value in the
backup setting from the Run 1 recovery test. The world is a disposable test world, not a campaign.
