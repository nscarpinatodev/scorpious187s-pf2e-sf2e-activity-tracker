# PF2e Remaster rules implementation contract

This is an implementation checklist, not a replacement for the rules. Confirm each detail against the current Remaster Player Core, GM Core, relevant supplements/errata and the exact PF2e compendium/source. Rules references to consult: https://2e.aonprd.com/ (select Remaster), https://app.demiplane.com/nexus/pathfinder2e/rule/activities-rm, https://github.com/foundryvtt/pf2e . Do not silently substitute pre-Remaster rules or Pathfinder Society exceptions for normal campaign rules. Record provenance in `docs/RULES-TRACEABILITY.md`. Use system-provided tables/helpers if verified; otherwise maintain a tested, sourced, versioned data table. Never extrapolate missing rows.

## Shared check and eligibility rules

Use the actor's native statistic, actual proficiency, roll options, traits, applicable feats, modifiers, fortune/misfortune and target context. Prefer the native degree of success; otherwise a pure calculator must implement DC±10 thresholds, natural 20/1 one-degree shift (clamped), and verified degree adjustments in their correct ordering. Do not silently ignore a rule element. DC sources: fixed, level-based, simple proficiency DC, target statistic, item/spell rank, or GM-provided. Show default rationale and allow GM adjustment. A missing target or unknown DC blocks automatic resolution. Treat secret checks according to system roll visibility; never expose DC, die, total, degree, or revealing side effects without adjudication. Check eligibility at start and again before resolution; rules that lock inputs at start must preserve the relevant snapshot. Unsupported variants are clearly labeled and manual.

## Exploration — continuous or trigger-driven

| Activity | Contract |
|---|---|
| Avoid Notice | Track travel speed restriction; at encounter handoff use native Stealth initiative and detection workflow when supported. Detection uses applicable observer Perception DCs and circumstances; never use one blanket pass/fail, reveal hidden actors or infer cover automatically. |
| Scout | Track scouting intention; +1 circumstance initiative benefit for applicable party members at encounter start under ordinary RAW; check feats and existing native application; do not double stack. |
| Defend | Track shield-raised intention, speed restriction, valid equipped shield and applicable encounter-start benefit. Use native effect if verified, with correct expiration. |
| Search | Track travel activity; secret Perception checks only when GM identifies relevant search opportunities; use target DC and detection rules. Do not roll against every token or grant automatic revelation. |
| Detect Magic | Track repeated casting and speed limitations; GM determines relevant magic, spell rank and blocked detection. No blanket identification or discovery. |
| Investigate | Track relevant Recall Knowledge opportunities, secret where applicable, GM selects subject, skill and DC. |
| Repeat a Spell | Select actual spell, validate casting/repetition restrictions and duration; track fatigue/restrictions where applicable. Do not spend slots or repeatedly cast without verified rules and explicit policy. |
| Follow the Expert | Select consenting qualified leader and skill/activity; native proficiency/bonus handling and travel restrictions must be verified. Support relevant feats only when audited. |
| Hustle / Cover Tracks / Sense Direction / Track | Track speed, duration limits, terrain, relevant check/DC and periodicity per actual rule; do not invent automatic travel distances or checks without GM context. |
| Other system activities | Discover relevant action records and traits, provide track-only or assisted roll if verified; classification must be reviewed, not inferred from trait alone. |

Ordinarily one substantive exploration activity at a time; allow exceptions only from verified rules/feats or explicit GM override. Continuous travel intents can be suspended for a stationary timed task. Native exploration state must be reconciled, not duplicated. Some skills are exploration actions but not repeatable timer tasks. Encounter handoff must be explicit and avoid double application with system or third-party automation.

## Exploration — timed tasks

### Treat Wounds (first automated vertical slice)
- Baseline: 10 minutes, trained Medicine, appropriate healer's toolkit and eligible injured living target (self allowed); target immunity is ordinarily one hour measured from treatment start, overlapping treatment time, including failed attempts. Verify exception feats and nonliving/alternate skill cases before enabling.
- Baseline tier choices DC 15/20/30/40 with trained/expert/master/legendary minimum respectively; bonus healing 0/10/30/50. GM adjustments do not automatically alter chosen healing tier.
- Critical success 4d8 + tier bonus; success 2d8 + tier bonus; failure no healing; critical failure 1d8 damage. Success/critical success remove wounded as permitted by native rules. Verify native healing/damage and condition behavior; do not override dying rules or apply duplicates. Successful treatment may continue for a total of one hour to double the healing under RAW; do not reroll or simply double elapsed-time progress. Verify when healing applies and interruption behavior; if uncertain, use GM review.
- Support Continual Recovery (verify cooldown duration), Ward Medic (verify target cap by proficiency, roll/result distribution and independent immunity), Risky Surgery, Assurance, Natural Medicine and other variants only after specific rule and native interaction tests. Flag relevant unimplemented feats. Do not treat all Medicine actions as identical. Keep target-wide cooldown rules separate from actor-specific activities like Battle Medicine.

