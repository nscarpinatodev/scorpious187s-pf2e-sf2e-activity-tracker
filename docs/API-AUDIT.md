# API audit

Audit dates: 2026-11-28 (Phase 1, then Phases 2–6). Last updated: 2026-11-28 (Phase 7).

Every Foundry and PF2e API the module uses was checked against source code, not memory or
third-party typings. "Source-verified" means the code was read at the stated version. "Runtime"
means it was seen behaving that way in a running world (`MANUAL-QA.md`, Run 1 or Run 2).
Anything else is source-verified only.

**Risk labels** used below:

- **Public:** documented or declared as an extension point by Foundry (JSDoc in `client/` or
  `common/`, `CONFIG` entries meant for packages).
- **System:** PF2e system code. The system publishes no stable API contract, so any of it can change
  in a system update. Re-check on every PF2e upgrade.
- **Private:** minified server code in `dist/`, or an internal behaviour nobody promises. Highest
  risk; re-check on every Foundry update.

## Versions inspected

| Component | Version | Where it was read |
|---|---|---|
| Foundry VTT | 14.371 (generation 14, build 371, stable) | Local install: `resources/app/{client,common,dist}` |
| PF2e system (installed) | 8.7.2, Foundry minimum and verified 14.371 | Local install: `Data/systems/pf2e/system.json`, `pf2e.mjs` |
| PF2e system (source) | tag `pf2e-8.7.2`, commit `42040d8b7850e7a99389887e2e0d8ae166b08815` | github.com/foundryvtt/pf2e, at the commit SHA |
| SF2e system (installed) | 1.7.2 | Local install: `Data/systems/sf2e/system.json`, `sf2e.mjs`, `packs/` (copied, then read) |
| SF2e system (source) | tag `sf2e-1.7.2`, the same commit as `pf2e-8.7.2` | Same repository |

## Foundry VTT 14.371: foundation (Phase 1)

| API | Source | Finding | Used for | Risk |
|---|---|---|---|---|
| Module manifest schema | `common/packages/base-package.mjs`, `base-module.mjs` | `id`, `title`, `description`, `version` required; `compatibility`, `relationships.systems[]`, `styles`, `languages[]`, `socket` | `module.json`, validated with this schema by `npm run validate:manifest` | Public |
| `BasePackage.testAvailability` | `common/packages/base-package.mjs` | Without `compatibility.verified`, a package reports `UNKNOWN`, not an error | Why there is no `verified` yet | Public |
| `ApplicationV2`, `HandlebarsApplicationMixin` | `client/applications/api/` | `DEFAULT_OPTIONS`, `PARTS`, `TABS`, `_prepareContext`, `_preparePartContext`, `_onRender`, `changeTab` | Manager window | Public |
| Tab navigation template | `templates/generic/tab-navigation.hbs` | Renders links with no `href`: not keyboard reachable (runtime) | The module ships its own tab template | Public |
| `DialogV2.confirm` / `prompt` | `client/applications/api/dialog.mjs` | `prompt` resolves to the ok callback's value | Dialogs | Public |
| `game.settings.register/get/set` | `client/helpers/client-settings.mjs` | Scopes `world`, `client`, `user`. `onChange` runs on every client that receives the change | State, backups, options, private notes, secret records | Public |
| Setting write permission | `common/documents/setting.mjs` `#canModify` | A world setting needs `SETTINGS_MODIFY` (default Assistant GM), enforced on the server | The module's write boundary (`game.user.can("SETTINGS_MODIFY")`) | Public |
| Document flags | `common/abstract/document.mjs` | `getFlag`, `setFlag`, `unsetFlag`; scope must be an active package ID | Proposals on actors | Public |
| `updateActor`, `createActor`, `deleteActor` hooks | `client/hooks.mjs` | `(document, changed, options, userId)` | Refresh, proposal attribution | Public |
| `getSceneControlButtons` hook | `client/hooks.mjs` | Token control is `tokens` | Launcher | Public |
| ApplicationV1 header buttons | `client/appv1/api/application-v1.mjs` | `get<ClassName>HeaderButtons` | Party sheet button | Public, **deprecated** |
| `game.users.activeGM`, `user.isActiveGM` | `client/documents/user.mjs` | One designated active GM | Only that GM runs background work | Public |
| `foundry.utils.randomID`, `debounce`, `escapeHTML`, `saveDataToFile` | `common/utils/helpers.mjs`, `client/utils/helpers.mjs` | As expected | IDs, refresh, dialogs, export | Public |
| `fromUuidSync(uuid, {strict})`, `fromUuid(uuid)` | `client/utils/helpers.mjs` | Sync returns world documents; async also resolves compendium documents | Rosters, readings, item sources | Public |
| CSS custom properties | `public/css/foundry2.css` | `--color-border` is defined only inside `.application` | Stylesheet | Public |

