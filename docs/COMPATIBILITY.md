# Compatibility and platform limits

Last updated: 2026-11-28 (Phase 7).

## What has been tested

| Foundry VTT | System | Module | Source audit | Automated tests (mocks) | Runtime test in Foundry |
|---|---|---|---|---|---|
| 14.371 | PF2e 8.7.2 | 0.1.0 (working tree) | Done (`API-AUDIT.md`) | 24 files, 826 passed, 4 todo | Runs 1–3, 2026-11-28, with gaps: other modules active, one player client, no second GM, several activities not run (`MANUAL-QA.md`) |
| 14.371 | SF2e 1.7.2 | 0.2.0 | Done for what the module reads at the track-only level | Included in the same suite | Run 11, 2026-11-29, track only, GM and one player, Calendaria active (`MANUAL-QA.md`) |

Automated tests run against in-memory fakes. They never establish compatibility.

What follows from the gaps:

- `module.json` has no `compatibility.verified`. Foundry shows the module's compatibility as
  unknown. Add `verified` only after a clean runtime pass.
- At startup the module warns a GM if the Foundry build or the system version differs from the
  audited one (each system is compared with its own audited version). It does not claim support.

No other version has been audited or tested. Compatibility with other modules is claimed only for
the three listed under "Working with other modules", and only as tested there. All runs had other
modules active; a BBMM module prompt appeared in Run 2, unrelated to this module.

## SF2e

SF2e runs mostly at the track-only level: activities are recorded, checks roll with the system's
own roller (or a player rolls from a check request) and the result is recorded. Earn Income is
assisted, with SF2e's own credits table, and custom projects, cost of living and downtime events
run in credits. The downtime calendar shows in SF2e with Earn Income as its only activity. The
encounter handoff is PF2e only.

Credits (SF2e 1.7.2, audited in `sf2e.mjs`): a credstick is a treasure item with category
"credstick" holding its balance as `system.price.value.sp` (prepared as `.credits`); UPBs are
treasure with slug "upb", counted by quantity. The module writes its own item updates with a receipt
in the same update rather than calling `inventory.addCurrency`/`removeCurrency`, which cannot carry
one. It pays from credsticks, then UPBs; spent stacks stay at 0. PF2e coins on an SF2e character
are not used. Runtime (Run 12): payouts and charges on credsticks; UPBs unit-tested only. A roll's check context is read from the world's own system flag scope: SF2e 1.7.2 writes
`flags.sf2e.context`, PF2e `flags.pf2e.context`. SF2e exposes `game.pf2e` (its `Check`,
`worldClock`) as PF2e does. Tested at runtime in Run 11.

## Player-rolled checks

The resolve form can ask the character's players to roll (`src/rules/check-request.ts`,
`src/adapters/check-requests.ts`). The request is the system's own inline check
(`@Check[<statistic>|dc:<n>|traits:…|options:pf2eam:request:<id>|roller:self]`, plus `showDC:gm`
when secret), posted as the character and whispered to its owners and the GMs. `roller:self` makes
the system roll for that character, and only for a user who may update it. With the `secret` trait,
pf2e 8.7.2 makes a player's roll a blind roll (`messageMode = "blind"`).

The roll is made in the player's browser, as every player roll in Foundry is. The module does not
take it on trust alone: the GM's client accepts only the first roll that carries the request's
marker, is a `CheckRoll` of type skill-check or perception-check, is for the requested character,
was posted by a user who owns it (or a GM), used the requested statistic (`context.domains`) and DC,
and has a total. The GM then reviews the preview before anything is applied. A secret result is
stored GM-only and the public record has no degree. A blind roll's numbers do reach the rolling
player's own browser; that is the system's secret roll, and the reason the GM-rolled path remains
the default for secret checks.

## Rerolls

