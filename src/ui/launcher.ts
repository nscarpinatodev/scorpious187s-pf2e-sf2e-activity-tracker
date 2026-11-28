import { localize } from "../adapters/foundry.ts";
import { MODULE_ID } from "../constants.ts";
import { DomainError } from "../domain/types.ts";

/** The command the launch macro runs. Uses only the module's public API. */
export const LAUNCH_MACRO_COMMAND = `game.modules.get("${MODULE_ID}")?.api?.open();`;

/**
 * Adds a button to the Token scene controls.
 *
 * Verified against Foundry 14.371: the `getSceneControlButtons` hook receives a record of controls
 * keyed by name (client/hooks.mjs, applications/ui/scene-controls.mjs); the token control's name is
 * "tokens" (canvas/layers/tokens.mjs); a tool with `button: true` resolves on click via `onChange`.
 */
export function registerSceneControl(open: () => void): void {
  Hooks.on("getSceneControlButtons", (controls: Record<string, FoundrySceneControl | undefined>) => {
    const tokens = controls.tokens;
    if (!tokens?.tools) return;
    tokens.tools[MODULE_ID] = {
      name: MODULE_ID,
      title: "PF2EAM.Launcher.title",
      icon: "fa-solid fa-person-hiking",
      order: Object.keys(tokens.tools).length,
      button: true,
      visible: true,
      onChange: () => open(),
    };
  });
}

/**
 * Creates a script macro that opens the manager. Creating script macros requires the
 * MACRO_SCRIPT permission (common/documents/macro.mjs); the server enforces it.
 */
export async function createLaunchMacro(): Promise<void> {
  if (!game.user.can("MACRO_SCRIPT")) throw new DomainError("not-permitted", "You cannot create script macros.");
  const created = await getDocumentClass("Macro").create({
    name: localize("PF2EAM.Macro.name"),
    type: "script",
    command: LAUNCH_MACRO_COMMAND,
  });
  if (!created) throw new DomainError("generic", "The macro was not created.");
}
