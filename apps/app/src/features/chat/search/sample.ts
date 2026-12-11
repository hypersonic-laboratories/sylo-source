/**
 * The sample-data build's search: a pretend Sylo's answer over the sample chats this device holds, by the same matching your Sylo uses
 * (`@sylo/protocol/client/search`, rules 510 and 513), newest first and 30 at a time, so Chat's search can be tried without an account. Sample
 * rows have no seq of their own: each is numbered by its place among all the sample chats' rows, oldest first, and its hit names its row, which
 * Chat finds by id (../open-message-find.ts).
 *
 *   sampleSearch("lisbon", [{ thread: null, items }, { thread: "side-1", items: sideItems }])   // { hits: [...], next?: 12 }
 */
import { MAX_SEARCH_HITS, MAX_SEARCH_MARKS } from "@sylo/protocol/client/frames";
import { findIn, searchTerms, searchWords } from "@sylo/protocol/client/search";

import type { ChatItem } from "../store";
import type { Hit } from "./model";

/** One sample chat: the main chat (null) or a side chat, and its rows. */
export type SampleChat = { readonly thread: string | null; readonly items: readonly ChatItem[] };

/** A sample row that is a message: yours or your Sylo's, with its words and when it was said. */
type Said = { readonly item: ChatItem; readonly thread: string | null; readonly at: number };

function saidOf(chats: readonly SampleChat[]): Said[] {
  return chats
    .flatMap(({ thread, items }) =>
      items.flatMap((item): Said[] => {
        if (item.text.trim() === "" || (item.kind === "user" && (item.pasted !== undefined || item.importing !== undefined))) return [];
        return [{ item, thread, at: item.kind === "user" ? item.at : item.startedAt }];
      }),
    )
    .sort((a, b) => a.at - b.at);
}

/** The sample chats' messages that hold every word of `query`, newest first, below `before` (an earlier page's `next`) when given. */
export function sampleSearch(query: string, chats: readonly SampleChat[], before?: number): { readonly hits: Hit[]; readonly next?: number } {
  const terms = searchTerms(query);
  const said = saidOf(chats);
  const hits: Hit[] = [];
  for (let index = Math.min(said.length, (before ?? said.length + 1) - 1) - 1; index >= 0; index--) {
    const one = said[index];
    if (one === undefined) continue;
    const found = findIn(searchWords(one.item.text), terms, { marks: MAX_SEARCH_MARKS });
    if (found === undefined) continue;
    const seq = index + 1;
    hits.push({
      seq,
      at: one.at,
      from: one.item.kind === "user" ? "person" : "sylo",
      ...(one.thread === null ? null : { thread: one.thread }),
      excerpt: found.excerpt,
      marks: found.marks.map(([start, end]) => [start, end]),
      row: one.item.id,
    });
    if (hits.length === MAX_SEARCH_HITS) return index > 0 ? { hits, next: seq } : { hits };
  }
  return { hits };
}
