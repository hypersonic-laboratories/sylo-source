/**
 * Showing the card of a request that waits: Tasks' Routines lists it, and a press brings Chat forward with the dock scrolled to that card
 * (./RoutineDock.tsx), where it is signed or declined. Nothing here signs or declines anything.
 *
 *   showCard(cardId);                       // from the list's row
 *   const wanted = useWantedCard();         // in the dock: the card to bring into view, until `shown` is said
 */
import { router } from "expo-router";
import { create } from "zustand";

import { asksOf } from "@/core/chat/asks-by-chat";
import { useSideChats } from "@/features/sidechats/store";
import { useSession } from "@/session/session";

type Wanted = {
  /** The card a press asked to see, until the dock has brought it into view. */
  readonly cardId: string | null;
  want(cardId: string): void;
  shown(cardId: string): void;
};

export const useWantedCard = create<Wanted>()((set) => ({
  cardId: null,
  want: (cardId) => set({ cardId }),
  shown: (cardId) => set((now) => (now.cardId === cardId ? { cardId: null } : now)),
}));

/** The chat the card belongs to comes forward (its dock is above that chat's composer), and the dock brings `cardId` into view. */
export function showCard(cardId: string): void {
  useWantedCard.getState().want(cardId);
  // the chat the card was asked in, never whichever chat was open last (core/chat/asks-by-chat.ts); the main chat when this device holds no such card
  const snapshot = useSession.getState().chat?.getSnapshot();
  const home = snapshot === undefined ? undefined : asksOf(snapshot, useSideChats.getState().current).find((ask) => ask.id === cardId)?.thread;
  useSideChats.getState().open(home ?? null);
  router.navigate("/chat");
}