Every check the module takes carries a marker in its roll options (`pf2eam:request:<id>`), the GM's
own rolls as well as requested ones. pf2e 8.7.2's reroll (`CheckPF2e.rerollFromMessage`, behind the
chat card's Hero Point, Mythic Point and keep new/lower/higher menu) deletes the card and posts a new
one with the same context plus `check:reroll` and `check:reroll:<resource>`, so the marker carries
over. While the preview is open, the GM's client listens for that card and accepts one reroll after
the same checks as the first roll, plus one more: a reroll that claims a Hero Point or Mythic Point
is accepted only if the character's count went down. The preview's **Reroll** button calls the same
system function on the card (`game.pf2e.Check.rerollFromMessage`); where it is missing, the button
offers nothing for carded checks and the card's own menu still works.

A secret check rolled with no card has nothing for the system to reroll. There the module rolls
again with `Statistic#roll` (adding `check:reroll` and `check:reroll:hero-points`, so the system's
predicates see a reroll), then spends the Hero Point with `actor.updateResource`, which is what the
system's reroll does after rolling. Runtime-tested for all three paths in pf2e 8.7.2
(docs/MANUAL-QA.md, Run 5).

## Downtime calendar and result cards

Calendar checks use the same system check request as player-rolled checks, with the calendar
check's ID as the marker. The single active GM's client records the answer from the
`createChatMessage` hook, after the same checks (actor, roller's ownership, statistic, DC, total)
and the same reroll rule (once, and a claimed Hero Point or Mythic Point must really have been
spent). Proposed days from players are written onto an actor they own (flag
`proposal-calendar`); the server enforces ownership and the GM's client validates every field.
Calendars are stored in world state schema 3 (schema 5: runs in parts); a module version that
only knows an older schema sees the state as newer and leaves it read-only rather than drop data.

Result cards are core chat messages whispered to the GMs and the character's owners, with escaped
text only.

## Calendaria (optional)

Calendaria 1.4.11 was audited (`modules/calendaria/calendaria.mjs`). When it is active, clock moves
go through `CALENDARIA.api.advanceTime(seconds, {cinematic: true})`, which advances `game.time`
and then plays its cinematic for everyone, resolving when it ends; downtime days end at dawn of the
next day, from `CALENDARIA.api.getSunrise()` and the active calendar's day length. The calendar's
dates come from `game.time.calendar`, which Calendaria replaces with its own calendar. If the API
is missing, the module uses `game.time.advance` and whole days. Nothing depends on Calendaria.

## Work sounds

Calendaria's cinematic plays only for clock moves longer than 10 minutes (600 s); shorter moves
use `game.time.advance`.

Each system has its own bundled clips, chosen by `game.system.id`: PF2e's medieval set in
`sounds/`, SF2e's sci-fi set in `sounds/sf2e/` (Freesound CC0, credited in NOTICES.md). Kinds of
work: workshop, forge, alchemy (a lab in SF2e), study, performance and piloting; PF2e has no
performance or piloting clips, so those are silent there unless the GM sets a folder. A city set
(SF2e only, bundled) can take the day's second clip slot (world setting, on by default). A received
cue is checked against the clips of the world's own system.

How long they play: clips loop and fade out with the clock move they go with. When the move plays
Calendaria's cinematic (the cue says so), each client stops them when Calendaria fires
`calendaria.cinematicEnd` (or `cinematicAbort`), and at the latest after the length Calendaria
gives the cinematic once `calendaria.cinematicStart` arrives (Calendaria 1.4.11 `play`:
max(1000, keyframes × `cinematicPanelDuration`) + `cinematicEndHold`). Without a cinematic they
stop after one panel's length (`cinematicPanelDuration`, or 3 s without Calendaria). Runtime (Run
12): a one-day skip's clip faded out 0.3 s before `cinematicEnd`.

Clips play on each client, not over a socket: a GM writes a cue (clip paths) to the hidden world
setting `workSoundCue`; every client's `onChange` plays it at that user's own client-scope volume
(`AudioHelper#play` with a 300 ms fade, then `Sound#stop({fade: 300})`). Only users with
`SETTINGS_MODIFY` can write world settings, and a received cue is still checked: only bundled
clips or audio files inside one of the GM's sound folders are played. The bundled clips are CC0
(see `NOTICES.md`).

