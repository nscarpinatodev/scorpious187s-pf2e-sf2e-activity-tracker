# Rules traceability

Last updated: 2026-11-28 (Phase 7).

For every activity and calculator the module knows about: where its rules come from, which system
and edition, what the module actually implements, and which feat variants are handled.

The module supports two systems, `pf2e` and `sf2e`. They are recorded separately, were audited
separately, and use separate activity IDs (`pf2e.treat-wounds`, `sf2e.treat-wounds`). **The PF2e
sections cover PF2e only. In SF2e only Earn Income is assisted (its own credits table); every other
SF2e activity is track only.** Cost of living, downtime events and average progress run in both
systems, each from its own GM Core (see "Long downtime").

## Read this first

- **Status values.** *Assisted:* the module rolls with the system's own roller on the GM's client
  (or takes a GM-entered result), previews every change, and changes documents only when the GM
  clicks Apply. *Track only:* recorded, never rolled or applied. *House rule:* not rules as written.
- **Source checked:** PF2e compendium source at tag `pf2e-8.7.2` (commit
  `42040d8b7850e7a99389887e2e0d8ae166b08815`), pack `pf2e.actionspf2e`. Document ID, name, traits
  and publication of every activity are in `tests/fixtures/pf2e-8.7.2-actions.json`, and
  `tests/unit/registry.test.ts` checks the definitions in `src/rules/builtin.ts` against it. All 27
  PF2e activity UUIDs below match that fixture.
- **Edition:** every PF2e entry is from Pathfinder Player Core, with the compendium's Remaster flag
  set. No legacy or Pathfinder Society variant is substituted.
- **Book pages: page not verified**, for every entry. The compendium documents carry the
  publication title but no page number, and the books were not consulted. The rules were read from
  the compendium documents and the system source named in each planner's header comment.
- No rules text is copied into the module or this file. Descriptions here are short paraphrases.
- **Conflicts and unsupported feats** become a "Your call" GM decision in the preview, never a
  silent change to the rules.

## PF2e (`pf2e`) activities

Publication for every row: Pathfinder Player Core, Remaster, page not verified. UUID prefix:
`Compendium.pf2e.actionspf2e.Item.`

| Activity | Module ID | Document ID | System traits | Lane | Status | Feat variants |
|---|---|---|---|---|---|---|
| Avoid Notice | `pf2e.avoid-notice` | `IE2nThCmoyhQA0Jn` | exploration | Travel | Assisted (travel check); encounter handoff | — |
| Defend | `pf2e.defend` | `cYtYKa1gDEl7y2N0` | exploration | Travel | Track only; encounter handoff | — |
| Detect Magic | `pf2e.detect-magic` | `Yb0C1uLzeHrVLl7a` | concentrate, exploration | Travel | Track only | — |
| Follow the Expert | `pf2e.follow-the-expert` | `tfa4Sh7wcxCEqL29` | auditory, concentrate, exploration, visual | Travel | Track only | — |
| Hustle | `pf2e.hustle` | `JuqmIAnkL9hVGai8` | exploration, move | Travel | Track only (Constitution-based limit not enforced) | — |
| Investigate | `pf2e.investigate` | `EwgTZBWsc8qKaViP` | concentrate, exploration | Travel | Assisted (travel check) | — |
| Repeat a Spell | `pf2e.repeat-a-spell` | `OQaFzDtVEOMWizJJ` | concentrate, exploration | Travel | Track only | — |
| Scout | `pf2e.scout` | `kV3XM0YJeS2KCSOb` | concentrate, exploration | Travel | Track only; encounter handoff | Incredible Scout: +2 version of the effect |
| Search | `pf2e.search` | `TiNDYUGlMmxzxBYU` | concentrate, exploration | Travel | Assisted (travel check) | — |
| Sustain an Effect | `pf2e.sustain-an-effect` | `UqUDWO0TuSzEAKpw` | concentrate, exploration | Travel | Track only | — |
| Cover Tracks | `pf2e.cover-tracks` | `SB7cMECVtE06kByk` | concentrate, exploration, move | Travel | Assisted (travel check) | — |
| Track | `pf2e.track` | `EA5vuSgJfiHH7plD` | concentrate, exploration, move | Travel | Assisted (travel check) | — |
| Sense Direction | `pf2e.sense-direction` | `fJImDBQfqfjKJOhk` | exploration, secret | Travel (when called for) | Assisted (travel check, secret by default) | — |
| Treat Wounds | `pf2e.treat-wounds` | `1kGNdIIhuglAjIp9` | exploration, healing, manipulate | Task, 10 min (1 hour with "full hour") | Assisted | See below |
| Refocus | `pf2e.refocus` | `OSefkMgojBLqmRDh` | concentrate, exploration | Task, 10 min | Assisted (no check) | Class-specific Refocus feats: not reviewed |
| Repair | `pf2e.repair` | `bT3skovyLUtP22ME` | exploration, manipulate | Task, 10 min | Assisted | Quick Repair: not implemented (GM note) |
| Identify Magic | `pf2e.identify-magic` | `eReSHVEPCsdkSL4G` | concentrate, exploration, secret | Task, 10 min | Assisted, always secret | — |
| Identify Alchemy | `pf2e.identify-alchemy` | `Q4kdWVOf2ztIBFg1` | concentrate, exploration, secret | Task, 10 min | Track only | — |
| Decipher Writing | `pf2e.decipher-writing` | `d9gbpiQjChYDYA2L` | concentrate, exploration, secret | Task, GM-set | Track only | — |
| Learn a Spell | `pf2e.learn-a-spell` | `Q5iIYCFdqJFM31GW` | concentrate, exploration | Task, 1 hour per spell rank | Assisted | — |
| Earn Income | `pf2e.earn-income` | `QyzlsLrqM0EEwd7j` | downtime | Downtime | Assisted, never secret | Experienced Professional: GM decision only |
| Craft | `pf2e.craft` | `rmwa3OyhTZ2i2AHl` | downtime, manipulate | Downtime | Assisted | Alchemical Crafting, Magical Crafting: checked as requirements |
| Subsist | `pf2e.subsist` | `49y9Ec4bDii8pcD3` | downtime | Downtime | Assisted | — |
| Retraining | `pf2e.retraining` | `24PSsn1SKpUwYA1X` | downtime | Downtime | Assisted (no check; manual checklist) | — |
| Treat Disease | `pf2e.treat-disease` | `TC7OcDa7JlWbqMaN` | downtime, manipulate | Downtime | Assisted | — |
| Long-Term Rest | `pf2e.long-term-rest` | `DXIZ4DHGxhZiWNWb` | downtime | Downtime | Assisted (no check) | — |
| Create Forgery | `pf2e.create-forgery` | `ftG89SjTSa9DYDOD` | downtime, secret | Downtime | Assisted, always secret | — |

