/**
 * What the chat's screen asks of the cards: where they stand among its rows, whether one waits under the last, and the way to one another screen asked for. The
 * screen is drawn again only as a card comes, goes or moves to another row; what changes on a card draws that card alone (./RowRequests.tsx).
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useStore } from "zustand";
import { knownRowSize } from "@/features/chat/held-rows";
import { useOpenMessage } from "@/features/chat/open-message-store";
import { currentUrlTab } from "@/nav/url-tab";
import { NO_DECK, type RequestDeck, waitsForYou } from "./request-deck";
import { markOf, rowOf, useRequestGoal } from "./request-open";
import { type CardPlaces, cardPlaces, holdsCard, NO_PLACES, type PlaceRow, steadyPlaces } from "./request-places";

/** The places among `rows`: none outside the main chat (`on`), and the same object while every card stands where it stood. */
export function useCardPlaces(deck: RequestDeck | undefined, rows: readonly PlaceRow[], { on, windowed }: { on: boolean; windowed: boolean }): CardPlaces {
  const order = useStore(deck?.state ?? NO_DECK, (s) => s.order);
  const held = useRef(NO_PLACES);
  const places = useMemo(() => (on ? cardPlaces(order, rows, windowed) : NO_PLACES), [order, rows, on, windowed]);
  held.current = steadyPlaces(held.current, places);
  return held.current;
}

/** The ids of every card held, oldest first, for a main chat with no message to stand beside. */
export function useCardIds(deck: RequestDeck | undefined): readonly string[] {
  const order = useStore(deck?.state ?? NO_DECK, (s) => s.order);
  return useMemo(() => order.map((card) => card.id), [order]);
}

/** The chat's hint of its rows' heights, but for a row that holds a card. With no card it is the chat's own, untouched. */
export function useKnownSize(places: CardPlaces): typeof knownRowSize {
  const known = useCallback<typeof knownRowSize>((row, index) => (holdsCard(places, row.id) ? undefined : knownRowSize(row, index)), [places]);
  return places.above.size + places.below.size === 0 ? knownRowSize : known;
}

/** Under the last row: how many cards, and whether one of them waits for the person. */
export function useCardsAtEnd(
  deck: RequestDeck | undefined,
  places: CardPlaces,
  last: string | undefined,
): { readonly count: number; readonly waits: boolean } {
  const ids = last === undefined ? undefined : places.below.get(last);
  const waits = useStore(deck?.state ?? NO_DECK, (s) => ids?.some((id) => waitsForYou(s.cards.get(id), Date.now())) === true);
  return { count: ids?.length ?? 0, waits };
}

/** Reads older cards as older messages are read, so a card stands by its own message and not over the oldest one loaded. */
export function useOlderCards(deck: RequestDeck | undefined, rows: readonly PlaceRow[], on: boolean): void {
  const oldest = on ? rows.find((row) => row.seq !== undefined)?.seq : undefined;
  const any = useStore(deck?.state ?? NO_DECK, (s) => s.order.length > 0);
  useEffect(() => {
    if (deck !== undefined && any && oldest !== undefined) void deck.backTo(oldest);
  }, [deck, any, oldest]);
}

/** Tells the cards that the person left the main chat, for another chat or another tab. A sheet or a page over the chat is no leaving. */
export function useLeavesCards(deck: RequestDeck | undefined, { on, focused }: { on: boolean; focused: boolean }): void {
  useEffect(() => {
    const tab = focused ? "chat" : currentUrlTab();
    if (deck !== undefined && (!on || (tab !== null && tab !== "chat"))) deck.leave();
  }, [deck, on, focused]);
}

/** Takes the chat to the card another screen asked for, once this is the main chat in front. A card that isn't kept any more leaves the chat as it is. */
export function useRequestedCard(deck: RequestDeck | undefined, places: CardPlaces, { ready, rows }: { ready: boolean; rows: number }): void {
  const id = useRequestGoal((s) => s.id);
  useEffect(() => {
    if (id === undefined || !ready) return;
    const done = () => useRequestGoal.setState({ id: undefined });
    if (deck === undefined || rows === 0) return done();
    const row = rowOf(places, id);
    if (row !== undefined) {
      done();
      useOpenMessage.getState().open({ seq: 0, row, mark: markOf(id) });
      return;
    }
    let live = true;
    void deck.find(id).then((found) => {
      if (live && !found) done();
    });
    return () => {
      live = false;
    };
  }, [id, ready, deck, places, rows]);
}
