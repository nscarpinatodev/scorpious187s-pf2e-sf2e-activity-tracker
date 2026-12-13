import type { ResultCard } from "../app/controller.ts";
import { MODULE_ID } from "../constants.ts";

/**
 * Result cards: a short chat message with what a downtime activity or calendar run did, whispered
 * to the character's owners and the GMs. Core ChatMessage only. Everything is escaped; the card
 * carries only public text (secret outcomes are already reduced to "Resolved by the GM").
 */

type UserLike = { id: string; isGM: boolean };
type ActorLike = { name: string; testUserPermission(user: UserLike, level: string): boolean };
type ChatMessageClass = {
  create(data: Record<string, unknown>): Promise<unknown>;
  getSpeaker(options: { actor: unknown }): Record<string, unknown>;
};

/**
 * A short notice in chat for the GMs only: a player's request is waiting. Chat keeps it where a
 * notification would be gone in a few seconds. Text only; everything is escaped.
 */
export async function postGmNotice(title: string, line: string): Promise<void> {
  const gms = (game.users.filter(() => true) as unknown as UserLike[]).filter((u) => u.isGM).map((u) => u.id);
  const esc = (value: string) => foundry.utils.escapeHTML(value);
  const ChatMessage = getDocumentClass("ChatMessage") as unknown as ChatMessageClass;
  await ChatMessage.create({
    flavor: `<h4 class="action"><strong>${esc(title)}</strong></h4>`,
    content: `<div class="${MODULE_ID} pf2eam-result-card"><p>${esc(line)}</p></div>`,
    whisper: gms,
    flags: { [MODULE_ID]: { gmNotice: true } },
  });
}

export async function postResultCard(card: ResultCard): Promise<void> {
  let actor: ActorLike | null;
  try {
    actor = (fromUuidSync(card.actorUuid, { strict: false }) as ActorLike | null) ?? null;
  } catch {
    actor = null;
  }
  if (!actor) return;
  const owner = actor;
  const recipients = (game.users.filter(() => true) as unknown as UserLike[]).filter((u) => u.isGM || owner.testUserPermission(u, "OWNER")).map((u) => u.id);
  const esc = (value: string) => foundry.utils.escapeHTML(value);
  const items = card.lines.map((line) => `<li>${esc(line)}</li>`).join("");
  const ChatMessage = getDocumentClass("ChatMessage") as unknown as ChatMessageClass;
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }),
    flavor: `<h4 class="action"><strong>${esc(card.title)}</strong></h4>`,
    content: `<div class="${MODULE_ID} pf2eam-result-card"><ul>${items}</ul></div>`,
    whisper: recipients,
    flags: { [MODULE_ID]: { resultCard: { activityId: card.activityId } } },
  });
}