Learn a Spell is an exploration activity in the Remaster (1 hour per spell rank), so it runs in the
task lane, although its planner lives with the downtime planners.

### What each assisted PF2e activity does

Planner files are under `src/rules/`. Each names its compendium document and paraphrases the rule
in its header comment.

**Treat Wounds** (`exploration.ts`)

- Requirements checked: trained Medicine (or Nature, see Natural Medicine); a healer's toolkit worn
  or held; a living, injured patient; the chosen tier's rank (trained DC 15, expert DC 20 +10 HP,
  master DC 30 +30 HP, legendary DC 40 +50 HP, from the system's simple DCs).
- Outcomes: critical success 4d8 + bonus, success 2d8 + bonus, both remove wounded; failure
  nothing; critical failure 1d8 damage. "Full hour" doubles the healing. Dice are rolled with the
  system's `DamageRoll`.
- Healing is capped at maximum HP. A dying patient (or one at 0 HP) is never healed by the module:
  the step becomes manual, for the GM to apply from the system's chat card. Critical failure
  damage is always a manual step on the card.
- Immunity: the system's Treat Wounds immunity effect, with its start set to the start of
  treatment, whatever the result. The module also records a one-hour cooldown from that start; a
  new Treat Wounds on the same patient is refused before it ends (a GM can override with a reason).
- Feat variants: **Continual Recovery, Ward Medic, Risky Surgery, Assurance:** not implemented; the
  preview lists a GM decision when the healer has the feat. **Natural Medicine:** partly
  implemented: Nature is accepted when ranked higher than Medicine; the wilderness bonus is the
  GM's call. **Mortal Healing:** GM note only.

**Refocus** (`exploration.ts`): requires a focus pool that is not full; restores 1 Focus Point up to
the maximum. No check.

**Repair** (`exploration.ts`): requires a repair toolkit and a damaged, not destroyed item with Hit
Points. Suggested DC: level-based for the item's level and rarity. Critical success restores 10 +
10 per Crafting rank, success 5 + 5 per rank, capped at maximum; critical failure deals 2d6 minus
Hardness to the item, with a warning if that would destroy it. Quick Repair: GM note only.