## Downtime events

The GM picks a world roll table on the Downtime tab. As downtime days pass, the active GM draws
with `RollTable#draw({displayChat: false})` (Foundry 14.371, `client/documents/roll-table.mjs`:
rolls, marks results drawn when the table draws without replacement, posts nothing) and posts
`TableResult#getHTML()` in a chat message whispered to the GMs only. Runtime (Run 12, SF2e).

## Calendar runs in parts

World state schema 5 adds `ranDays` to each calendar (0 for open calendars, all days for finished
ones, set by the upgrade). A run covers days `ranDays` to the first day that needs a check with no
result; `completePlanRun` refuses a run that does not start at `ranDays`, so a part cannot run
twice. Earn Income is paid for each part; a task with days left carries on.

## Items given to characters

Crafted items and project rewards use a `create-item` step. Like the system's own crafting, the item
is stacked onto a matching stack (`ActorInventory#findStackableItem`) and a crafted item is sized for
the crafter (tiny or medium). Exactly once: a new item carries the receipt; a stack gets the added
quantity and the receipt in one update. The receipt is then also written on the actor, so a player
merging or splitting the stack afterwards cannot make a replay give the item again. An item dragged in
from someone's sheet is copied without its container, how it was carried, or this module's flags.

Not supported: scrolls, wands and other items made from a chosen spell. The system makes those from
the spell; the module can only copy an item, so dragging a spell in is refused.

## Project materials

Putting items into a project's stockpile uses a `remove-item` step: it takes the quantity from the
character's stacks with the item's slug (`ItemPF2e#slug`), never coins. Exactly once: all stack
reductions and the receipt go in one `updateEmbeddedDocuments` call (stacks taken in full are set to
quantity 0 so they still carry the receipt), the receipt is then copied onto the actor, and only then
are the emptied stacks deleted. A replay finds a receipt and only finishes the clean-up. World state
schema 4 (project template schema 2); older versions see it as newer and leave it read-only.

## Working with other modules

Where a maintained module already does part of an activity better, this module leaves that part to
it. Nothing is required: without them the module does everything itself. Detection reads only
whether the module is active and, where it has one, its own feature setting
(`src/adapters/companions.ts`). The Library tab lists what is being left to which module.

| Module (version audited) | When | What is left to it | What this module still does |
|---|---|---|---|
| PF2e Automations 1.4.13 | Active | The Treat Wounds immunity, including Continual Recovery's 10 minutes and Ward Medic's several patients. It applies it from a public check card with the patient targeted, outside combat only | Targets the patient's token for a system roll (then restores the GM's targets) and waits up to 2 s for that module's immunity. **Only if it appears** does it leave it out; otherwise (in combat, a secret or entered result, no single token) it applies its own as before. Healing and wounded removal are always applied here. An immunity on the patient from any module blocks a new Treat Wounds |
| PF2e Avoid Notice 14.0.2 | Active, and its `raiseShields` setting on | Raising held shields for Defend at combat start | The handoff no longer applies Raise a Shield. It still switches Avoid Notice characters to Stealth for initiative (that module does not; it compares the Stealth results with enemies' Perception, which the handoff now mentions) |
| PF2e Toolbelt 3.62.0 | Active, and its `identify.enabled` setting on | Identifying the item and tracking failed attempts (on the item, where its owner can see them) | Rolls Identify Magic secretly and keeps the result GM-only, with a note to record it in Toolbelt's Identify tool. No set-identified step and no wait of its own |

Compendium UUIDs are compared in their full form (`Compendium.<pack>.Item.<id>`); other modules may
write the short form (`Compendium.<pack>.<id>`, as PF2e Automations does), and both match.
Expired effects (`EffectPF2e#isExpired`) do not count as running, so an immunity follows the
system's own expiry (in an encounter, the start of the patient's next turn).

