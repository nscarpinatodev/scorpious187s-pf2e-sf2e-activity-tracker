import { MODULE_ID } from "../constants.ts";
import { localize } from "./foundry.ts";

/**
 * Downtime events (PF2e GM Core and Starfinder GM Core, "Events": about one event per character per
 * week or month of downtime, chosen to suit them). The GM keeps the events in an ordinary Foundry
 * roll table; the module draws from it as the days pass and whispers the result to the GMs, who
 * decide what it means and what to tell the player.
 *
 * Verified against Foundry 14.371 (resources/app/client/documents/roll-table.mjs and
 * table-result.mjs):
 *  - `RollTable#draw({displayChat: false})` rolls the table's formula, marks the results drawn when
 *    the table draws without replacement, and resolves to `{roll, results}` without posting.
 *  - `TableResult#getHTML()` renders a result (its name, document link and enriched description)
 *    with Foundry's own template.
 * The card is a core ChatMessage whispered to the GMs only.
 */

type TableResultLike = { getHTML(): Promise<string> };
type RollTableLike = { documentName?: string; name: string; draw(options: { displayChat: boolean }): Promise<{ roll?: { total?: number }; results: TableResultLike[] }> };
type ChatMessageClass = { create(data: Record<string, unknown>): Promise<unknown> };

/** World roll tables the GM can choose from, by name. */
export function listRollTables(): { uuid: string; name: string }[] {
  const tables = (game as unknown as { tables?: { contents?: { uuid: string; name: string }[] } }).tables?.contents ?? [];
  return tables.map((t) => ({ uuid: t.uuid, name: t.name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Draws one downtime event for a character from the GM's table and whispers it to the GMs. */
export async function drawDowntimeEvent(actorUuid: string, tableUuid: string, label: string): Promise<boolean> {
  if (!game.user.isGM) return false;
  const table = (await fromUuid(tableUuid)) as RollTableLike | null;
  if (!table || table.documentName !== "RollTable") return false;
  const actor = fromUuidSync(actorUuid, { strict: false }) as { name?: string } | null;
  const { roll, results } = await table.draw({ displayChat: false });
  if (results.length === 0) return false;
  const details = await Promise.all(results.map((r) => r.getHTML()));
  const esc = (value: string) => foundry.utils.escapeHTML(value);
  const title = localize("PF2EAM.Events.cardTitle", { name: actor?.name ?? "?" });
  const sub = [label, typeof roll?.total === "number" ? localize("PF2EAM.Events.rolled", { total: roll.total, table: table.name }) : table.name].filter(Boolean).join(" · ");
  const ChatMessage = getDocumentClass("ChatMessage") as unknown as ChatMessageClass;
  const gms = (game.users.filter(() => true) as unknown as { id: string; isGM: boolean }[]).filter((u) => u.isGM).map((u) => u.id);
  await ChatMessage.create({
    flavor: `<h4 class="action"><strong>${esc(title)}</strong></h4><p class="pf2eam-hint">${esc(sub)}</p>`,
    // Foundry's own rendering of the GM's table result: GM-authored content, enriched by core.
    content: `<div class="${MODULE_ID} pf2eam-result-card pf2eam-event-card">${details.join("")}<p class="pf2eam-hint">${esc(localize("PF2EAM.Events.gmOnly"))}</p></div>`,
    whisper: gms,
    flags: { [MODULE_ID]: { downtimeEvent: { actorUuid, tableUuid } } },
  });
  return true;
}