**Identify Magic** (`exploration.ts`): always secret. Requires training in Arcana, Nature, Occultism
or Religion; DC set by the GM. Success or critical success marks the target item identified.
Failure records a public one-day wait on the item. Critical failure records **no** public wait
(the character believes they succeeded) and asks the GM to give false information; the module
never invents it. Public state shows "Resolved by the GM."

**Travel checks** (`exploration.ts`): Search, Investigate, Sense Direction, Cover Tracks, Track and
Avoid Notice. The GM makes a check when the situation calls for it; the module records it and keeps
the activity running. Search, Investigate, Sense Direction and Avoid Notice default to secret. The
module never reveals a hidden creature or object, never rolls against every token, and never
decides what is found.

**Encounter handoff** (`encounter.ts`): an explicit GM action with a preview, one per party per
world time. Avoid Notice sets the character's initiative statistic to Stealth (the previous value
is kept in the receipt; it is not restored automatically). Scout applies the system's "Effect:
Scouting" (+1 circumstance to initiative) once to each party member who lacks it, or the Incredible
Scout version (+2). Defend applies the system's Raise a Shield effect only to a character holding a
shield that is not broken. Search adds a note that the GM may call for a free secret Seek. The
module rolls no initiative.

**Earn Income** (`earn-income.ts`, `downtime-planners.ts`): the GM picks a task level (0–20); the
suggested DC is the level-based DC for it. One check starts the job: critical success pays the
next row up, success the task level's row, failure the failure column with a GM note that the
employer may shorten the job, critical failure nothing and ends the job. The daily rate is stored
on the job; each downtime day worked accrues it with no new roll, including days worked on the
assignment before the check was made (they count at the rate the check sets, unless it is a
critical failure); a payout step adds the unpaid balance to the character's coins once. Finishing
the job (Resolve) makes no new check. Never secret (the stored rate would reveal the degree).
Untrained skills are refused. Experienced Professional: never applied automatically; a GM decision
explains when it would change the result.

**Craft** (`craft.ts`, `downtime-planners.ts`): stages are start (pay at least half the Price in
materials, rounded up), setup days (2, or 1 with the formula), one Crafting check (level-based DC
for the item), then extra days (each reduces the remaining cost by the income-table value for the
crafter's level and rank) or paying the remainder, then delivery of the item once. Failure: nothing
is made, materials salvaged (manual step). Critical failure: 10% of the materials ruined, rounded
up, the rest salvaged (manual step). Requirements checked: item level, Crafting rank (master at
item level 9+, legendary at 17+), Alchemical or Magical Crafting for those items, GM-granted access
for uncommon or rarer items. Tools, workshop and item-specific prerequisites are a GM decision.
Delivery follows the system's `craftItem` (PF2e 8.7.2): the item is identified, sized for the
crafter, and stacked onto a matching stack. Not supported: spell consumables (scrolls, wands), which
the system makes from a spell; the GM handles those by hand.
The batch-size calculator (`batchSize`, batches of 4 for consumables, from system code; book
source not confirmed) exists but is not used by the planner: the GM enters the quantity.

**Subsist** (`downtime-misc.ts`): outcome text by degree. Failure: a GM decision about fatigue.
Critical failure: applies "Effect: Adverse Subsist Situation" as a step of the GM-approved
operation, plus a GM decision.

**Treat Disease** (`downtime-misc.ts`): trained Medicine and a healer's toolkit. Applies "Effect:
Treat Disease" (+4, +2 or −2 to the next save; nothing on a failure) as a step, with a GM note to
check the value the effect shows. Never changes the disease stage.

**Create Forgery** (`downtime-misc.ts`): always secret, default DC 20. Critical success counts as
success and critical failure as failure (the document lists only two results). No steps at all;
the result is GM-only.

**Learn a Spell** (`downtime-misc.ts`): DC and cost from the Learning a Spell table by spell rank.
Critical success charges half the cost (rounded up), success the full cost, failure nothing,
critical failure half. Adding the spell is a manual step: the module never edits a spellbook.

**Long-Term Rest** (`downtime-misc.ts`): restores max(Constitution modifier, 1) × 2 × level Hit
Points, capped at maximum. Nothing else; the system's Rest for the Night is not called.

**Retraining** (`downtime-misc.ts`): no check. A manual checklist (teacher, valid choice, the
change itself, dependent choices). A feat, skill increase or initial skill takes 7 days; a class
feature takes a GM-set time. The module never deletes a feat or changes a class feature.

### Why the system's own helpers are not reused

Recorded in the planners' header comments (`downtime-planners.ts`, `earn-income.ts`, `craft.ts`,
`downtime-misc.ts`, `exploration.ts`):

