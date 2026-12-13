# GM guide

How Scorpious187's PF2e & SF2e Activity Manager works at the table, from the GM's side.

This guide describes version 0.3.1. Where it says "PF2e only",
Starfinder (SF2e) worlds track the activity but never roll or change anything. In SF2e, Earn Income,
custom projects, cost of living and downtime events do work, in credits.

- [The idea in one minute](#the-idea-in-one-minute)
- [Opening the manager](#opening-the-manager)
- [The window](#the-window)
- [Parties and rosters](#parties-and-rosters)
- [Assigning activities](#assigning-activities)
- [Lanes: what a character can do at once](#lanes-what-a-character-can-do-at-once)
- [The world clock](#the-world-clock)
- [Resolving an activity](#resolving-an-activity)
- [Changes that need you](#changes-that-need-you)
- [Secret checks](#secret-checks)
- [Exploration activities (PF2e)](#exploration-activities-pf2e)
- [The encounter handoff (PF2e)](#the-encounter-handoff-pf2e)
- [Downtime](#downtime)
- [Downtime activities (PF2e)](#downtime-activities-pf2e)
- [Custom projects (PF2e, house rules)](#custom-projects-pf2e-house-rules)
- [What players do](#what-players-do)
- [History](#history)
- [Library and settings](#library-and-settings)
- [Working with other modules](#working-with-other-modules)
- [When something looks wrong](#when-something-looks-wrong)
- [A sample session](#a-sample-session)

## The idea in one minute

The manager is one window where you see what every character is doing, during exploration and
downtime. You assign activities (or accept what players propose), move the world clock forward, and
resolve each activity when it is done.

Activities are one of two kinds, and the window labels each one:

- **Assisted** (PF2e, and Earn Income in SF2e): the module rolls the check with the system's own roller, works out what
  the rules say happens, and **shows you every change before it makes it**. Nothing on a character
  sheet changes until you click **Apply**.
- **Track only**: the module records who is doing what and for how long. You run the activity at
  the table as usual and mark it finished.

Three rules hold everywhere:

- The module never rolls or changes anything on its own. Time passing only makes a task **Due**.
- Every change is applied once. Clicking twice, reloading mid-way, or two GMs at once never heals
  twice or pays twice.
- Anything the module does not handle (a feat variant, an unusual ruling) is shown to you as a
  decision, never silently assumed.

## Opening the manager

Any of these opens it:

- The **Activity Manager** button in the Token controls: select the Token tool group in the left
  toolbar; the button has a hiking-figure icon.
- The **Activities** button in the party sheet's title bar.
- A macro: **Library** tab → **Create launch macro**, then drag "Open Activity Manager" to your
  hotbar.
- From the console or another macro: `game.modules.get("pf2e-activity-manager").api.open()`.

Players can open it the same ways and see a reduced view (see [What players do](#what-players-do)).

## The window

From top to bottom:

- **Roster** picker, **New roster** and the world clock.
- **Clock controls** (GM): **+10 min**, **+1 hour**, **Custom…** and **To next (…)**, which jumps to
  the next moment something starts or becomes due.
- **Changes that need you** (GM, only when something needs a decision).
- Tabs: **Exploration**, **Downtime**, **History**, **Library** (the Library is GM only).

Each character in the roster gets a row: portrait, name, what they are doing, its status and time
left, the activity picker and the buttons that apply to it right now.

## Parties and rosters

The module uses the system's **party actor** automatically: its members are the roster. If you need
another grouping (a split party, NPC allies, a second group in the same world), use **New roster**,
name it and tick its members. Edit or delete it with the buttons next to the picker. Deleting a
roster deletes its tracked activities but keeps its history.

If a character is deleted or leaves the roster while still doing something, the activity is shown
under **Activities without a character** so you can cancel it.

## Assigning activities

1. In the character's row, pick an activity in the drop-down and click **Assign**.
2. A form asks for what the activity needs. Examples: the patient and difficulty for Treat Wounds,
   the item for Repair or Craft, the task level for Earn Income. Some activities need nothing.
3. If the activity's requirements are not met, the module says why: no healer's toolkit held, not
   trained, the patient is still immune, and so on. You can still assign it by giving a reason;
   the reason is logged.
4. If the character is already busy in that lane, you choose: **Start it when the current work
   ends** (queue it) or **Replace the current work** (needs a logged reason).

The row then shows the activity, its lane, its status (Active, Scheduled, Paused, Due…), and for
timed tasks the time left on the world clock.

Row buttons, shown only when they apply:

| Button | What it does |
|---|---|
| **Resolve** / **Roll check** | Finish the activity (or make its check) through the system. See [Resolving](#resolving-an-activity) |
| Activity steps (**Pay out**, **Craft check**, **Project check**, …) | One step of ongoing work. See the activity sections below |
| **Pause** / **Resume** | Stop the clock on a task without losing its progress |
| **Mark finished** | Track-only activities only: you ran it at the table |
| **Cancel** | Drop it. Nothing is undone on sheets |
| Lock icon (private note) | A note only you see, kept in this browser only |

The Exploration tab also tells you whether the module's choice matches the **exploration activities
on the character sheet** ("Matches the character sheet", "Character sheet differs"). The module
reads the sheet; it does not change it.

## Lanes: what a character can do at once

Each character has three lanes. One thing runs in each lane at a time; queued work waits its turn.

| Lane | Holds | Example |
|---|---|---|
| **Travel** | Continuous exploration activities | Avoid Notice, Scout, Defend, Search |
| **Task** | Timed exploration activities | Treat Wounds (10 min or 1 hour), Refocus, Repair, Identify Magic, Learn a Spell |
| **Downtime** | Downtime activities and projects | Earn Income, Craft, Retraining, custom projects |

Starting a task pauses the character's travel activity ("Paused while a task is under way"); when
the task ends, the travel activity resumes by itself. You cannot resume it by hand while the task
runs.

## The world clock

The module uses the world clock the system shows (the PF2e world clock in PF2e worlds).

- **Advancing:** the clock buttons first show a preview: the time before and after, and every task
  that would start or become due. Confirm with **Yes**; the clock moves once for everyone.
- **Due:** when a timed task's time is up, its status becomes **Due** and a **Resolve** button
  appears. Nothing is rolled or applied automatically.
- **Queued work** starts by itself when its turn comes, in order, even several within one jump.
- **Changes from elsewhere:** if another module, a macro or the system moves the clock, the module
  catches up the same way (only the active GM's browser does this).
- **Going backwards:** if the clock moves back, the module notes it in the history and warns you.
  It never undoes anything; check any task that was already Due.
- **Finishing early:** you can resolve an Active task before it is due. The form asks for a reason,
  which is logged.
- **Calendaria:** when the Calendaria module is active, the clock buttons move time with its
  cinematic time skip (setting **Use Calendaria's time skip**; not for moves of 10 minutes or less), and downtime days end at **dawn of
  the next day**: each day is its own skip to the next sunrise, so players see the days go by.
  Without Calendaria, downtime days move the clock by whole days at once.

## Resolving an activity

Clicking **Resolve** (or **Roll check**, or a step that needs a check) opens a short form:

1. **How is it decided?**
   - **Roll with the system:** the module rolls the check with the PF2e roller on your browser,
     using the character's real modifiers, and the system's chat card is posted (unless the check
     is secret).
   - **Ask <player> to roll:** shown when a player who owns the character is connected. The module
     posts the system's own check request in chat (the same kind the system's Check Prompt makes),
     spoken by the character and whispered to its owners and the GMs. The player clicks it and
     rolls as usual, with the system's roll dialog. A small window shows that you are waiting; it
     closes by itself when the roll arrives, or click **Stop waiting**. Only the requested roll
     counts: the right character, rolled by someone who owns it, with the requested skill and DC.
     The preview then shows the player's result, and the record notes who rolled.
   - **Enter the result:** for a physical die or a ruling. You pick the degree of success; it is
     recorded as decided by the GM.
   - **No check:** for activities without one.
2. **Skill** and **DC:** prefilled from the rules (for example Treat Wounds expert = DC 20; level-
   based DCs for Repair or Earn Income). Change them if your table rules differently.
3. **Secret check:** see [Secret checks](#secret-checks).
4. **Reason to finish early:** only for a timed task that is not due yet.

Next comes the **preview**: the result, and the exact list of changes, for example "Restore 13 Hit
Points", "Remove the wounded condition", "Treat Wounds immunity for 1 hour from the start of
treatment", "Add 6 cp". It also shows warnings and **Your call** notes for the things the module
does not decide for you. If requirements stopped being met since you assigned it (the toolkit was
dropped, the patient is now dying), the preview says so and asks for a reason before applying.

### Hero Points and other rerolls

A rolled check can be rerolled before you apply it, once, the way the system allows:

- **From the check's chat card:** the player (for a check they rolled) or you right-click the card
  and pick **Reroll using a Hero Point**, a Mythic Point, or keep new, lower or higher. The system
  rerolls and spends the point. The open preview closes and reopens with the kept roll; it notes
  "rerolled with a Hero Point".
- **From the preview:** click **Reroll** and pick the same choices. For a check with a chat card,
  this runs the system's own reroll on that card. For a secret check with no card, the module rolls
  again with the system's roller, spends the Hero Point (with the system's helper, as the system's
  reroll does) and keeps both rolls in GM-only storage; Mythic Points are not offered there.

The Hero Point is spent when you reroll, not when you apply, exactly as with the system's own
reroll. Closing the preview afterwards does not give it back. Any healing dice already rolled are
kept when the reroll doesn't change them.

Click **Apply**. The changes are made one at a time, in the order shown. If the world clock moved
while the preview was open, Apply refuses; open it again.

Some changes are **yours to make** (marked "you do this"), such as applying damage from the
system's chat card or healing a dying patient with the system's own buttons. The module waits for
you, and nothing listed after such a step happens until you confirm it.

## Changes that need you

If a change could not be made, or is yours to make, it appears at the top of the window under
**Changes that need you**, with what went wrong (for example "The character doesn't have enough
coins"). For each one:

| Button | Use it when |
|---|---|
| **It happened** | You checked the sheet and the change really is there (or you made it by hand) |
| **Skip** | The change should not happen. It will not be applied |
| **Retry** | You fixed the cause (for example added the coins) and want the module to try again |

Changes run strictly in order, so nothing after a failed step happens until you decide. Retrying
is safe: the module leaves a receipt on every sheet it changes and never applies the same change
twice.

## Secret checks

Foundry's and PF2e's own secret, blind and whispered rolls hide the result on screen, but the roll
(total, DC, result) is still sent to every player's browser. This module does it differently:

- A secret check is rolled on **your** browser and, by default, **no chat card is posted at all**.
- The total, DC and result are kept in GM-only storage in your browser. Players see only "Resolved
  by the GM". Other connected GMs receive a copy directly; a GM who logs in later gets the records
  from GMs who are online.
- Identify Magic and Create Forgery are always secret. For other activities, tick **Secret check**.
- **Asking a player to roll a secret check** uses the system's secret roll: the request carries the
  `secret` trait and hides the DC from players, and the system makes the player's roll a **blind
  roll**. The player sees "only the GM sees the result" and question marks; you see the result in
  the preview. The module then keeps the details GM-only, as for your own rolls. As with every
  Foundry blind roll, the numbers are still in that player's browser data.
- A player can still spend a Hero Point on a secret check: they reroll their blind card, or, for
  a check you rolled without a card, ask you and you use **Reroll** in the preview.

If you prefer the system's blind chat card as well, turn on the setting **Post the system's chat
card for secret checks**. The card is hidden in chat, but its numbers do reach players' browsers.

Some results cannot be secret because they are visible anyway (an Earn Income job's daily rate, a
custom project's progress); the module refuses to mark those secret rather than pretend.

## Exploration activities (PF2e)

| Activity | What the module does |
|---|---|
| **Treat Wounds** | Choose the patient, the difficulty (trained/expert/master/legendary) and whether to spend a full hour. Checks the healer holds or wears a healer's toolkit, has the Medicine rank for the difficulty (or Nature with Natural Medicine), and that the patient is injured and not immune. On a success it rolls the healing with the system and restores Hit Points (doubled for a full hour) and removes **wounded**. On a critical failure the damage is yours to apply from the chat card. In every case the patient gets the system's **Treat Wounds immunity** for 1 hour, counted from when treatment started. A dying patient is healed with the system's own buttons (its dying rules apply), and wounded is removed after that. Continual Recovery, Ward Medic, Risky Surgery, Assurance and Mortal Healing are shown to you as decisions |
| **Refocus** | Restores 1 Focus Point, up to the maximum |
| **Repair** | Choose the damaged item; needs a repair toolkit. Restores 5 + 5 × Crafting rank Hit Points on a success (10 + 10 × rank on a critical success); on a critical failure deals 2d6 minus Hardness, with a warning if that would destroy it |
| **Identify Magic** | Always secret; needs training in Arcana, Nature, Occultism or Religion. A success marks the chosen item identified. A failure records the 1-day wait before another try. On a critical failure the character believes false information: you tell the player something false, and nothing public shows the attempt failed |
| **Search, Investigate, Sense Direction, Cover Tracks, Track, Avoid Notice** | Run continuously while travelling. When you call for a check, **Roll check** records it (secret where the rules make it so) and the activity keeps running |
| Other exploration activities | Track only |

## The encounter handoff (PF2e)

When combat is about to start, click **Encounter handoff** on the Exploration tab. It shows, per
character, what their travel activity means for the start of the encounter, then applies it:

- **Avoid Notice:** the character's initiative skill is set to **Stealth**.
- **Scout:** the system's Scouting effect (the Incredible Scout version if anyone in the party has
  that feat).
- **Defend:** Raise a Shield, if the character holds a usable shield.
- **Search:** a note for you about a free secret Seek.

Nothing is rolled and no token is revealed: everyone rolls initiative as usual. The handoff can be
applied once per party per moment, so a double click does nothing extra. It does not switch
initiative back to Perception afterwards; do that on the sheet if needed.

## Downtime

Downtime runs on **downtime days**, and every character has their own.

1. **Grant days:** choose how many days and who gets them. Granting 7 days to four characters gives
   **each** of them 7. The world clock does not move.
2. **Assign** each character a downtime activity.
3. **Work days:** each character with a downtime activity spends up to that many of their own days
   on it. Tick **Also advance the world clock by these days** to move the clock once for the whole
   party, not once per character.

Each row shows "Downtime days: X left (Y of Z used)". Days worked are added to the activity: an
Earn Income job earns for them and the money goes straight onto the sheet, a Craft project counts
setup and extra days (and a finished item goes straight into the inventory), a custom project banks
them toward its next check.

Every downtime result is posted in chat as a short card, whispered to you and the character's
players: what happened, and each change made (✓), skipped, or still waiting for you.

### Cost of living

Each character's row on the Downtime tab has a **Cost of living** picker: Not tracked,
Subsistence, Comfortable, Fine or Extravagant, from your system's GM Core (coins in PF2e, credits in
SF2e; the row shows the weekly, monthly and yearly cost). Whenever downtime days pass (Work days, or
a calendar run), every tracked character in the party pays a seventh of the weekly cost per day,
after that day's income. Days spent on Subsist are free. Each charge gets a card; if a character
cannot pay, the charge waits in **Changes that need you**. Month and year rates are a little cheaper
than weeks: for a long stay, settle the difference by hand if you want it. In PF2e the book prices
short stays at inn and meal rates; the per-day charge is the module's simplification.

### Downtime events

Make a roll table of events (any Foundry roll table), choose it under **Downtime events** on the
Downtime tab, and set **Downtime events** in the module settings to once a week or once a month.
As downtime days pass, the module draws an event for each character and whispers it to the GMs
only. You decide what it means and what to tell the player.

### Long stretches (average progress)

When you assign **Earn Income** for a long stretch, set **Long stretch: after a failure, try again**
to a week (or a month, for downtime of years), as the GM Core suggests. If the job's check fails,
**Try the check again** appears once that many days have been worked; the new result sets the rate
from then on, and what was already earned stays. A success is never rerolled.

## The downtime calendar

For more than one activity over a stretch of days ("Earn Income for two days, rest for two days,
then Craft for three"), use the **Downtime calendar** button on the Downtime tab. In SF2e worlds the calendar
offers Earn Income only (the other SF2e downtime activities are track only).

1. **Plan downtime:** enter how many days the party has. Each character gets that many days, and
   the days are granted to them in the same step.
2. **Fill the days.** Each character has a tab with a calendar of their days: weekday columns and
   the world's real dates (from Calendaria when it is active, otherwise the system's world clock).
   **Whole party** shows everyone at once, one row each. In a day, pick **New: …**
   to add an activity (it asks for the same details as assigning it: task level, item to craft,
   patient...), or pick one of the character's tasks already on the calendar. **Fill all days** puts
   one choice on every day. Consecutive or separate days of the same task are one task: two days of
   Earn Income are one job with one check. The task list under the row shows each task and its
   days; the trash button removes a task.
3. **Get checks:** the planned days are fixed and the checks they need are listed. When they are
   listed depends on the setting **Downtime calendar: when checks are made**:
   - **All before the run** (default): every check is listed now, and all the days run at once.
   - **As the days come:** only the checks the first day needs are listed now. **Run the days** then
     runs every day up to the first one that needs a check (those days need no decision), stops,
     and lists that day's checks; when they are in, run again. The calendar shows "2 of 7 days run".
     Back to planning is no longer possible once days have run.

   The checks are: one for each
   Earn Income job, one for each Craft project whose setup ends in these days, one per day for
   Subsist and Treat Disease, one for Learn a Spell. Rest and retraining need none. Change the skill
   or DC if you need to. Then, for each check: **Ask … to roll** (or **Ask the players to roll** for
   all of them at once) posts the system's own check request to the character's players; **Roll with
   the system** rolls it yourself; or enter the result. A player's roll arrives by itself. A Hero
   Point reroll of the check's card is taken too (once, and only if the Hero Point was spent).
   **Back to planning** discards the results and lets you change the days.
4. **Run the days:** the preview names the days it covers ("Saturday 4 July to Sunday 5 July") and
   shows, per character, what each day does and every change in order. **Also move the world clock
   on** is ticked by default; with Calendaria the clock moves day by day to each dawn, with its
   cinematic and the day's work sounds. Then every change is made, each task on its own: if one
   waits for you (healing a dying character with the system's own tools, say), the others still go
   through. A card per character is posted in chat after the days have passed.

**Work sounds.** While downtime days pass (a calendar run, or Work days with the clock moving), short
sounds of the work play for everyone. In Pathfinder: sawing and hammering, the anvil for weapons
and armor, bubbling and bottles for alchemy and medicine, pages and writing for study and
retraining. In Starfinder: 3D printers, CNC machines, servos and drills; a plasma cutter and a
welder; lab equipment and a heart monitor; keyboards and computer chatter; a nightclub for
Performance; a starship's hum for Piloting. By default they follow the work done each day (at most
two clips a day); they can be random instead, or off. In Starfinder the second clip is the city
around the work (a skycar going by, a crowd, a buzzing neon sign) unless you turn off **Work
sounds: the city around the work**. The clips last as long as the day's time skip. Each user sets
their own volume (**Work sound volume**, 0 turns them off), and every clip fades in and out over
0.3 seconds. You can point each kind of work, and the city, at a folder of your own sounds.

What each activity does with its days on the calendar:

| Activity | On the calendar |
|---|---|
| **Earn Income** | One check when the job starts. Every planned day earns the rate; the money is added to the character's coins when the days run, and the job ends |
| **Craft** | Materials are paid on its first day; after the setup days the check is applied; extra days lower the remaining cost; the finished item goes into the inventory. Unfinished work carries over to the next calendar, where it can be planned again |
| **Long-Term Rest** | Each day restores Hit Points on its own |
| **Subsist**, **Treat Disease** | Each day has its own check and outcome |
| **Retraining** | Days add up across calendars; when its time is reached, its checklist opens |
| **Learn a Spell** | Takes less than a day: resolved once, on its first planned day |
| Create Forgery, custom projects | Not on the calendar: assign them as before |

**Players** open the same calendar. They can change only their own character's days, as a draft,
then **Send to the GM**. You get a notification and a GM-only chat card, the plan is listed under
**Waiting for you** at the top of the manager, the **Downtime calendar** button shows how many plans
are waiting, and the calendar opens on that character's tab (marked **Plan waiting**). There you see "Proposed by …" with their days; **Accept** puts them on
the calendar (if a requirement is not met, you are asked for a reason), or **Reject**. Either way
the player gets a chat card saying what you decided. A plan can keep activities you already
accepted and add others. Their task details are checked with the activity's rules on your side
when you accept.

## Downtime activities (PF2e)

In SF2e, only **Earn Income** works as below, with SF2e's own table in credits (Starfinder Player
Core); it pays onto the character's credstick. The other SF2e downtime activities are track only.

| Activity | How it runs |
|---|---|
| **Earn Income** | Assign with the **task level** you choose (not the character's level). **Roll check** makes the job's check with a trained skill; it sets the daily rate (critical success reads the next level's row; a critical failure ends the job). When one of the character's players is connected, the form asks them to roll by default. **Work days** add earnings, and the money goes onto the sheet at once. **Pay out** is offered only if something is still owed (for example after an interrupted payment). Days already worked before the check count at the rate it sets. **Resolve** ends the job and pays the rest, without another roll; its preview shows the days worked and the total, and says so if the job earned nothing because no days were worked. The check cannot be secret: the rate shows the result |
| **Craft** | Assign with the item (drag it onto the dialog from a sheet, the Items directory or a compendium; pasting its UUID also works), the quantity, whether the crafter has the formula (1 day of setup instead of 2) and, for uncommon or rarer items, your approval. Then follow the steps: **Start: pay materials** (half the price), work the setup days, **Craft check** (once), then either work extra days (each reduces the remaining cost) or **Pay the rest**. The finished item goes into the crafter's inventory as soon as nothing is left to pay. A failure ends the attempt (Remaster: you start over) and lets the materials be salvaged; a critical failure ruins some. Each charge and the delivery happen once |
| **Subsist** | One check (Survival or Society; you set the DC for the place). On a failure you decide on fatigue; on a critical failure the system's adverse Subsist effect is applied after you approve it |
| **Treat Disease** | Choose the patient; needs Medicine and a healer's toolkit, and the disease's DC. The result's modifier to the patient's next save against the disease is applied as an effect after you approve it |
| **Create Forgery** | Always secret; the result is GM-only |
| **Learn a Spell** | Choose the spell rank; takes 1 hour per rank (it runs in the task lane). The outcome and the material cost are shown; pay the cost and add the spell on the sheet yourself |
| **Long-Term Rest** | Works out and restores the Hit Points for the days rested. Other daily preparations stay with the system's own Rest for the Night |
| **Retraining** | Choose what is retrained (feat, skill increase, initial skill, class feature); shows the time it takes and a checklist. The module never deletes anything from the sheet: you make the change |
| Other downtime activities | Track only |

## Custom projects (house rules)

Both systems. In SF2e, materials and rewards are in credits and **Add examples** adds SF2e
examples: **Fund an expedition**, **Endow an institution**, **Back a business** and **Starship
refit**. The first three are investments. The Starfinder GM Core says an investment should change
the world rather than earn interest, so their rewards are notes; add a credits reward yourself if
your table wants a return. For work that goes on while the party adventures, use a crew (below).

### NPC crews: work while the party is away

**Add NPC worker** on a project puts an NPC (any actor outside the party) to work on a started
phase. From then on the NPC banks one work-day for every day the world clock moves on, however it
moves: Work days, the clock buttons, Calendaria or another module. No downtime days are needed.

- **Checks:** when the NPC has banked enough days for the phase's next check, you get a card
  (whispered to the GMs) and the crew row shows **Make the check**. Roll it with the system for the
  NPC, or enter the result. The NPC keeps banking days while it waits, so nothing is lost. After a
  month away, several checks may be due; make them one after another.
- **Phases:** the work counts for the NPC as a contributor. If **Move on to the next phase** is
  ticked, the NPC goes on to the next open phase when one completes, starting it from the
  stockpile. A phase's rewards go to the party member you named.
- **Halts:** the crew stops, with a card saying why, when the stockpile cannot cover the next
  phase's materials, the next phase already has as many workers as it allows, the work is done but
  the phase needs more different characters, no phase is open, the project was cancelled, or the NPC
  was deleted. Days while halted are not worked. Fix the cause (fill the stockpile, say) and press
  **Resume**.
- **Remove** takes the NPC off the project; banked days not yet covered by a check are lost.

Custom projects are your own rules for long efforts: repairing a fortress, research, building,
gathering supplies. They are always labelled **House rule**.

**How time works.** Each phase needs a number of **work-days**. Every downtime day a character
spends on it is one work-day, so three characters working four days each put in twelve. More helpers
finish a phase sooner, while each of them spends only their own downtime days: the world clock does
not move faster. Every few work-days (the phase's **check every**), the character makes the phase's
check, and the result scales the work those days count for. By default a critical success counts
150%, a success 100%, a failure nothing, and a critical failure takes away half as much. You can set
these per phase. The last check of a phase covers only what is left.

**Templates** (Library tab):

- **Add examples** adds four illustrative templates (fortification repair, construction, research,
  supply procurement).
- **New template** and **Edit** open the template editor. Each phase is a card with:
  - name and description, and **starts after** (other phases that must be finished first);
  - **time**: work-days needed, a check every so many work-days, how many different characters must
    take part, and the most who can work on it at once;
  - **what each check counts as**, in percent per degree;
  - **skill checks**: the skills allowed (tick them, or type lores) and the **DC**: by level with a
    difficulty (incredibly easy to incredibly hard), fixed, or set by you at the check;
  - **materials**: coins, and items dragged in from a sheet, the Items directory or a compendium.
    Items are matched by type (a torch is a torch, whoever put it in). They come from the project's
    stockpile when the phase starts;
  - **requirements** for each character working on it: a skill rank (in a named skill, or "the skill
    used"), a character level, a feat (drag it in), or an item held or worn (drag a toolkit in);
  - **rewards** for the character whose check finishes the phase: coins, items (drag them in), notes.

  **Save** checks everything and lists any problem; the version goes up by itself. Nothing in a
  template is ever run as code.
- Projects already started keep the version of the template they started with.
- **Import** and **Export** move templates between worlds. An import is all or nothing and never
  overwrites a template unless the file's version is higher. Files from version 0.1.0 still import;
  they are converted (their old progress target becomes work-days).
- Templates are readable by every player's browser: keep spoilers out of them.

**Running a project** (Downtime tab, **Projects** section):

1. **Start project:** pick a template and, optionally, a name.
2. **Add to stockpile:** pick a party member, then the coins and how many of each of their items to
   put in. They are taken from that character's sheet and the project's **Stockpile** line shows
   what it holds. Items a phase needs are marked "needed".
3. **Start phase** appears on a phase once the stockpile holds its materials; starting uses them up.
   A phase without materials needs no starting.
4. **Assign work** on a started phase: choose the character and skill. If they do not meet a
   requirement, the module lists it and asks for a reason to go ahead anyway. This uses their downtime
   lane, and a phase's limit on characters at once is enforced.
5. **Work days** bank work-days on each worker's assignment. When a worker has banked enough,
   **Project check** appears on their row: make the check, and the phase gains their days scaled by
   the degree. The preview shows it, for example "Critical success: +3 work-days on Foundation (5 of
   6)".
6. When a phase's work-days are done and enough different characters have worked on it, it
   completes; its rewards go to the character whose check finished it, once. Later phases unlock; the
   project completes when every phase has.

Players see each project's progress, stockpile and requirements read-only. Project checks are never
secret. **Cancel project** stops a project; its history stays. Projects are not on the downtime
calendar yet: use Work days and Project check for them.

## What players do

Players see the Exploration, Downtime and History tabs (no Library), for the rosters they belong to.
The setting **What players see** limits this further to characters they can observe.

- **Waiting for you.** Everything players have sent that you have not answered is listed at the
  top of the manager, on every tab and for every party: activity requests and downtime plans. Each
  has a **Show** button that takes you to it. When one arrives you also get a notification and a
  chat card only GMs see; if you were not connected, you are told when you log in.
- To choose an activity for a character they own, a player picks it and clicks **Propose**. The
  proposal appears in that character's row for you: **Accept** or **Reject**. A character has one downtime activity at a time on this tab; to split days between
  activities, players use the **Downtime calendar**. A player can
  **Withdraw** it before you decide. If the character is busy and the request cannot be queued
  after the current work, the row says "Accepting this replaces the character's current work":
  **Accept** then asks for a reason, which is logged, and the current work is cancelled. Such
  requests are never accepted automatically.
- With the setting **Accept track-only choices without review** on, proposals for track-only
  activities are accepted automatically. Assisted activities always wait for you.
- When you ask them to roll, they click the check request in chat and roll as usual. A secret check
  is a blind roll for them.
- Players never resolve, advance the clock, grant days or change sheets through the module.

## History

The History tab lists everything that happened, newest first: assignments, checks, changes made,
clock moves, days granted and worked, projects. Use **Show** to filter by kind and **Export** to save
the log as JSON. Players see entries for their own rosters, without any secret details. The log
keeps the most recent 200 entries.

## Library and settings

The **Library** tab (GM only) shows:

- **What this module can do in this world:** the capabilities found, including which parts are left
  to other modules.
- **Create launch macro.**
- **Project templates** (see [Custom projects](#custom-projects-pf2e-house-rules)).
- **Activities:** every activity in this world with its type, timing, duration, whether it is
  Assisted or Track only, its checks and its rules source.

Settings (Configure Settings → this module):

| Setting | Default | What it does |
|---|---|---|
| Accept track-only choices without review | Off | Player proposals for track-only activities are accepted automatically |
| What players see | Everyone in their rosters | Or only characters they can observe. This is a display choice, not secrecy: world data reaches every browser |
| Post the system's chat card for secret checks | Off | Also post the system's blind card for secret checks (its numbers reach players' browsers) |
| Downtime calendar: when checks are made | All before the run | Or as the days come: the calendar runs until a day needs a check, then asks for it |
| Use Calendaria's time skip | On | When Calendaria is active: its cinematic plays when the clock moves, and downtime days end at dawn |
| Work sounds | By the work done each day | Or random, or off |
| Work sound volume | 0.5 | Each user's own volume (shown to players too) |
| Work sounds: the city around the work | On | The day's second clip is a city sound (bundled in Starfinder only) |
| Your own sounds: workshop, forge, alchemy or lab, study, performance, piloting, city | Empty | A folder of your own clips for that kind of work, used instead of the bundled ones |

Only users with the **Modify Configuration Settings** permission (GMs, by default) can change
activity data. Others can view it.

## Working with other modules

None is required. If these are active, the module leaves part of an activity to them, and the
Library says so:

| Module | What it handles |
|---|---|
| PF2e Automations | The Treat Wounds immunity, when it applies it (outside combat, from the check's chat card). The module targets the patient for the roll and checks the immunity really appeared; otherwise it applies its own. Healing and wounded removal stay with this module |
| PF2e Avoid Notice (with "Raise PC shields when Defending" on) | Raising shields for Defend at combat start. The handoff still sets Stealth for Avoid Notice; PF2e Avoid Notice compares the results with enemies' Perception |
| PF2e Toolbelt (with its Identify tool on) | Identifying the item and remembering failed attempts. Identify Magic is still rolled secretly here; record the result in Toolbelt's Identify tool |

## When something looks wrong

| You see | What it means and what to do |
|---|---|
| "The world clock changed since you opened that preview" | Open the resolve form again; the plan must match the current time |
| "Earlier changes for this are still being applied" | Finish the item under **Changes that need you** first |
| "This character is already busy" | Queue the new activity, or replace the current one with a reason |
| "The patient is still immune to Treat Wounds" | The immunity is still running. In an encounter, the system ends it at the start of the patient's next turn |
| "The world clock moved backwards" | Nothing was undone. Check tasks that were already Due |
| "Saved activity data couldn't be read" | Everything is read-only and untouched. A GM can use **Back up and start fresh**, which saves the unreadable data in the world first. See `MIGRATION-RECOVERY.md` |
| "Saved activity data comes from a newer version" | Update the module; nothing can be changed until then |
| A warning that this Foundry or system version wasn't checked | The module still runs; report anything odd |
| The preview didn't change after a reroll | Only the system's reroll of the check's own chat card counts (its card menu, or **Reroll**). Rolling the check again from the request link is ignored. A reroll that claims a Hero Point is ignored if the character's Hero Points didn't go down |
| No **Ask … to roll** option | No player who owns the character is connected. Roll it yourself or enter the result |

## A sample session

**Overland travel, then a fight.** At the start of the session you assign the party's travel
activities: Avoid Notice for the rogue, Scout for the ranger, Defend for the fighter. The cleric
follows the expert. After an hour the cleric stops to Treat Wounds on the fighter. You assign it
(patient: fighter, expert DC 20), and the cleric's Follow the Expert pauses for the task. You click **To next (10 min)**: the preview says Treat
Wounds becomes due, and you confirm. You click **Resolve**, roll Medicine with the system, see
"Restore 18 Hit Points, remove wounded, immunity for 1 hour" and click **Apply**. Follow the Expert
resumes on its own. An ambush: you click **Encounter handoff**, which sets the rogue to Stealth for initiative,
gives the Scouting effect and raises the fighter's shield. Everyone rolls initiative.

**A week of downtime.** Back in town you **Grant days**: 7 to everyone. The wizard Earns Income
(task level 3), the alchemist Crafts a batch of elixirs, and the fighter and cleric work on the
"Fortification repair" project. You make the Earn Income check and the Craft materials payment, then
**Work days** (7, advancing the clock). You make the Craft check and the project checks as they come
up, **Pay out** the wizard, and **Deliver item** for the alchemist. Every coin and item change was
shown to you first and happened once.