## Supported scope

| | `pf2e` | `sf2e` |
|---|---|---|
| Tracking, proposals, history, rosters | Yes | Yes |
| Scheduler: lanes, queueing, due times, clock preview and advance, downtime days, cooldowns | Yes | Yes (no SF2e activity has a cooldown, because no SF2e activity has a planner) |
| Assisted checks and document changes (planners) | Yes | **No** |
| Encounter handoff | Yes | **No** (button hidden) |
| Custom projects | Yes | **No** (not registered: they pay and reward in PF2e coins) |
| Runtime tested | Partly | **No** |

- Foundry VTT generation 14 only. On any other generation the module does nothing and tells the GM.
- On any system other than `pf2e` and `sf2e` the module does nothing and tells the GM.
- The two systems are separate: separate activity lists, compendium IDs and activity IDs. A world
  only gets its own system's list. PF2e results never count for SF2e.
- PF2e: Remaster rules only. SF2e: Starfinder Second Edition, at the track-only level.
- No hard dependency on any other module. No external service. No module socket (`socket: false`).

## Platform limits that shape the design

These come from reading the Foundry 14.371 and PF2e 8.7.2 source (`API-AUDIT.md`) and from the
runtime runs.

### 1. Secret checks exist in Foundry, but their secrecy is enforced in the interface only

Foundry and PF2e do have secret, blind and whispered rolls. PF2e marks a check with the `secret`
trait and posts its card in a GM-only or blind mode. **That secrecy is enforced by the interface,
not by the server.** Foundry sends every chat message, document, flag and world setting to every
connected client. A blind or whispered roll message still reaches every player's browser with
its total, DC and degree of success; the player's interface simply does not display it. A player
can read it from the browser console. The module's source notes this was confirmed in a running
world on 2026-11-28 (`src/domain/secrets.ts`).

So the module does not rely on blind or whispered messages for secrecy. Its design:

1. **The system rolls on the GM's client, with `createMessage: false`.** PF2e's own
   `Statistic#roll` computes the total and degree of success (with the system's modifiers and
   adjustments) and posts nothing. A check is never rolled on a player's client, because that
   would put the DC and outcome into that player's data.
2. **Details go to GM-only storage.** The total, DC, natural die, degree and a GM note are saved in
   the `secretRecords` setting, which is client-scoped: it lives in that GM's browser storage and
   is never sent to the server.
3. **Sharing between GMs uses `User#query` only**, under the names
   `pf2e-activity-manager.secretPull` (a GM on a new browser asks the others for their records) and
   `pf2e-activity-manager.secretPush` (a GM hands a new record to the other connected GMs). The
   Foundry server delivers a query to the recipient alone and tells the handler who sent it. Both
   handlers refuse any sender the server does not report as a GM, and refuse to run on a client
   whose user is not a GM.
4. **Public world state holds no secret detail.** A secret outcome is stored with degree `null`
   and a generic summary such as "Resolved by the GM." The state validator refuses a secret
   outcome that carries a degree. Healing or damage dice for a secret outcome are rolled without a
   chat message.
5. **Optional chat card.** The world setting `secretChatCards` (off by default) also posts the
   system's blind card. Its settings hint states the leak: players cannot see the card, but its
   total, DC and result are still sent to their browsers.

Limits that remain:

- **A GM must be connected** to roll a secret check, to resolve one, and to receive a shared record.
- **Records are per browser.** A GM on a new browser or device pulls records only from GMs who are
  connected at that moment. A record held only by a GM who clears their site data is lost.
- **A rolled secret check saves two records** (one when rolled, one with the outcome). Both are GM-only.
- **Document changes are visible.** When a secret outcome changes a document, that change is not
  secret. Example: a successful Identify Magic on an item marks it identified, which the item's
  owner sees; a critical failure leaves it unidentified. The module does not invent false
  information; the GM narrates.