### Security-relevant findings (private server code, `dist/`)

Read from minified server code. Re-check on every Foundry update.

1. **Document writes are permission-checked on the server** (`canUserModify`) before any operation.
2. **The user ID attached to a document operation comes from the session**, not the client. The
   `userId` of `updateActor` and similar hooks is therefore attested by the server.
3. **Nothing is hidden from clients.** On world load every user receives all users, actors, items,
   journal entries, chat messages and settings; document changes are broadcast to the whole world.
   Ownership levels and whispers control what the interface shows, not what a browser receives.
4. **Module sockets relay the sender's user ID.** Noted for completeness. The module uses no socket.
5. **User queries are delivered to the recipient only** (`dist/components/activity.mjs`), with the
   sender's session user ID. See `User#query` below.

## Foundry VTT 14.371: Phases 2–6

| API | Source | Finding | Used for | Risk |
|---|---|---|---|---|
| `User#query(name, data, {timeout})` | `client/documents/user.mjs` (line 289 in 14.371) | Refuses a name not registered in `CONFIG.queries`; needs the `QUERY_USER` permission (`common/constants.mjs`: default role **Player**, so players can send queries too) | Sharing secret records between GMs | Public |
| `CONFIG.queries` | `client/config.mjs` | A record of query handlers. Packages must prefix their names (`my-module.aQuery`) | Registers `pf2e-activity-manager.secretPull` and `.secretPush` at `init` | Public |
| Query delivery and sender identity | `client/documents/collections/users.mjs` `#handleUserQuery`; server `dist/components/activity.mjs` | The handler receives `(data, {timeout, user})`, where `user` is looked up from the user ID the server sends. The server emits the query only to the recipient's sockets and supplies the sender's session ID | The handlers trust `context.user.isGM` and nothing in `data` | Client side public; server side **private** |
| `game.time.advance(delta, options)` | `client/helpers/time.mjs` | Writes the `core.time` setting as `this.worldTime + delta`: a set computed on the client, not a server-side increment | Clock advance. The module refuses if the clock moved since the preview (`clock-moved`) | Public |
| `updateWorldTime` hook | `client/helpers/time.mjs` `onUpdateWorldTime` | Fires on every client for any change of world time, from any source | Active GM runs `syncClock`; all clients refresh | Public |
| `Document#update` with flag paths | `common/abstract/document.mjs` | One update carries the change and `flags.pf2e-activity-manager.receipts.<key>` together | Step receipts | Public |
| Atomicity of one update | Server database layer | The executors assume one document update is applied in full or not at all | Exactly-once receipts | **Private, undocumented.** The design depends on it; not tested by fault injection at runtime |
| `updateEmbeddedDocuments("Item", [...])` with several items | `common/abstract/document.mjs` | One operation; the receipt is written on the first item of the batch | Paying coins from several stacks | Public call; atomicity across several items is **private, undocumented** |
| `createEmbeddedDocuments` returning `[]` | `client/data/client-backend.mjs` `_createDocuments` | If `_preCreate` or a `preCreate<Type>` hook returns `false` for every document, nothing is sent and `[]` is returned | Created items and effects: an empty result is reported as `creation-blocked` | Public behaviour of the client backend |
| `game.items.fromCompendium(doc)` | `client/documents/abstract/world-collection.mjs` | Turns a compendium document into creatable source data | Coins, effects, crafted items | Public |
| `Roll#evaluate`, `Roll#toMessage` | Core dice | As documented | Dice not tied to healing or damage (Repair critical failure damage to an item) | Public |
| `CalendarData#timeToComponents`, `days`, `months`, `years.yearZero` | `client/data/calendar.mjs` | Components (year without `yearZero`, month and weekday indexes) for a world time; weekday and month names | Real dates on the downtime calendar when Calendaria is active or the system has no clock | Public |
| `AudioHelper#play(src, {context, volume, fade})`, `Sound#stop({fade})`, `game.audio.environment` | `client/audio/helper.mjs`, `client/audio/sound.mjs` | `fade` ramps from 0 to the volume (`#queuePlay`); stop fades out | Work sounds, played on each client at its own volume | Public |
| `FilePicker.implementation.browse("data", folder)` | `client/applications/apps/file-picker.mjs` | Lists a folder's files | A GM's own sound folders | Public |
| Setting `range` and `filePicker: "folder"` | `client/applications/settings/config.mjs` | A slider for a Number setting; a folder picker for a String setting | Volume and sound folder settings | Public |
| Calendaria 1.4.11 `CALENDARIA.api.advanceTime(seconds, {cinematic})`, `getSunrise()`, `getActiveCalendar().days` | `modules/calendaria/calendaria.mjs` | Advances `game.time`, then plays the cinematic and resolves when it ends; sunrise in calendar hours; `calendaria.cinematicStart`/`cinematicEnd` hooks fire. Calendaria replaces `CONFIG.time.worldCalendarClass` | Clock moves and dawn-to-dawn days. Runtime: 7 days ran as 7 skips of about 86,430 s each | Public API of an optional module |

