/**
 * The full editor's way in and out: what it opens with, and waiting for the card a saved revision brings.
 *
 *   openDraftEditor(cardId)            // the editor, on the card's own words
 *   const view = await whenCardOpen(chat, id)
 *
 * The route carries only the card's id: the words are read from the card.
 */
import { router } from "expo-router";

import type { ApprovalView, ChatStore } from "@/core/chat/store";

/** Opens the full editor on the email of approval card `cardId`. */
export function openDraftEditor(cardId: string): void {
  router.push({ pathname: "/email-draft", params: { card: cardId } });
}

/** The new card, once the chat reads it open: a revision's answer comes a moment before the card does. Undefined if it doesn't come. */
export function whenCardOpen(chat: ChatStore, cardId: string, ms = 6000): Promise<ApprovalView | undefined> {
  const find = () => chat.getSnapshot().approvals.find((view) => view.cardId === cardId && view.words !== undefined && view.reading !== undefined);
  return new Promise((resolve) => {
    const found = find();
    if (found !== undefined) return resolve(found);
    const stop = chat.subscribe(() => {
      const view = find();
      if (view === undefined) return;
      clearTimeout(timer);
      stop();
      resolve(view);
    });
    const timer = setTimeout(() => {
      stop();
      resolve(undefined);
    }, ms);
  });
}
