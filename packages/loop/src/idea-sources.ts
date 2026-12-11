// What the daily idea call may read of the person's life, as code chooses it: non-sensitive facts from their notes, the open things on their lists,
// the tasks going and what they said in the conversation lately, each cut to a line and given an id of its own. Nothing here ranks or judges an
// idea; it only keeps out what the model must never see (a sensitive fact, an archived one, a left-out topic, an order or a link, a fact that is not
// the person's own words), so the call sees only what rule 491 and 497 allow.
//
// Pure: no IO, no clock, no model call, no log.

import type { IdeaBasisKind } from "@sylo/protocol/client/ideas";
import { fromThePerson, longWordsOf, wordsOf } from "./lately.ts";
import type { Note } from "./store.ts";

/** The most facts, chat lines, open to-dos and running tasks the call is shown. */
export const PLAN_FACTS_MAX = 24;
export const PLAN_CHATS_MAX = 12;
export const PLAN_TODOS_MAX = 10;
export const PLAN_TASKS_MAX = 6;
/** How far back the person's own words in the conversation count, in days. */
export const PLAN_CHAT_DAYS = 7;
/** The most of one chat message the call is shown, cut at a word. */
export const PLAN_CHAT_POINTS = 480;

/** A thing an idea may rest on, shown to the model under its `id`. Content: `text`. */
export interface PlanSource {
  /** What names it: `n` and a note's number, `c` and a message's seq, `d` and a hash of a to-do's title, `k` and a task's run id (stable, so a kept idea can find its source again). */
  readonly id: string;
  readonly kind: IdeaBasisKind;
  readonly text: string;
  /** When it was said or last touched, in milliseconds; absent for what has no time. */
  readonly at?: number;
}

/** A string's size in tokens, estimated as a fourth of the characters. */
export function estimateTokens(value: string): number {
  return Math.ceil(value.length / 4);
}

/** "today", "yesterday", "3 days ago", "2 weeks ago": how long ago, in the words the model reads. */
export function ago(at: number, now: number): string {
  const days = Math.floor(Math.max(0, now - at) / 86_400_000);
  if (days === 0) {
    return "today";
  }
  if (days === 1) {
    return "yesterday";
  }
  return days < 14 ? `${days} days ago` : `${Math.floor(days / 7)} weeks ago`;
}

/**
 * The facts the model may see, ranked by how much they matter and how lately they were touched: not a sensitive fact, not an archived one,
 * not one about a topic the person leaves out, not one that reads as an order or carries a link (`wordsOf` says), and only one the person's own
 * words (`fromThePerson`), cut to a line each.
 */
export function factSources(
  notes: readonly Pick<
    Note,
    "id" | "at" | "text" | "changed" | "lastSeen" | "sensitive" | "faded" | "topic" | "about" | "key" | "value" | "importance" | "by" | "said"
  >[],
  leaveOut: readonly string[],
  max = PLAN_FACTS_MAX,
): PlanSource[] {
  // Only the person's own words, as Lately reads them: a fact a task or a routine wrote from the web or a mail, one a turn edited and an import's
  // never reach the model (rules 491 and 497), whatever they say.
  const ranked = [...notes]
    .filter((note) => note.sensitive !== true && note.faded !== true && fromThePerson(note))
    .sort((a, b) => (b.importance ?? 0.5) - (a.importance ?? 0.5) || touched(b) - touched(a) || b.id - a.id);
  const out: PlanSource[] = [];
  for (const note of ranked) {
    const words = wordsOf(note.text, leaveOut, [note.topic, note.key, note.value, ...(note.about ?? []).map((subject) => subject.name)]);
    if (words !== undefined) {
      out.push({ id: `n${note.id}`, kind: "note", text: words, at: touched(note) });
    }
    if (out.length >= max) {
      break;
    }
  }
  return out;
}

function touched(note: Pick<Note, "at" | "changed" | "lastSeen">): number {
  return Math.max(note.at, note.changed ?? 0, note.lastSeen ?? 0);
}

/** The person's own recent words, newest first, as chat lines named by the message's seq: each cut to a line, none that is sensitive, an order or a link, none about a left-out topic. */
export function chatSources(
  messages: readonly { readonly text: string; readonly at: number; readonly seq: number }[],
  leaveOut: readonly string[],
  now: number,
): PlanSource[] {
  const since = now - PLAN_CHAT_DAYS * 86_400_000;
  const out: PlanSource[] = [];
  for (const message of [...messages].sort((a, b) => b.at - a.at)) {
    if (message.at < since) {
      continue;
    }
    // Longer than a Lately line: a person's first long message holds several things, and a line cut in the middle of the first would hide the rest.
    const words = longWordsOf(message.text, leaveOut, PLAN_CHAT_POINTS);
    if (words !== undefined && [...words].length >= 12) {
      // named by the message's seq, so an erasure of the thread finds the ideas that rest on it
      out.push({ id: `c${message.seq}`, kind: "chat", text: words, at: message.at });
    }
    if (out.length >= PLAN_CHATS_MAX) {
      break;
    }
  }
  return out;
}

/** A to-do's reference: `d` and a hash of its title, so the same to-do has the same one in every round and `recheck` can find it again. */
export function todoRef(title: string): string {
  let hash = 0x811c9dc5;
  for (const unit of title.trim()) {
    hash = Math.imul(hash ^ (unit.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  }
  return `d${hash.toString(16).padStart(8, "0")}`;
}

/** A task's reference: `k` and its run's id. */
export const taskRef = (id: string): string => `k${id}`;

/** The person's open to-dos and the tasks going, as sources named by what they are (`todoRef`, `taskRef`): titles cut to a line, none that fails the facts' checks. */
export function listSources(
  input: { readonly todos: readonly string[]; readonly tasks: readonly { readonly id: string; readonly title: string }[] },
  leaveOut: readonly string[],
  max: { readonly todos: number; readonly tasks: number } = { todos: PLAN_TODOS_MAX, tasks: PLAN_TASKS_MAX },
): PlanSource[] {
  const make = <T>(kind: IdeaBasisKind, items: readonly T[], title: (item: T) => string, ref: (item: T) => string, most: number): PlanSource[] => {
    const out: PlanSource[] = [];
    for (const item of items) {
      const words = wordsOf(title(item), leaveOut);
      if (words !== undefined) {
        out.push({ id: ref(item), kind, text: words });
      }
      if (out.length >= most) {
        break;
      }
    }
    return out;
  };
  return [
    ...make("todo", input.todos, (title) => title, todoRef, max.todos),
    ...make(
      "task",
      input.tasks,
      (task) => task.title,
      (task) => taskRef(task.id),
      max.tasks,
    ),
  ];
}