## PF2e 8.7.2: foundation (Phase 1)

| API | Source (tag `pf2e-8.7.2`) | Finding | Used for | Risk |
|---|---|---|---|---|
| Party actor | `src/module/actor/party/` | `type === "party"`, `members`, `system.details.members` (`{uuid}[]`) | Rosters | System |
| Party write permission | `party/document.ts` `canUserModify` | The client-side check says a member's owner may update the party; **runtime:** the server refused a player's flag write | Nothing stored on party actors | System |
| Active party | `src/module/collection/actors.ts` | `game.actors.party` | Roster order | System |
| World clock | `src/module/apps/world-clock/app.ts` | `worldCreatedOn.plus({seconds: worldTime})`; `playersCanView`, `timeConvention` (runtime-confirmed) | Time of day; hiding it from players | System |
| Exploration activities | `actor/character/data.ts` | `system.exploration: string[]` of embedded item IDs | Read-only comparison; never written | System |
| Item source | `_stats.compendiumSource` | The compendium UUID an item came from | Matching sheet activities; finding an existing effect | Public (core field) |
| Action compendium | `packs/pf2e/actions/**` | Pack `pf2e.actionspf2e`; `system.slug` is empty in source | Registry, by document ID | System |

## PF2e 8.7.2: Phases 2–6

All of these are **System** risk unless marked otherwise. Line numbers refer to the installed
8.7.2 `pf2e.mjs` bundle, read for this update; file paths refer to the tagged source.