### Refocus
- Typically 10 minutes, no check, requires focus pool and valid method. Restore one Focus Point up to maximum under ordinary Remaster rules; allow repeated blocks where eligible. Verify class-specific feats and caps. No legacy once-per-spend restriction imposed by default. Do not restore spell slots or all resources.

### Repair
- Typically 10 minutes, appropriate repair toolkit, suitable damaged item and Crafting check with GM/item-based DC. Verify proficiency-dependent HP amounts, crit failure damage with applicable Hardness, destroyed/broken behavior, and Quick Repair feat times. Cap HP to max; do not create replacement for destroyed item. If item has no supported HP data, manual only.

### Identify Magic / Identify Alchemy / Decipher Writing
- Track actual item/effect/text, appropriate skill and duration; prerequisites and DC from source and GM. Respect secret checks and any lockout on retries. False information on critical failure remains a GM narrative decision. Never auto-identify on failure or expose hidden item names to player. Use native identification mutation only with GM review and verified rule.

### Learn a Spell / other skill activities
- Verify source-specific time, spell rank, tradition, eligibility, costs, degrees and retry restrictions. Do not assume fixed ten minutes or generic downtime day. Use manual approval for spell insertion/choice and verify the correct spellcasting entry. For feats with different durations, model a verified policy rather than a universal timer.

## Downtime — project and daily work

### Earn Income
- Select trained skill (including specific Lore) and GM-approved task level, available task duration and DC. Do not equate actor level to task level. Use native income calculator/table where available and verified; otherwise exact Remaster table in integer copper.
- Roll at the beginning of the job using actual skill and degree. Persist job outcome and daily rate for subsequent days; do not reroll each day unless a new job or legitimate GM-directed change. Critical success uses the next task-level income row, success uses current row and proficiency, failure uses failure rate, critical failure no income and possible narrative consequences. Handle top-of-table boundaries and unsupported levels explicitly. Pay only for approved actual workdays. If task ends or circumstances change, request a new roll only when appropriate. Separate earning accrual from applying coins to prevent double credit.

### Craft (Remaster standard, not legacy four-day or optional variant)
- Select real compendium/world item by UUID, quantity/batch, available tools/workshop, required feats, item level/rarity/access, crafting proficiency and formula possession. Validate item-specific prerequisites, special consumables, magic/alchemical crafting and level thresholds against current rules; don't assume formula is universally mandatory. Track GM approval of access and uncommon/rare recipes.
- Verify Remaster setup duration (ordinary two days, shortened to one with a formula where applicable), eligible consumable/ammunition batch sizes, starting material contribution (normally at least half price), relevant price per unit vs per batch, and task/DC derivation. Reserve or record material costs explicitly; do not deduct the same materials again on completion. Handle currency/material inventory policy and distinguish materials committed from future payment. No negative balance.
- On setup completion, roll once. On success or crit success, offer immediate completion by paying remaining cost or additional work to reduce remainder; daily reduction from verified income table using correct level/proficiency and degree (do not confuse item level with crafter level). Apply only actual extra days, cap at remaining cost, and preserve check result. Verify critical failure material loss (typically 10% of raw materials), failure recovery and interruption/cancellation rules. No free item creation; no batch duplication. Never treat additional work as repeated Craft checks by default. Require GM approval before item creation and final payment; recover partial failures without duplicating item or coins.
- Model project checkpoints: prerequisites → materials → setup → check → additional work/pay balance → delivery → completed/canceled. Expose exact calculation breakdown and rule citation. Support formula-less crafting and formula discounts on time as separate tested scenarios. Complex alternate crafting systems and unverified specialty feats are out of scope, labeled manual.

### Subsist
- Survival or Society with appropriate environment and GM DC, valid proficiency requirements if any, success/failure consequences, support others only as allowed, track daily subsistence. Verify alternate exploration timing, penalties and feat variants. Do not automatically impose fatigue/starvation or remove resources without validated circumstances and GM approval.

### Retrain
- Track choice and type, prerequisites, time (often a week for skill/feat; other features differ), teacher/cost if applicable and GM permission. Usually no roll. Completion provides a review checklist; do not automatically delete feats, reset class features, or invalidate dependent choices. Native character changes are manual in v1.

### Treat Disease / Long-Term Rest / Create Forgery
- Treat Disease: eligible patient, appropriate tools, actual disease DC, timing (typically 8 hours), next-save effect and duration; avoid changing affliction stage without verified rule. Long-Term Rest: actual qualifying full day/night, correct HP recovery and conditions; native rest helper if applicable, no accidental reset of unrelated resources. Create Forgery: Society, appropriate DC/secret mechanics, document and later inspection; GM handles discovery/narrative.

### Research and custom projects
- Research subsystem or Victory Points-style project is scenario-defined, not a universal downtime action. GM chooses thresholds, skills, task availability, points and setbacks. Custom definitions support explicit costs, time and per-degree results, and must be marked custom/house-rule. Never auto-award beyond completion threshold or silently interpret campaign notes as RAW.
