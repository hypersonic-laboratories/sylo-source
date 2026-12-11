/**
 * Searches the conversation through your Sylo (client protocol, rules 509 to 517): asks once, hears the one answer, and gives up after
 * SEARCH_WAIT_MS. The sample-data build asks a pretend Sylo instead, over the sample chats this device holds (./sample.ts). Nothing is kept: the
 * page that answers is drawn by whoever asked and let go with it.
 */
import { MOCK } from "@/api";
import type { SearchEvent } from "@/core/chat/store";
import { newId } from "@/core/platform/random";
import { useSideChats } from "@/features/sidechats/store";

import { liveChat } from "../live-chat";
import { useChat } from "../store";
import { SEARCH_WAIT_MS } from "./model";
import { type SampleChat, sampleSearch } from "./sample";

export type SearchRead = { readonly answer: Promise<SearchEvent>; readonly cancel: () => void };
export type SearchAsk = { readonly query: string; readonly before?: number };

let pretend: ((ask: SearchAsk) => SearchRead) | null = null;

/** Dev states only: a pretend Sylo's answer in place of the connection's, until `null`. */
export function pretendSearch(reader: ((ask: SearchAsk) => SearchRead) | null): void {
  pretend = reader;
}

/** Whether Chat offers a search: the sample-data build always, a live chat when its Sylo speaks search's minor (rule 515). */
export function canSearch(): boolean {
  if (MOCK || pretend !== null) return true;
  return liveChat()?.chat.takesSearch ?? false;
}

/** The sample chats as the side chats hold them, the one on screen read live. */
function sampleChats(): SampleChat[] {
  const { threads, current, main } = useSideChats.getState();
  const items = useChat.getState().items;
  return [
    { thread: null, items: current === null ? items : (main?.items ?? []) },
    ...threads.map((thread) => ({ thread: thread.id, items: thread.id === current ? items : thread.parked.items })),
  ];
}

export function readSearch(ask: SearchAsk): SearchRead {
  if (pretend !== null) return pretend(ask);
  const requestId = newId();
  // the sample-data build searches its sample chats, unless a pretend session stands in for the live one (dev states)
  if (MOCK && liveChat() === null) {
    const page = sampleSearch(ask.query, sampleChats(), ask.before);
    const answer: SearchEvent = { kind: "search", requestId, outcome: "answered", page: { type: "search_page", requestId, ...page } };
    return { answer: Promise.resolve(answer), cancel: () => {} };
  }
  const live = liveChat();
  // no connection to ask through (the app is offline): a search not made, which the person is offered another try at
  if (live === null) return { answer: Promise.resolve({ kind: "search", requestId, outcome: "offline" }), cancel: () => {} };
  let stop = () => {};
  const answer = new Promise<SearchEvent>((resolve) => {
    const hear = live.chat.onSearch((event) => {
      if (event.requestId !== requestId) return;
      stop();
      resolve(event);
    });
    const timer = setTimeout(() => {
      stop();
      resolve({ kind: "search", requestId, outcome: "refused", code: "timeout" });
    }, SEARCH_WAIT_MS);
    stop = () => {
      hear();
      clearTimeout(timer);
    };
    live.chat.askSearch(requestId, ask.query, ask.before);
  });
  return { answer, cancel: () => stop() };
}