- **Earn Income:** the system's dialog rolls the check but never pays coins, and treats
  Experienced Professional more broadly than the rule. Calling it as well would roll twice.
- **Craft:** the system's card gives the item for half price at once and tracks no days or
  remaining cost. Calling it as well would roll twice and hand over the item early.
- **Create Forgery:** the system's callback creates a "Forged Document" item on the player's actor
  holding the DC and the total, which document permissions send to the owner.
- **Treat Wounds:** the system's action only posts chat cards. The module rolls with the system's
  roller and never calls the action as well, so nothing is doubled.
- **Long-Term Rest:** the system's `restForTheNight` also recharges resources, lowers conditions and
  deletes temporary items.

## Calculators (PF2e, `src/rules/tables.ts` and `src/rules/degree.ts`)

| Calculator | Source | Status |
|---|---|---|
| Income Earned table, task levels 0–20 plus the "20 (critical success)" row | `src/scripts/macros/earn-income.ts` (`REWARDS_BY_LEVEL`) at `pf2e-8.7.2`; matches the Player Core table in the Earn Income document | Implemented, copied, integer copper |
| Level-based DCs, levels −1 to 25 | `src/module/dc.ts` (`dcByLevel`) | Implemented. Throws outside the range (the system silently returns 14) |
| DC adjustments and rarity adjustments | `src/module/dc.ts` | Implemented |
| Simple DCs by rank | `src/module/dc.ts` (`simpleDCs`) | Implemented. Proficiency Without Level: not supported |
| Learning a Spell table, ranks 1–10 | Table in the Learn a Spell document | Implemented. Rank 10 is DC 41 as the table says; the system's `calculateSpellDC` gives 39 and is not used |
| Degree of success for hand-entered totals | Player Core, "Degrees of Success", page not verified | Implemented: ±10 thresholds, natural 20 and 1 shift one step, clamped. When the system rolls, its own degree is used instead |
| Craft cost and outcome | Craft document | Implemented: materials rounded up, critical failure loss rounded up (the system rounds both down) |

## Rerolls (PF2e, `src/rules/check-request.ts`, `src/adapters/check-requests.ts`)

| Field | Value |
|---|---|
| System | PF2e (verified against pf2e 8.7.2). SF2e: not audited; the system's reroll is used only where `game.pf2e.Check.rerollFromMessage` exists |
| Rule | Hero Points: spend one to reroll a check and use the second result (a fortune effect). Player Core, "Hero Points"; page not verified |
| System source | `CheckPF2e.rerollFromMessage` and the chat card menu (Hero Point, Mythic Point, keep new, keep lower, keep higher) in `pf2e.mjs` 8.7.2 |
| Status | Assisted. A check with a chat card is rerolled by the system only, from the card's menu or the preview's **Reroll** button; the module takes the kept roll. A secret check with no card is rerolled by the module with the system's roller and the system's reroll options (`check:reroll`, `check:reroll:hero-points`), and the Hero Point is spent with the system's `updateResource`, as the system's reroll does |
| Not supported | A Mythic Point reroll of a secret check with no card (the system changes the proficiency modifier on the card; enable the setting for secret chat cards, or reroll by hand). More than one reroll of a check, as the system's menu also refuses |

Keep rules match the system's: a Hero Point or Mythic Point keeps the new roll; "keep higher" and
"keep lower" compare totals, and a tie keeps the new roll. A reroll that claims a Hero Point or
Mythic Point is accepted only if the character's count went down.

## Downtime calendar (PF2e, `src/rules/plan-runner.ts`, `src/domain/plans.ts`)

The calendar adds no rule of its own: it runs each planned day with the activity's own rules module,
in day order, and records one check per job (Earn Income, Craft) or per day (Subsist, Treat
Disease), as those activities do when assigned on their own.

| Point | How it is handled |
|---|---|
| Earn Income over several days | One check sets the rate; each planned day earns it (Player Core, Earn Income). Separate stretches of the same task are the same job |
| Craft across calendars | Setup days, the check after them, extra days and payment follow the Craft rules above; unfinished work carries to the next calendar. A failure ends the attempt (Remaster: start over) |
| Check before the day it belongs to | Checks are gathered before the days run, at the GM's choice ("checks first"). The result is applied on the day the rules call for it (a Craft check at the end of setup) |
| Days granted | Planning N days grants N days to each member; running the calendar spends them, free days included |
| Not on the calendar | Create Forgery (always secret) and custom projects (house rule, checks per cadence) |

## Custom projects (`pf2eam.custom-project`)

**House rule.** Not rules as written; no Paizo book defines these projects.

