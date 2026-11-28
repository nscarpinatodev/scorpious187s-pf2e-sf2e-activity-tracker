import { localize, logError } from "../../adapters/foundry.ts";
import { MODULE_ID } from "../../constants.ts";

/**
 * Optional convenience: a header button on the system's party sheet that opens the manager on
 * that party. The standalone manager never depends on this.
 *
 * Verified integration point. In PF2e 8.7.2 the party sheet (`PartySheetPF2e`,
 * src/module/actor/party/sheet.ts) is an ApplicationV1 `ActorSheet`. Foundry 14.371 fires
 * `get<ClassName>HeaderButtons` for every class in an ApplicationV1's inheritance chain up to its
 * `baseApplication` (client/appv1/api/application-v1.mjs), which for actor sheets is "ActorSheet".
 * Listening on `getActorSheetHeaderButtons` therefore does not depend on the system's own class
 * names. Nothing is patched or wrapped.
 *
 * Risk: ApplicationV1 is deprecated in Foundry. If the system moves the party sheet to
 * ApplicationV2 this hook simply stops firing and the button disappears; nothing breaks.
 */
export function registerPartySheetButton(open: (rosterKey: string) => void): void {
  Hooks.on("getActorSheetHeaderButtons", (sheet: { actor?: FoundryActor } | null, buttons: FoundryV1HeaderButton[]) => {
    try {
      const actor = sheet?.actor;
      if (!actor || actor.type !== "party" || !Array.isArray(buttons)) return;
      buttons.unshift({
        label: localize("PF2EAM.Launcher.partyButton"),
        class: `${MODULE_ID}-open`,
        icon: "fa-solid fa-person-hiking",
        onclick: () => open(actor.uuid),
      });
    } catch (error) {
      // An integration failure must never break the system's sheet.
      logError("Could not add the party sheet button.", error);
    }
  });
}
