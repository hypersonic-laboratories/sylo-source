/**
 * What Chat's search shows (client protocol, rules 509 to 517): the field's words as a query, your Sylo's pages of hits as one list, and the
 * plain word for a search not made; and for a hit, the excerpt in runs with the words found marked, the side chat it is in, and where tapping it
 * goes. Apart from the screen, so each is tested without one.
 *
 *   const query = queryOf(field)                 // "dentist" or null
 *   stateFrom(answer, query)                     // { kind: "results", hits, next } …
 *   targetOf(hit)                                // { seq: 41, thread: "side-1", quote: "dentist" }: openMessage() takes it
 */
import { t } from "@lingui/core/macro";
import type { SearchHit } from "@sylo/protocol/client/frames";

import type { SearchEvent } from "../../../core/chat/store";
import type { MessageTarget } from "../open-message-store";

/** How long the field rests before what is typed is searched. */
export const SEARCH_DEBOUNCE_MS = 250;
/** How long a search waits for its page before the person is offered another try. */
export const SEARCH_WAIT_MS = 12_000;
/** The longest query your Sylo takes, in code points (rule 509): what is typed past it is not sent. */
export const MAX_QUERY = 200;
/** How many pages that found nothing yet are followed by themselves before the person is asked to look further back (rule 512). */
export const MAX_FOLLOW = 4;

/** A hit as the screen holds it: your Sylo's, or the sample-data build's, which names its row (../open-message-store.ts). */
export type Hit = SearchHit & { readonly row?: string };

export type SearchState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly query: string }
  | { readonly kind: "results"; readonly query: string; readonly hits: readonly Hit[]; readonly next?: number; readonly more: "idle" | "loading" | "failed" }
  | { readonly kind: "empty"; readonly query: string; readonly next?: number }
  | { readonly kind: "offline" | "unsupported" | "later"; readonly query: string };

/** The query a field's words make: white space off both ends and cut to `MAX_QUERY` code points; null when nothing is left to look for. */
export function queryOf(field: string): string | null {
  const words = Array.from(field.trim()).slice(0, MAX_QUERY).join("").trim();
  return words === "" ? null : words;
}

/**
 * The screen's state after your Sylo's answer to a search for `query`. `before` is what was shown already when the answer was for more of it
 * (a page asked with `next`): the new hits go after those, none twice.
 */
export function stateFrom(answer: SearchEvent, query: string, before: readonly Hit[] = []): SearchState {
  switch (answer.outcome) {
    case "offline":
      return before.length > 0 ? { kind: "results", query, hits: before, more: "failed" } : { kind: "offline", query };
    case "unsupported":
      return { kind: "unsupported", query };
    case "refused":
      // `no_keys`, `busy` and any code a later minor adds are a search not made, asked again later (rule 514)
      return before.length > 0 ? { kind: "results", query, hits: before, more: "failed" } : { kind: "later", query };
    case "answered": {
      const seen = new Set(before.map((hit) => hit.seq));
      const hits = [...before, ...answer.page.hits.filter((hit) => !seen.has(hit.seq))];
      const next = answer.page.next;
      if (hits.length === 0) return { kind: "empty", query, ...(next === undefined ? null : { next }) };
      return { kind: "results", query, hits, ...(next === undefined ? null : { next }), more: "idle" };
    }
  }
}

/** Whether a page that found nothing yet is followed at once, without asking the person: there is more to look at, and few pages were followed. */
export function follows(state: SearchState, followed: number): boolean {
  return state.kind === "empty" && state.next !== undefined && followed < MAX_FOLLOW;
}

/** Whether the person is offered another try: a search that could not be made, not one that found nothing. */
export function canRetry(state: SearchState): boolean {
  return state.kind === "offline" || state.kind === "later";
}

/** A stretch of an excerpt: plain, or a word the search found. */
export type Run = { readonly text: string; readonly marked: boolean };

/** An excerpt cut at its marks, which count code points (rule 513): the runs, in order, marked and not. */
export function markedRuns(excerpt: string, marks: readonly (readonly [number, number])[]): Run[] {
  const chars = Array.from(excerpt);
  const runs: Run[] = [];
  let at = 0;
  for (const [start, end] of marks) {
    if (start < at || end > chars.length || start >= end) continue;
    if (start > at) runs.push({ text: chars.slice(at, start).join(""), marked: false });
    runs.push({ text: chars.slice(start, end).join(""), marked: true });
    at = end;
  }
  if (at < chars.length) runs.push({ text: chars.slice(at).join(""), marked: false });
  return runs;
}

/** Where tapping a hit goes: its thread and its message, the first words found marked where the message shows them as written. */
export function targetOf(hit: Hit): MessageTarget {
  const quote = markedRuns(hit.excerpt, hit.marks.slice(0, 1)).find((run) => run.marked)?.text;
  return {
    seq: hit.seq,
    ...(hit.thread === undefined ? null : { thread: hit.thread }),
    ...(quote === undefined ? null : { quote }),
    ...(hit.row === undefined ? null : { row: hit.row }),
  };
}

/** The side chat a hit is in, by the name the person sees; null for the main chat. One this device doesn't list yet is a side chat all the same. */
export function threadName(hit: Hit, threads: readonly { readonly id: string; readonly title: string }[]): string | null {
  if (hit.thread === undefined) return null;
  return threads.find((thread) => thread.id === hit.thread)?.title ?? t`Side chat`;
}

/** What a screen reader says of a hit: who said it, the excerpt, where and when. */
export function hitLabel(hit: Hit, where: string | null, when: string, sylo: string): string {
  const who = hit.from === "person" ? t`You` : sylo;
  return where === null ? t`${who}: ${{ excerpt: hit.excerpt }}. ${when}` : t`${who}: ${{ excerpt: hit.excerpt }}. ${where}, ${when}`;
}

export const searchWords = () => ({
  placeholder: t`Search`,
  field: t`Search this conversation`,
  empty: t`No results`,
  offline: t`You’re offline.`,
  unsupported: t`Search isn’t available yet.`,
  later: t`Try again in a moment.`,
  retry: t`Try again`,
  more: t`Search older messages`,
  close: t`Close search`,
});

/** The line a state says, or null for one that shows hits (or nothing yet). */
export function stateWords(state: SearchState): string | null {
  switch (state.kind) {
    case "idle":
    case "loading":
    case "results":
      return null;
    case "empty":
      return searchWords().empty;
    default:
      return searchWords()[state.kind];
  }
}