| Field | Value |
|---|---|
| System | Both. Pays and rewards in the world's currency: PF2e coins, SF2e credits (credsticks, then UPBs) |
| Source | GM-defined templates. Publication recorded as "House rule (GM-defined project)" |
| Edition | Not applicable |
| Status | Assisted, house rule, always public |
| Examples | Per system, in `src/rules/project-templates.ts`. PF2e: Fortification repair, Construction, Research, Supply procurement. SF2e (credits, SF2e skills): Fund an expedition, Endow an institution, Back a business (investments, note rewards only; see "Long downtime"), Starship refit. Each labelled as a house rule. The Research example borrows only the general shape of a Victory Points-style subsystem; every number is a GM choice |

How it works (template schema 2): a phase needs a number of work-days. A character assigned to it
banks one work-day per downtime day worked; every `checkEvery` work-days (or what is left) one check
is made, and the days it covers count at the template's percentage for the degree (default 150 /
100 / 0 / −50). Several characters on one phase each bank and check their own days, so the work adds
up while each spends only their own time; the world clock is not involved. Progress is kept in
hundredths of a work-day. Materials come from a per-project stockpile: party members put in coins and
items (taken from their sheets by an operation; a deposit counts only once its step is done, and a
skipped step voids it); starting a phase uses its materials, and a phase with materials cannot be
worked on before it starts. Items are matched by the system's item slug. Requirements (a skill rank,
a level, a feat, an item held or worn) are checked for each worker; a character who does not meet
them needs a logged GM reason. A phase's rewards go once, to the contributor whose check completes
it. Each project keeps its own copy of the template it started from.

Schema 1 templates (0.1.0) are converted when read: work-days = cadence × the checks a success-only
run needed to reach the target; percentages are each degree's progress relative to a success; coin
costs become materials and item costs become notes (they had no slug). Projects' progress is rescaled
in proportion, and a phase whose costs were paid counts as started (world state schema 3 → 4).

## Project crews (both systems, house rule)

**House rule**, an extension of custom projects. The GM Cores' "Investments" (PF2e GM Core, Running
Downtime; Starfinder GM Core pg. 49) only say a long project can carry on in the background if a
trustworthy, competent person runs it; no book gives numbers. The module's reading:

| Rule | Implementation |
|---|---|
| Time | One work-day per whole world day (86,400 s) since the NPC started, counted by the active GM whenever the world clock changes. A rewind banks nothing |
| Checks | The phase's own checks, cadence, DC and degree scaling, exactly as for a character (`contribute`); counted for the NPC as a contributor. Rolled with the system for the NPC actor, or entered by the GM. Days keep banking while a check waits |
| Rewards | Go to the party member the GM named, through an operation with receipts |
| Moving on | Optional: to the first open phase in template order (one using the worker's skill first), started from the stockpile |
| Halting | Not enough materials for the next phase, the next phase full (`maxWorkers`, counting characters and crew), the work done but too few contributors, no open phase, project cancelled, NPC deleted. Days while halted are not worked; the GM resumes |

Code: `src/domain/crews.ts` (world state `crews`, schema 7), `src/app/controller.ts` (clock sync,
checks), `src/ui/manager/flows.ts` (dialogs).

## Long downtime: cost of living, events, average progress (both systems)

Each system's own GM Core chapter "Running Downtime", recorded separately. Neither book is used
for the other system. Sources: PF2e GM Core (Remaster), Running Downtime (pg. 44 chapter),
2e.aonprd.com Rules IDs 2621 (Cost of Living), 2614 (Events), 2615 (Average Progress), 2619
(Investments); Starfinder GM Core pg. 46–49, 2e.aonsrd.com/rules 696 (Cost of Living), 689
(Events), 690 (Average Progress), 694 (Investments). Read 2026-11-29.

| Rule | Implementation | Status |
|---|---|---|
| **Cost of living**, PF2e table (`src/rules/cost-of-living.ts`) | Subsistence 4 sp / 2 gp / 24 gp; Comfortable 1 gp / 4 gp / 52 gp; Fine 30 gp / 130 gp / 1,600 gp; Extravagant 100 gp / 430 gp / 5,200 gp (week / month / year). Subsisting is free | Assisted, PF2e. **Simplification:** charged by the day at the weekly cost ÷ 7 (carried over in sevenths, so a week costs exactly the weekly amount). For short stays the PF2e book points at inn and meal prices instead; the GM can settle those by hand |
| **Cost of living**, SF2e table | Subsistence free; Comfortable 10 / 40 / 400 credits; Fine 300 / 1,300 / 16,000; Extravagant 1,000 / 4,300 / 52,000 | Assisted, SF2e. Charged by the day at the weekly cost ÷ 7, which is the Starfinder book's own rule for short stays |
| Cost of living: when | Both books: deduct after income from other downtime activities. The module charges after the days' income is paid (Work days, or a calendar run), for every roster member with a standard set, for every day that passed; days spent on Subsist cost nothing | Month and year rates (slightly cheaper than weeks) are shown, not charged |
| **Events** | Both books: about one event per character per week or month (or four per year), chosen to suit them. The module draws from a GM roll table (any world RollTable) every 7 or 30 downtime days per character and whispers the result to the GMs | Assisted, both systems. The events themselves are the GM's content; no table from either book is copied |
| **Average progress** | Both books: for a long stretch, one task level; if the check fails, try again after a week (or a month for downtime of years); a success is not rerolled for a critical success. Earn Income's "Long stretch" option stores the interval on the job and offers **Try the check again** once that many days have been worked since the check, only after a failure. The retry sets the rate from then on; income already earned stays | Assisted, both systems (Earn Income only). The book's example of occasional higher-level tasks is left to the GM (a second Earn Income job) |
| **Investments** | Both books: investing money does not earn interest; it changes the setting, the time matters more than the money, and a long project can run in the background under a trustworthy NPC | Not a mechanic. SF2e example project templates (Fund an expedition, Endow an institution, Back a business) have note rewards only. A credits return would be a house rule the GM adds. Background work by an NPC: project crews (see "Project crews") |

## Starfinder Second Edition (`sf2e`)

SF2e is a separate system and is recorded separately. Nothing in the PF2e sections above is
assumed to hold here. **One SF2e activity is assisted: Earn Income**, with SF2e's own Income Earned
table. Every other SF2e activity is track only. Custom projects (house rules) run in SF2e, paid in
credits. No encounter handoff is registered in an SF2e world.

### SF2e Earn Income (`sf2e.earn-income`, assisted)

| Field | Value |
|---|---|
| System | SF2e |
| Source | Starfinder Player Core pg. 186, "Earn Income"; compendium `Compendium.sf2e.actions.Item.QyzlsLrqM0EEwd7j` (installed SF2e 1.7.2 pack, read from a copy); matches 2e.aonsrd.com/actions/47 |
| Edition | Starfinder Second Edition |
| Table | Table 4-2 Income Earned, credits per day, task levels 0–20 and "20 (critical success)" (`SF2E_INCOME_BY_TASK_LEVEL`). Not PF2e's table in other units: below task level 4 SF2e pays 1 credit on a failure and 1 credit at trained level 0 |
| Conflict | SF2e 1.7.2's own Earn Income dialog (`EarnIncomeDialog.REWARDS_BY_LEVEL` in sf2e.mjs) still carries PF2e's coin table. The module follows the book |
| DCs | Level-based DCs: SF2e 1.7.2 carries the same table as PF2e (sf2e.mjs `dcByLevel`, checked) |
| Feats | Experienced Professional is not looked for in SF2e: SF2e's feats were not audited |
| Status | Assisted: the GM rolls with the system (or enters a result); income is paid in credits as days are worked. Runtime-tested (MANUAL-QA Run 12) |

### SF2e credits

Credits are held on credsticks (treasure, category "credstick", balance = `system.price.value.sp`)
and UPBs (slug "upb", counted by quantity), as SF2e 1.7.2's own inventory keeps them
(`ActorInventory#addCurrency`/`#removeCurrency`). Stored amounts are copper-equivalents; a credit is
10, SF2e's own value. Payments take credsticks first, then UPBs. See `src/adapters/credits.ts` and
docs/API-AUDIT.md.

- **Source checked:** SF2e source at tag `sf2e-1.7.2` (the same commit as `pf2e-8.7.2`), pack
  `sf2e.actions`, and the installed SF2e 1.7.2 compendium. The two matched for every document
  compared (106 of 106). Facts are in `tests/fixtures/sf2e-1.7.2-actions.json`.
- **How the SF2e pack is built:** SF2e's own files, plus PF2e files listed in `duplicates.json`,
  copied with the same document ID and a Starfinder publication. A shared ID does not mean a shared
  document: Treat Wounds, Repair, Craft, Earn Income, Subsist, Treat Disease, Decipher Writing,
  Learn a Spell and Sense Direction are SF2e's own documents, and their text differs.
- **Edition:** Starfinder Second Edition, Starfinder Player Core. **Page not verified** for every entry.
- **Runtime:** no SF2e world has been tested.

Publication for every row: Starfinder Player Core. Status for every row: **Track only.** UUID prefix:
`Compendium.sf2e.actions.Item.`

| Activity | Module ID | Document ID | Origin | System traits | Classification | Feat variants |
|---|---|---|---|---|---|---|
| Avoid Notice | `sf2e.avoid-notice` | `IE2nThCmoyhQA0Jn` | PF2e document copied | exploration | Continuous | — |
| Defend | `sf2e.defend` | `cYtYKa1gDEl7y2N0` | PF2e document copied | exploration | Continuous | — |
| Detect Magic | `sf2e.detect-magic` | `Yb0C1uLzeHrVLl7a` | PF2e document copied | concentrate, exploration | Continuous | — |
| Follow the Expert | `sf2e.follow-the-expert` | `tfa4Sh7wcxCEqL29` | PF2e document copied | auditory, concentrate, exploration, visual | Continuous | — |
| Hustle | `sf2e.hustle` | `JuqmIAnkL9hVGai8` | PF2e document copied | exploration, move | Continuous | — |
| Investigate | `sf2e.investigate` | `EwgTZBWsc8qKaViP` | PF2e document copied | concentrate, exploration | Continuous | — |
| Repeat a Spell | `sf2e.repeat-a-spell` | `OQaFzDtVEOMWizJJ` | PF2e document copied | concentrate, exploration | Continuous | — |
| Scout | `sf2e.scout` | `kV3XM0YJeS2KCSOb` | PF2e document copied | concentrate, exploration | Continuous | — |
| Search | `sf2e.search` | `TiNDYUGlMmxzxBYU` | PF2e document copied | concentrate, exploration | Continuous | — |
| Cover Tracks | `sf2e.cover-tracks` | `SB7cMECVtE06kByk` | PF2e document copied | concentrate, exploration, move | Continuous | — |
| Track | `sf2e.track` | `EA5vuSgJfiHH7plD` | PF2e document copied | concentrate, exploration, move | Continuous | — |
| Analyze Environment | `sf2e.analyze-environment` | `PKu1HhCbmhuwm82o` | SF2e's own | concentrate, exploration | Continuous | — |
| Livestream | `sf2e.livestream` | `n2QwzNZLrpVnM58K` | SF2e's own | concentrate, exploration | Continuous | — |
| Sense Direction | `sf2e.sense-direction` | `fJImDBQfqfjKJOhk` | SF2e's own | exploration, secret | When called for | — |
| Treat Wounds | `sf2e.treat-wounds` | `1kGNdIIhuglAjIp9` | SF2e's own | exploration, healing, manipulate | Timed, 10 min | Continual Recovery, Ward Medic, Assurance: flagged, not implemented |
| Refocus | `sf2e.refocus` | `OSefkMgojBLqmRDh` | PF2e document copied | concentrate, exploration | Timed, 10 min | — |
| Repair | `sf2e.repair` | `bT3skovyLUtP22ME` | SF2e's own | exploration, manipulate | Timed, 10 min | Quick Repair: flagged, not implemented |
| Identify Magic | `sf2e.identify-magic` | `eReSHVEPCsdkSL4G` | PF2e document copied | concentrate, exploration, secret | Timed, 10 min | — |
| Decipher Writing | `sf2e.decipher-writing` | `d9gbpiQjChYDYA2L` | SF2e's own | concentrate, exploration, secret | Timed, GM-set | — |
| Learn a Spell | `sf2e.learn-a-spell` | `Q5iIYCFdqJFM31GW` | SF2e's own | concentrate, exploration | Timed, GM-set | — |
| Install Upgrade | `sf2e.install-upgrade` | `d4vJxq49lUb7fGXq` | SF2e's own | exploration, manipulate | Timed, 10 min | — |
| Implant Augmentation | `sf2e.implant-augmentation` | `Iy3IsWEfMLGiVAPv` | SF2e's own | exploration, manipulate | Timed, GM-set | — |
| Recharge | `sf2e.recharge` | `ydUK0TjHlK8VKgbs` | SF2e's own | exploration, manipulate | Timed, GM-set | — |
| Earn Income | `sf2e.earn-income` | `QyzlsLrqM0EEwd7j` | SF2e's own | downtime | Project | — |
| Craft | `sf2e.craft` | `rmwa3OyhTZ2i2AHl` | SF2e's own | downtime, manipulate | Project | — |
| Subsist | `sf2e.subsist` | `49y9Ec4bDii8pcD3` | SF2e's own | downtime | Timed, GM-set | — |
| Retraining | `sf2e.retraining` | `24PSsn1SKpUwYA1X` | PF2e document copied | downtime | Project | — |
| Treat Disease | `sf2e.treat-disease` | `TC7OcDa7JlWbqMaN` | SF2e's own | downtime, manipulate | Timed, GM-set | — |
| Create Forgery | `sf2e.create-forgery` | `ftG89SjTSa9DYDOD` | PF2e document copied | downtime, secret | Project | — |

29 entries.

### Differences from PF2e

| Item | PF2e | SF2e |
|---|---|---|
| Automation | 18 activities assisted, plus handoff and custom projects | Earn Income assisted (credits), custom projects |
| Sustain an Effect, Identify Alchemy, Long-Term Rest | Registered | Not registered (no such document) |
| Analyze Environment, Implant Augmentation, Install Upgrade, Livestream, Recharge | Not registered (no such document) | Registered, track only |
| Treat Wounds and Treat Disease requirement shown | Healer's toolkit | Medkit |
| Treat Wounds feats flagged | Continual Recovery, Ward Medic, Risky Surgery, Assurance; Natural Medicine partly handled | Continual Recovery, Ward Medic, Assurance |
| "Remaster" label in the Library tab | Shown | Not shown |

### Where the PF2e specifications do not transfer to SF2e

Recorded per `AGENTS.md`:

- SF2e pays in credits, not coins. Since 0.3.0 credits are supported (credsticks and UPBs), and
  Earn Income, custom projects and cost of living pay and charge them. SF2e's Craft (UPBs, Tech and
  Magical Crafting), Learn a Spell and Subsist were not audited and stay track only.
