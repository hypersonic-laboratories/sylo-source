/**
 * The to-do list as the Tasks list's things: the items with the app's words and the ones this release draws, a flat list of tasks. Pure:
 * the list your Sylo sent in, the app's words out, so what a person reads is tested without a screen.
 */
import { t } from "@lingui/core/macro";
import { REQUEST_TITLE } from "@sylo/protocol/client/requests";
import { FLAT_STARTERS } from "@sylo/protocol/client/starters";
import { drawn, toDoOf } from "@sylo/protocol/client/to-do";
import { requestWord } from "@/features/people/requests/request-words";
import { addedWords } from "./derive";
import { wordsOf } from "./starter-words";
import type { TodoItem, TodoList } from "./todos";
import type { Thing, ThingStep } from "./types";

/** What this release can draw of the starters. */
export type TodoRelease = { readonly wallet: boolean };

// The starters the list draws, in the order it draws them (the protocol's `FLAT_STARTERS`, which the edge counts for what it tells your Sylo).
// Whether a starter is drawn (one of the flat four, offered, and this release has its feature) is the protocol's, with the order of every row: the one
// function of the To Do the Tasks screen, `sylo todo list` and the edge all build it from (@sylo/protocol/client/to-do).
export { drawn, FLAT_STARTERS };

const doneWords = (by: NonNullable<TodoItem["by"]>): string =>
  by === "hand" ? t`You marked it done` : by === "chat" ? t`Done, once your message went` : t`Done`;

/** What a starter's activity says when the person did it (its words saved, a fact the device claimed), in place of a bare "Done". */
const doneByFact = (starter: string): string | undefined => (starter === "kept-words" ? t`You saved your Emergency Kit` : undefined);

/** The line under "Added …" on a starter: where it came from, in words about the task. */
const started = () => t`A first step I suggested when you joined.`;

/**
 * What the record says of it, newest first. It ends where the task began: "Added <title>" with one line under
 * it. A starter's line says it is Sylo's suggestion without saying who typed it ("I added this for you" read as a riddle).
 */
function activityOf(item: TodoItem, title: string): ThingStep[] {
  const done: ThingStep[] =
    item.state === "done" && item.doneAt !== undefined
      ? [
          {
            id: `${item.id}-done`,
            label:
              (item.starter !== undefined && (item.by === undefined || item.by === "fact") ? doneByFact(item.starter) : undefined) ??
              doneWords(item.by ?? "fact"),
            at: item.doneAt,
            state: "done",
          },
        ]
      : [];
  const origin: ThingStep = {
    id: `${item.id}-start`,
    label: addedWords(title),
    at: item.addedAt,
    state: "done",
    ...(item.starter === undefined ? null : { detail: started() }),
  };
  return [...done, origin];
}

function oneThing(item: TodoItem): Thing {
  const words = item.starter === undefined ? undefined : wordsOf(item.starter);
  const original = item.title === REQUEST_TITLE ? requestWord() : (item.title ?? words?.title ?? "");
  const done = item.state === "done";
  return {
    id: item.id,
    // the person's own name for it, once they gave it one, else what it was added as
    title: item.name ?? original,
    state: done ? "done" : "watching",
    steps: activityOf(item, original),
    ...(done && item.doneAt !== undefined ? { closedAt: item.doneAt } : null),
    ...(item.source === undefined || item.starter !== undefined ? null : { source: item.source }),
    ...(item.request === undefined ? null : { request: item.request }),
    todo: {
      ...(item.starter === undefined ? null : { starter: item.starter }),
      ...(item.by === undefined ? null : { by: item.by }),
      addedAt: item.addedAt,
      ...(item.doneAt === undefined ? null : { doneAt: item.doneAt }),
      ...(words?.emoji === undefined ? null : { emoji: words.emoji }),
      description: words?.description ?? "",
      cta: words?.button ? { label: words.button } : null,
      ...(item.name === undefined ? null : { renamed: true as const }),
    },
  };
}

/**
 * The to-dos as things: the rows `toDoOf` gives (the items by the person's order, then the first steps in their own order), then what is done, newest
 * first. Which are drawn and in what order is the protocol's, never decided here, so the screen shows what every other reader of To Do reads.
 */
export function todoThings(list: TodoList, release: TodoRelease): Thing[] {
  const { rows, done } = toDoOf({ reminders: [], list, release });
  const by = new Map(list.items.map((item) => [item.id, item]));
  return [...rows, ...done].flatMap((row) => {
    const item = by.get(row.id);
    return item === undefined ? [] : [oneThing(item)];
  });
}

/** The sentence under a to-do's title: what the to-do is. */
export function todoLine(thing: Thing): string {
  return thing.todo?.description ?? "";
}
