/**
 * Opens a card where it stands in the main chat: from the to-do or the reminder made from it (client protocol, rule 1173). The card's id waits here, in memory, until
 * the chat has it: an older one is read first, then the chat scrolls to the row it stands by and marks the card (features/chat/open-message-host.ts).
 */
import { router } from "expo-router";
import { create } from "zustand";
import { type AppFront, alertTapped } from "@/core/device/peers-release";
import { liveChat } from "@/features/chat/live-chat";
import { useSideChats } from "@/features/sidechats/store";
import type { CardPlaces } from "./request-places";

/** The name a card is marked and brought into view under. */
export const markOf = (id: string): string => `request:${id}`;

export const useRequestGoal = create<{ readonly id: string | undefined }>(() => ({ id: undefined }));

/** The main chat on screen, whatever chat was. A card stands in no other. */
export function showMainChat(): void {
  const { current, open } = useSideChats.getState();
  if (current !== null) open(null);
}

/** A tap on a notification: one about another person allows one release of the `peers` secret (people spec, rule 67) and shows the main chat, where its card stands. */
export function peopleTapped(kind: string | undefined, answerPeers: () => void, front?: AppFront): void {
  alertTapped(kind, answerPeers, front);
  if (kind === "people") {
    // its card stands by the newest messages: an older stretch that is loaded gives way to them
    liveChat()?.chat.closeHistoryWindow();
    showMainChat();
  }
}

export function openRequest(id: string): void {
  liveChat()?.chat.closeHistoryWindow();
  showMainChat();
  useRequestGoal.setState({ id });
  router.navigate("/chat");
}

/** The row a card stands by. */
export function rowOf(places: CardPlaces, id: string): string | undefined {
  for (const each of [places.below, places.above]) {
    for (const [row, ids] of each) {
      if (ids.includes(id)) return row;
    }
  }
  return undefined;
}