- The handoff effects (Scouting, Raise a Shield) are PF2e compendium documents; SF2e's were not audited.
- SF2e's Treat Wounds and Treat Disease are different documents (medkit); their outcomes were not read.
- SF2e feats that mention these activities were found and **not reviewed**: Battle Medicine,
  Biowaste Schmiowaste, Empathetic Healing, Kiss it Better, Magic Coagulant, Medicinal Trinket,
  Repair Expert, Revitalized by the Drift, Stitch Flesh, Unusual Treatment (Treat Wounds); Fly
  Anything, Pit Stop, Repair Array, Repair Expert, Repair Module, Scrapper's Ingenuity, Shield Ace
  Dedication, Technomagical Scrapper, Tinkering Fingers (Repair).

### SF2e activities deliberately not included

| Document | Publication | Reason |
|---|---|---|
| Access Infosphere, Hack, Operate Device, Navigate, Plot Course | Starfinder Player Core | Skill actions; candidates for later |
| Borrow an Arcane Spell, Coerce, Gather Information, Impersonate, Make an Impression, Squeeze | Starfinder Player Core | Same policy as PF2e |
| Research; Bribe Contact, Gain Contact, Gossip, Scout Location, Secure Disguises; Forge Credentials, Search Infosphere | Starfinder GM Core | Subsystem activities |
| Host Spirit | Starfinder Guilt of the Grave World | Adventure-specific |
| Re-Forge Solar Weapon | Starfinder Player Core | Class action |

