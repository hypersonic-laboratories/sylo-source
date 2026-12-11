/**
 * The rows the chat screen hands the list, and what a streamed word does to them.
 *
 * Every delta of a reply makes a new `items` array in the chat store (the reply's item is a new object holding a few more words), and a screen
 * that reads `items` draws again for it: its own scans of the thread, the list, every row's props. But a reply draws itself: its row reads its own
 * item from the store by id (Messages.tsx AssistantTurn) and nothing else about a half-written reply is read from the array: the status line wants
 * its phase and steps, the list wants its place. So while only the words of an unfinished reply have changed, the screen is handed the array it
 * had, and the one row that grows is the one that draws.
 */
import { runOfRow } from "./browser/live/items";
import { requestCards } from "./cards/browser/standing";
import { withoutStaleChips } from "./chips-row";
import type { ChatItem } from "./store";

/** What a streamed word changes of a reply, and nothing else does: the words, and when they last grew. */
const WORDS = new Set(["text", "textAt"]);

/** Deep equality for plain data (a reply's steps and cards are built again for each draw, and read the same). */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Two copies of a reply that has not finished, alike in all but its words so far. */
export function alikeBesidesWords(was: ChatItem, now: ChatItem): boolean {
  if (was === now) return true;
  if (was.kind !== "assistant" || now.kind !== "assistant" || was.textDone || now.textDone) return false;
  const a = was as unknown as Record<string, unknown>;
  const b = now as unknown as Record<string, unknown>;
  for (const key in a) if (!WORDS.has(key) && !same(a[key], b[key])) return false;
  for (const key in b) if (!WORDS.has(key) && !(key in a)) return false;
  return true;
}

/** The array the screen draws from: `was` when `now` differs from it only by the words of replies still being written. */
export function listItems(was: readonly ChatItem[], now: readonly ChatItem[]): readonly ChatItem[] {
  if (was === now || was.length !== now.length) return now;
  for (let i = 0; i < now.length; i++) if (!alikeBesidesWords(was[i], now[i])) return now;
  return was;
}

/**
 * The thread as a person should see it, for browsers: no card. A browser task's live view is in the task's detail, one tap from its row (Tasks, or the chip
 * in the chat), so its row in the store (the detail, the full view and the Tasks tab read it there) is not drawn. What stays
 * is what needs the person: a hand-over, a sign-in or a payment is a card of its own on the row. A browser opened for the person (rule 505) is an offer,
 * not a need, and has none. Returns `items` itself when nothing is hidden.
 */
export function withoutBrowserCards(items: readonly ChatItem[]): readonly ChatItem[] {
  const hidden = (it: ChatItem) => it.kind === "assistant" && runOfRow(it.id) !== undefined && requestCards(it.requests).length === 0;
  return items.some(hidden) ? items.filter((it) => !hidden(it)) : items;
}

let lastIn: readonly ChatItem[] | undefined;
let lastOut: readonly ChatItem[] | undefined;
let lastShownFrom: readonly ChatItem[] | undefined;
let lastShown: readonly ChatItem[] | undefined;

/**
 * A selector for the chat store: `useChat(listedItems)`. Returns the same array while only the words of a reply being written change, without the quick
 * replies of any turn but the last (./chips-row.ts `withoutStaleChips`) and without a browser's card (`withoutBrowserCards`): this is the one place the thread's rows are handed to a screen, so the rule holds for every
 * way a thread gets here (a history, a stream, a second device).
 */
export function listedItems(state: { items: ChatItem[] }): ChatItem[] {
  if (state.items === lastIn) return lastShown as ChatItem[];
  lastOut = lastOut === undefined ? state.items : listItems(lastOut, state.items);
  lastIn = state.items;
  if (lastOut !== lastShownFrom) {
    lastShownFrom = lastOut;
    lastShown = withoutStaleChips(withoutBrowserCards(lastOut));
  }
  return lastShown as ChatItem[];
}

/** Forgets the last array (the tests start clean; another thread's rows never meet this one's). */
export function forgetListed(): void {
  lastIn = undefined;
  lastOut = undefined;
  lastShownFrom = undefined;
  lastShown = undefined;
}
