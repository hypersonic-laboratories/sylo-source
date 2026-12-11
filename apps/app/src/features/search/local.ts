/**
 * The kinds the search can answer from what this device already holds: conversations (by name), Mepedia (a page by its name, a fact by its
 * words) and tasks. Each is a plain function over plain data, so it is tested without a screen, and none of them reads a thing it should not:
 * a sensitive fact is never searched (it stays hidden until the person shows it), and nothing is kept between searches.
 *
 *   searchConversations("lisbon", chats)   // chats whose name holds every word
 *   searchMepedia("maya", pages)           // pages first, then facts
 *   searchTasks("passport", things)
 */
import type { PageEntry } from "../mepedia/pages/source";
import { fold } from "./fold";
import { wordsOf } from "./model";

/** Whether `text` holds every one of `words` (folded). */
function holds(text: string, words: readonly string[]): boolean {
  const flat = fold(text);
  return words.length > 0 && words.every((word) => flat.includes(word));
}

/** How well a name fits the words: 3 is its own words, 2 starts with them, 1 holds them. Rank only; whether it matches is `holds`. */
function fit(name: string, query: string): number {
  const flat = fold(name).replace(/\s+/g, " ").trim();
  const phrase = wordsOf(query).join(" ");
  if (flat === phrase) return 3;
  if (flat.startsWith(phrase)) return 2;
  return 1;
}

export type ChatSource = { readonly id: string | null; readonly title: string; readonly at: number; readonly archived?: boolean; readonly pinned?: boolean };
export type ConversationHit = {
  readonly kind: "conversation";
  readonly key: string;
  readonly id: string | null;
  readonly title: string;
  readonly at: number;
  readonly archived: boolean;
};

/** The main chat and the side chats whose name holds every word, the closest name first, then the newest. */
export function searchConversations(query: string, chats: readonly ChatSource[]): ConversationHit[] {
  const words = wordsOf(query);
  return chats
    .filter((chat) => holds(chat.title, words))
    .map((chat) => ({ chat, fit: fit(chat.title, query) }))
    .sort((a, b) => b.fit - a.fit || b.chat.at - a.chat.at)
    .map(({ chat }) => ({
      kind: "conversation",
      key: `c:${chat.id ?? "main"}`,
      id: chat.id,
      title: chat.title,
      at: chat.at,
      archived: chat.archived === true,
    }));
}

/** The chats to offer before anything is typed: the main chat, then the side chats pinned first and newest first; archived ones are left out. */
export function recentConversations(chats: readonly ChatSource[], count = 6): ConversationHit[] {
  return chats
    .filter((chat) => chat.archived !== true)
    .sort((a, b) => Number(b.id === null) - Number(a.id === null) || Number(b.pinned === true) - Number(a.pinned === true) || b.at - a.at)
    .slice(0, count)
    .map((chat) => ({ kind: "conversation", key: `c:${chat.id ?? "main"}`, id: chat.id, title: chat.title, at: chat.at, archived: false }));
}

export type PageLineSource = { readonly id: string; readonly text: string; readonly at: number; readonly sensitive?: boolean };
/** The part of a Mepedia page the search reads and its row draws (a `PageEntry` is one). */
export type PageSource = Pick<PageEntry, "id" | "kind" | "name" | "short" | "at" | "second" | "photo"> & { readonly lines: readonly PageLineSource[] };
export type PageHit<P> = { readonly kind: "page"; readonly key: string; readonly page: P };
export type FactHit<P> = { readonly kind: "fact"; readonly key: string; readonly page: P; readonly line: PageLineSource };
export type MepediaHit<P> = PageHit<P> | FactHit<P>;

/** Facts shown from one page: a page with a great many lines matching must not fill the list. */
const FACTS_PER_PAGE = 3;

/** Pages whose name holds every word, closest name first; then facts whose words do, the newest first, a few from each page. */
export function searchMepedia<P extends PageSource>(query: string, pages: readonly P[]): MepediaHit<P>[] {
  const words = wordsOf(query);
  const named = pages
    .filter((page) => holds(page.name, words) || (page.short !== undefined && holds(page.short, words)))
    .sort((a, b) => fit(b.name, query) - fit(a.name, query) || b.at - a.at)
    .map((page): PageHit<P> => ({ kind: "page", key: `p:${page.id}`, page }));
  const facts = pages
    .flatMap((page) =>
      page.lines
        .filter((line) => line.sensitive !== true && holds(line.text, words))
        .sort((a, b) => b.at - a.at)
        .slice(0, FACTS_PER_PAGE)
        .map((line): FactHit<P> => ({ kind: "fact", key: `f:${page.id}:${line.id}`, page, line })),
    )
    .sort((a, b) => b.line.at - a.line.at);
  return [...named, ...facts];
}

export type TaskSource = { readonly id: string; readonly title: string; readonly line?: string; readonly brief?: string; readonly state: string };
export type TaskHit<T> = { readonly kind: "task"; readonly key: string; readonly task: T };

/** Tasks whose title holds every word, then those whose line or brief does; each group in the list's own order. */
export function searchTasks<T extends TaskSource>(query: string, tasks: readonly T[]): TaskHit<T>[] {
  const words = wordsOf(query);
  const hit = (task: T): TaskHit<T> => ({ kind: "task", key: `t:${task.id}`, task });
  const titled = tasks.filter((task) => holds(task.title, words));
  const rest = tasks.filter((task) => !titled.includes(task) && holds(`${task.line ?? ""}\n${task.brief ?? ""}`, words));
  return [...titled, ...rest].map(hit);
}