| API | Source | Finding | Used for |
|---|---|---|---|
| `actor.skills[slug]`, `actor.perception` | Statistic objects | Each has `rank` and `label` | Readings: proficiency rank per skill |
| `Statistic#roll(params)` | Statistic check roll; bundle line ~19309 | Takes `dc`, `label`, `extraRollOptions`, `traits`, `skipDialog`, `createMessage` (defaults to `true`), `messageMode`. Returns a roll with `total`, `degreeOfSuccess` (0–3, after the system's own adjustments) and `naturalResult`, or `null` if cancelled. With the `secret` trait and no mode given, PF2e picks `gm` for a GM and `blind` otherwise (bundle line ~18271) | All checks. Secret checks: `createMessage: false`, or `messageMode: "blind"` when `secretChatCards` is on. Runtime: Treat Wounds, Earn Income, Identify Magic (no message created), project check |
| `DamageRoll` | `CONFIG.Dice.rolls`; bundle line ~1241 `class DamageRoll extends AbstractDamageRoll` | The module finds it by class name in `CONFIG.Dice.rolls` and wraps healing as `(formula)[healing]`. Its chat card carries the system's apply buttons | Healing and damage dice. Runtime: `2d8+10` rolled by the system. **Undocumented lookup by class name:** if the class is renamed or minified, the module falls back to core `Roll` and the card loses the system's buttons |
| `actor.update({"system.attributes.hp.value": n, ...})` | `system.attributes.hp.{value,max}` | Direct HP write, capped at max by the module | Treat Wounds and Long-Term Rest healing. Runtime: HP 5 → 13, receipt `{from: 5, to: 13}`. Refused for a dying or 0 HP patient (left to the system's tools) |
| `actor.getCondition(slug)`, `hasCondition(slug)` | Actor condition helpers | `getCondition("dying").value`, `getCondition("wounded").value` | Eligibility; dying check |
| `actor.decreaseCondition(slug, {forceRemove})` | Bundle line ~34185 | Removes the condition outright with `forceRemove: true` | Removing wounded. Runtime: wounded removed. Without these helpers the step fails as `unsupported` |
| Effect `_preCreate` overwrites `system.start` | Effect item document; bundle line ~51022 | For an owned effect, `_preCreate` sets `system.start = {value: game.time.worldTime, initiative}`, discarding any start in the source data | The module updates `system.start.value` after creation when the rule defines a different start. Runtime: Treat Wounds immunity start corrected to 624, the start of treatment |
| Existing effect with the same source | `_stats.compendiumSource` | An effect from the same compendium document already on the actor is refreshed (new receipt, new start), not duplicated | Treat Wounds immunity. Runtime: second immunity refreshed in place |
| `system.resources.focus.{value,max}` | Character data | Focus pool | Refocus (mock only) |
| Item `system.hp.{value,max}`, `system.hardness` | Physical item data | Item HP and Hardness | Repair (mock only) |
| `actor.inventory.findStackableItem(source)` | `ActorInventory`; bundle line ~33204 (`inventory.add` uses it to stack) | Returns the stack, outside containers, that `PhysicalItemPF2e#isStackableWith` matches (same type, name, identification and system data apart from quantity, carrying, container); prefers one not equipped | Items given by create-item stack the way the system's own inventory does. Runtime: 5 crafted torches went onto a stack of 8. Without the method the item is created on its own |
| `craftItem` (system crafting) | Bundle line ~21408 | Copies the item, sets `system.quantity`, sets `system.size` to `tiny` for a tiny crafter and `med` otherwise, then `actor.addToInventory` (stacks) | The module's Craft delivery does the same for size and stacking; it also marks the item identified and clears a copied item's container, carrying state and this module's flags |
| `item.isIdentified`, `item.setIdentificationStatus("identified")` | Physical item | Identification state | Identify Magic success (mock only) |
| `item.isWorn`, `item.isHeld`, `item.slug`, `item.level`, `item.rarity`, `system.price.{value,per}`, `system.traits.value` | Physical item | As named | Toolkits, shields, Craft price and traits |
| `actor.itemTypes.feat[].slug`, `actor.itemTypes.effect[]` | Actor | Feat slugs; effects with their compendium source | Feat notes; Scout effect already present |
| `system.abilities.con.mod`, `actor.level`, `actor.traits` | Actor | As named | Long-Term Rest; living-creature check |
| Treasure coin items | `item.type === "treasure"` and `system.category === "coin"` (bundle line ~52958); denomination = the one non-zero key of `system.price.value`; count = `system.quantity` | Coins from the equipment compendium (`COIN_SOURCES` in `src/adapters/executors.ts`) | Paying and charging. Runtime: payout added 6 cp; a 5 gp charge with no money failed as `insufficient-funds` and removed nothing; after adding 5 gp, Retry removed it |
| Coin stack at quantity 0 | Observed | PF2e keeps an emptied coin stack (quantity 0) rather than deleting it | The payment receipt stays on the emptied stack. **Runtime-observed, not a documented behaviour.** If PF2e ever deletes empty stacks, the receipt goes with it and the step could not prove it ran |
| `system.initiative.statistic` | Actor data; bundle line ~27262 | Initiative uses `system.initiative.statistic`, or Perception. PF2e does not change it from exploration activities | Avoid Notice handoff sets it to `stealth`, recording the old value in the receipt. Runtime: `perception → stealth` |
| Compendium effects | `Compendium.pf2e.feat-effects.Item.Lb4q2bBAgxamtix5` (Treat Wounds immunity), `other-effects.Item.EMqGwUi3VMhCjTlF` (Scouting), `feat-effects.Item.la8rWwUtReElgTS6` (Incredible Scout), `equipment-effects.Item.2YgXoHvJfrDHucMr` (Raise a Shield), `other-effects.Item.wHWWHkjDXmJl4Ia6` (Adverse Subsist Situation), `other-effects.Item.TGGdM7XnjQkkijK7` (Treat Disease) | UUIDs as written in the source code comments. Only the Treat Wounds immunity was applied at runtime | Steps of kind `apply-effect` |
| System action helpers | `game.pf2e.actions` | **Not used.** The Treat Wounds action only posts cards; the Earn Income dialog rolls but never pays; the Craft card gives the item at half price at once; the Create Forgery callback creates an item holding the DC and total on the player's actor; `restForTheNight` does far more than Long-Term Rest | Reasons recorded in `RULES-TRACEABILITY.md` |
| Rules tables | `src/module/dc.ts`, `src/scripts/macros/earn-income.ts` | Bundled internals, not on `game.pf2e` | Copied into `src/rules/tables.ts`, pinned to 8.7.2 |

## SF2e 1.7.2

Audited separately on 2026-11-28, at the track-only level. SF2e is built from the same repository
and, at these versions, the same commit as PF2e 8.7.2.

| Subject | Source | Finding | Used for |
|---|---|---|---|
| System identity | `systems/sf2e/system.json` | `id` `sf2e`, 1.7.2, Foundry 14.371 | Startup gate, manifest |
| Namespace | `sf2e.mjs` | Exposes `game.pf2e`; there is no `game.sf2e` | The adapter reads `game.pf2e` in both systems |
| Party, exploration, world clock | `sf2e.mjs`; shared source | Same shapes as PF2e | Rosters, sheet comparison, clock. Runtime (Run 11): the party listed, Scout on the sheet matched |
| Action compendium | `system.sf2e.json`; installed `packs/actions` | Pack `sf2e.actions`, 263 items | `Compendium.sf2e.actions.Item.<id>` |
| How the pack is assembled | `build/lib/compendium-pack.ts`, `build/duplicates.json` | SF2e's own files plus copied PF2e files with the same `_id` | Why IDs match across systems while text differs |
| Missing in SF2e | Installed pack | No Sustain an Effect, Identify Alchemy or Long-Term Rest | Not registered for SF2e |
| Item flags | `build/lib/compendium-pack.ts` | `flags.sf2e`, not `flags.pf2e` | Not read |
| Check chat message flags | Runtime, SF2e 1.7.2 (Run 11) | A roll's context is `flags.sf2e.context` (`type`, `options` with the request marker and `check:reroll:hero-points`, `dc.value`, `isReroll`); the roll is a `CheckRoll` with `degreeOfSuccess` | Player-rolled checks and rerolls, read by `checkContext` from `flags[game.system.id]`. Before 0.2.0 the module read only `flags.pf2e` and missed SF2e rolls |
| `game.pf2e.Check.rerollFromMessage`, `actor.getResource("hero-points")`, `game.pf2e.worldClock`, `CONFIG.PF2E.worldClock` | Runtime, SF2e 1.7.2 (Run 11) | Present as in PF2e; the Hero Point reroll spent the point and tagged the card | Rerolls, dates without Calendaria |

| Credits and UPBs | `sf2e.mjs`: `ActorInventory#addCurrency`, `#removeCurrency`, `TreasurePF2e#unit`, `#prepareBaseData`, `#_preUpdate`, the default credstick and UPB documents, the coin value table (`credits: 10, upb: 10`) | A credstick is treasure, category "credstick", quantity forced to 1, balance in `system.price.value.sp` (prepared to a coins object with `credits`). UPBs: slug "upb", quantity. No credstick in the equipment pack: the system builds one. Runtime (Run 12): balances read and written as described | `src/adapters/credits.ts`: payouts and charges with receipts |
| Earn Income | Installed `sf2e.actions` `QyzlsLrqM0EEwd7j` (copy read with classic-level); `EarnIncomeDialog.REWARDS_BY_LEVEL` in sf2e.mjs | The document's Table 4-2 is in credits and differs from PF2e's below task level 4; the dialog still carries PF2e's coin table | `SF2E_INCOME_BY_TASK_LEVEL`, from the document |
| DCs, skills | sf2e.mjs `dcByLevel`, DC adjustments, `CONFIG.PF2E.skills` | Same level-based DC table as PF2e; skills are PF2e's sixteen plus `computers`, `piloting` | Earn Income DCs, the template editor's skill list |

**Not audited for SF2e:** rolls beyond Earn Income's, HP and condition helpers, effects and their
UUIDs, initiative, Craft (UPB use, Tech and Magical Crafting), SF2e feats. None of it is used in an
SF2e world.

## Calendaria 1.4.11: cinematic timing

| Subject | Source | Finding | Used for |
|---|---|---|---|
| Cinematic length | `calendaria.mjs` `play` | `max(1000, keyframes × cinematicPanelDuration)` ms, then `cinematicEndHold`, then a fade and `Hooks.callAll("calendaria.cinematicEnd")`. Settings clamped to 1000–6000 and 0–5000 ms | How long work sounds last (`src/adapters/time-skip.ts`) |
| Hooks | `calendaria.mjs` hook names | `calendaria.cinematicStart` (payload with `keyframes`), `calendaria.cinematicEnd`, `calendaria.cinematicAbort`, fired on each client that plays it | Stopping work sounds with the cinematic |

## How this audit is enforced in code

- `src/types/foundry.d.ts` declares only audited members, by hand.
- Foundry and system globals are used only in `src/adapters/`, `src/ui/`, `src/settings.ts` and
  `src/main.ts`. `src/domain/` and `src/rules/` import none of them.
- `tests/fixtures/pf2e-8.7.2-actions.json` and `tests/fixtures/sf2e-1.7.2-actions.json` are
  extracted from source; `tests/unit/registry.test.ts` checks every built-in activity against them.
- Planners, the custom project activity and the encounter handoff are registered or shown only
  when `game.system.id === "pf2e"`.
- `tools/validate-manifest.mjs` loads Foundry's own `BaseModule` schema.