## PF2e activities deliberately not included

| Document | Publication | Reason |
|---|---|---|
| Compose Missive | Pathfinder Treasure Vault (Remastered) | Not in the rules contract |
| Research | Pathfinder GM Core | Subsystem; a custom project template can model it as a house rule |
| Affix a Talisman, Borrow an Arcane Spell, Coerce, Gather Information, Impersonate, Make an Impression, Squeeze | Player Core / GM Core | Skill actions not in the rules contract |
| Grow, Learn Name | Treasure Vault (Remastered) / Secrets of Magic | Not in the rules contract; Learn Name is a legacy source |
| Hexploration activities | Not checked | Out of scope for v1 |

## Not implemented (either system)

| Area | Status |
|---|---|
| Identify Alchemy, Decipher Writing outcomes | Track only |
| Detect Magic, Follow the Expert, Hustle, Repeat a Spell, Sustain an Effect | Track only |
| Feats listed above as "not implemented" | GM decision in the preview |
| Restoring initiative after an encounter | Not wired (restore by hand) |
| Proficiency Without Level | Not supported |
| SF2e activities other than Earn Income | Track only |

## Conflicts and adjudication

Where the module's rule reading differs from the system's code, the module follows the rule and
records why: materials and Craft losses rounded up (the system rounds down), Learn a Spell rank 10
DC 41 (the system computes 39), level-based DCs out of range throw (the system returns 14). Any
feat or variant the module does not implement is shown to the GM as a decision.
