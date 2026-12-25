/**
 * What each kind of row reads of the chat, in ONE subscription per row.
 *
 * Every change of the chat store (a streamed word included) asks the selectors of every row on screen, once per subscription, and a row draws
 * again when what it was handed is not shallow-equal to what it had. So a row reads its values through one `useShallow` object of primitives,
 * and the object holds nothing that changes with each word: an assistant row's place (`tail`, `isLast`) is here, its item is not (the row has it
 * from `useTurnRow`, ./use-turn-row, which holds still while a draw only wrote more of its words). The selectors are exported so that a test can
 * run the same ones against a store.
 *
 * A row's neighbours are the rows the screen draws (`listedItems`, ./list-items.ts), never the store's whole list: a row that is not drawn (the quick replies of an
 * earlier turn) must not decide where a run ends or what lies above a bubble.
 */
import { useShallow } from "zustand/react/shallow";

import { homeMark } from "./home-chat";
import { listedItems } from "./list-items";
import { isLive } from "./live-chat";
import { whoseAnswered } from "./replied";
import { whoseQuoteBefore } from "./reply";
import { rowFacts } from "./row-facts";
import type { ChatStore } from "./store";
import { useThread } from "./thread-scope";

type ChatState = ChatStore;

/**
 * The values of the chat a user's own row draws from. `waits`: the message is on its way, refused or in doubt, the only rows whose foot says anything of
 * the connection (./send-foot.ts); a sent one reads none of it, so a link that comes and goes does not draw every message of yours on screen again.
 */
export function userRowReads(s: ChatState, id: string, quote: string | null, waits = true) {
  return {
    tail: rowFacts(listedItems(s), id).tail,
    connecting: waits && s.reach === "connecting",
    signedOut: waits && s.signedOut,
    connected: waits && s.reach === "open",
    // whether the phone reaches its Sylo at all (core/chat/link-state.ts): a message waits for a connection, or is on its way
    link: waits ? s.link : undefined,
    // held at the relay for the person's computer, or refused there and kept here (./home-chat.ts); null in the cloud
    home: waits ? homeMark(s.home, id) : null,
    selecting: s.selecting === id,
    selectAt: s.selecting === id ? s.selectAt : null,
    // your Sylo's reaction to these words: live, the one it keeps; a chip the first sync brings is there as the row mounts, as yours are
    loading: !s.synced && isLive(),
    // whose words yours answers: your Sylo's, or one of your own (a reply by swipe or menu to your own message)
    whoseYours: quote ? whoseAnswered(quote, s.items, id) : null,
  };
}

/** The values of the chat a reply's bubble draws from (its place in the run is `turnPlaceReads`'). */
export function syloBubbleReads(s: ChatState, id: string, quote: string | null) {
  return {
    loading: !s.synced && isLive(),
    whose: quote ? whoseQuoteBefore(quote, s.items, id) : null,
    selecting: s.selecting === id,
    selectAt: s.selecting === id ? s.selectAt : null,
  };
}

/** Where a reply's row stands: whether it ends its speaker's run, and whether it is the last row of the chat. Not the row itself. */
export function turnPlaceReads(s: ChatState, id: string) {
  const facts = rowFacts(listedItems(s), id);
  return { tail: facts.tail, isLast: facts.isLast };
}

export function useUserRowReads(id: string, quote: string | null, waits = true) {
  return useThread(useShallow((s) => userRowReads(s, id, quote, waits)));
}

export function useSyloBubbleReads(id: string, quote: string | null) {
  return useThread(useShallow((s) => syloBubbleReads(s, id, quote)));
}

export function useTurnPlace(id: string) {
  return useThread(useShallow((s) => turnPlaceReads(s, id)));
}