- **A failed Identify Magic records a public one-day wait** on the item. That matches what the
  character knows (they know they failed). A critical failure records no public wait, because the
  character believes they succeeded.
- Activities whose results are shared world data cannot be secret: Earn Income (the job's rate
  reveals the degree) and custom project checks (progress is public). The module refuses a secret
  check for them.

What players can read, by design: the whole `state` world setting, including other parties'
assignments, job rates, cooldowns, project templates and project progress. Nothing secret is in it.

GM private notes use a separate client-scoped setting (`privateNotes`). They are not shared with
other GMs at all.

### 2. Writes are restricted by the platform; the module relies on that and nothing weaker

| Data | Who can write (enforced by the Foundry server) | Module use |
|---|---|---|
| World settings | Users with the Modify Configuration Settings permission (Assistant GM by default) | Authoritative activity state; backups |
| An actor's flags | That actor's owners, and GMs | A player's pending proposal for that actor; step receipts (written by a GM) |
| Embedded items | The actor's owners, and GMs | Coins, effects, created items, each with a receipt (written by a GM) |
| Client settings | Only that browser | GM private notes; secret records |

A player cannot change activity state. They can only leave a proposal on an actor they own. Every
document change the module makes is made by a GM's client (`executor.execute` refuses on a
non-GM client). Ownership and roster membership are re-read at execution time, never taken from a
request.

An Assistant GM without the settings permission can open the manager but cannot change anything.

### 3. No compare-and-swap for settings

The server offers no "write only if unchanged". Protection against conflicting writes:

- One client: writes are queued, and each starts from a fresh read.
- Stale requests: every change names the revision it was based on and is refused if it moved on.
- Replays: every operation has an ID; repeating one changes nothing.
- Document steps: each leaves a receipt on its document, so a repeated step changes nothing.
- Clock: an advance names the world time it was previewed at and is refused if the clock moved.
- Encounter handoff: one per party per world time.
- Background work (clock sync, clearing handled proposals, optional auto-accept) runs only on the
  single active GM's client.

What remains: two GMs who write state in the same instant can still overwrite each other; the
later write wins. **No exactly-once guarantee across several GM clients is claimed.** This has not
been tested with two real GM clients.

### 4. State is one bounded setting

History keeps the latest 200 entries; each roster keeps its latest 40 finished assignments; 60
finished operations are kept (unfinished ones are never pruned); the last 300 handled proposal IDs
are remembered; up to 100 templates and 50 projects. Receipts on documents are not pruned: a
`receiptsPerDocument` limit (50) is declared in `src/constants.ts` but nothing enforces it yet.

### 5. Party sheet integration

The PF2e party sheet is an ApplicationV1 sheet. The module adds a header button through Foundry's
documented ApplicationV1 header-button hook and does not patch the sheet. ApplicationV1 is
deprecated; if the sheet moves to ApplicationV2, the button disappears and the standalone manager
keeps working.

### 6. World time

- The module reads `game.time.worldTime` and never uses wall-clock time as game time.
- A GM can preview an advance (what will start and become due) and then advance the clock once.
  `game.time.advance` writes the core clock as "the client's current time plus the delta", so the
  module refuses an advance if the clock moved since the preview.
- On every `updateWorldTime`, from any source, the single active GM marks queued work started and
  timed work due. Nothing is resolved by time alone.
- Moving the clock backwards is recorded in history and warned about. Nothing is undone or refunded.
- Downtime days are per character. Granting days never moves the clock. Working days with
  "advance the clock" moves it once by the number of days, not once per character.
- The time of day shown comes from the system's world clock (in PF2e, the world creation date plus
  world time). Players see it only when PF2e lets players view its clock.

## Upgrade and recovery

See `MIGRATION-RECOVERY.md`. In short: older state is upgraded in memory and written on the next
change, **without an automatic backup**; newer state makes the manager read-only; unreadable state
makes it read-only and offers "Back up and start fresh".

## Known gaps

See `IMPLEMENTATION-STATUS.md`.
