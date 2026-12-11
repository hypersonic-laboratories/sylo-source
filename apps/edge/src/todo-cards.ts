// The cards under a reply for a change to the person's to-dos and reminders (client protocol, rule 1011): what the server says was saved, whatever the
// reply's words are. Live, a card is made when a command's write commits, with the To Do count read from `toDoOf` (the function Tasks is drawn with); in a
// sync it is told again from the pointer the turn kept, which holds what the card showed (sealed), and how the item stands now (rule 1011).
import type { ReminderLine, ReminderSchedule } from "@sylo/cli/context";
import type { KeptReceipt } from "@sylo/loop/receipt-store";
import type { ReminderRepeat } from "@sylo/protocol/client/reminders";
import type { ToDo, ToDoRow } from "@sylo/protocol/client/to-do";
import { TODO_LIST_TARGET, type TodoCardRow } from "@sylo/protocol/client/todo-receipts";
import type { ReceiptCard, ReceiptReading } from "./receipts.ts";

/** An item a chat command changed: its id and the words the person reads for it. */
export interface CardItem {
  readonly id: string;
  readonly title: string;
}

/** The count of To Do after a change; none where the reminders it counts could not be read, so a count that leaves them out is not told. */
export type CardCount = number | undefined;

/** A to-do item added, ticked off, put back or taken off the list (`added`, `done`, `undone`, `removed`). */
export function itemCard(change: "added" | "done" | "undone" | "removed", item: CardItem, count: CardCount): ReceiptCard {
  return { kind: "todo", target: item.id, change, shown: { title: item.title, ...(count === undefined ? {} : { count }) } };
}

/** How a reminder repeats, as the card says it: the nearest of the three words and, where it repeats on a schedule of its own, the schedule whole, as Tasks reads them. */
function repeatOf(line: { readonly repeat?: ReminderRepeat | undefined; readonly schedule?: ReminderSchedule | undefined }): {
  repeat?: ReminderRepeat;
  schedule?: ReminderSchedule;
} {
  return { ...(line.repeat === undefined ? {} : { repeat: line.repeat }), ...(line.schedule === undefined ? {} : { schedule: line.schedule }) };
}

/** `repeatOf` for a row of the list's card, whose schedule is a copy the codec's own type takes. */
function rowRepeat(line: { readonly repeat?: ReminderRepeat | undefined; readonly schedule?: ReminderSchedule | undefined }): {
  repeat?: ReminderRepeat;
  schedule?: { at: number[]; days?: number[]; dates?: number[] };
} {
  const { repeat, schedule } = repeatOf(line);
  return {
    ...(repeat === undefined ? {} : { repeat }),
    ...(schedule === undefined
      ? {}
      : {
          schedule: {
            at: [...schedule.at],
            ...(schedule.days === undefined ? {} : { days: [...schedule.days] }),
            ...(schedule.dates === undefined ? {} : { dates: [...schedule.dates] }),
          },
        }),
  };
}

/** A reminder set: its words, when it first fires and on whose clock, how it repeats if it does. */
export function reminderSetCard(line: Pick<ReminderLine, "id" | "text" | "at" | "zone" | "repeat" | "schedule">, count: CardCount): ReceiptCard {
  return {
    kind: "reminder",
    target: line.id,
    change: "set",
    shown: {
      title: line.text,
      at: line.at,
      zone: line.zone,
      ...repeatOf(line),
      ...(count === undefined ? {} : { count }),
    },
  };
}

/** A reminder cancelled; its words as they were when it was. */
export function reminderCancelledCard(line: Pick<ReminderLine, "id" | "text">, count: CardCount): ReceiptCard {
  return { kind: "reminder", target: line.id, change: "cancelled", shown: { title: line.text, ...(count === undefined ? {} : { count }) } };
}

/** The rows of To Do as the list's card shows them: all of them, in the order `toDoOf` gives, which is the order of Tasks. */
export function cardRows(read: ToDo): TodoCardRow[] {
  return read.rows.map((row: ToDoRow): TodoCardRow => {
    if (row.kind === "reminder" && row.reminder !== undefined) {
      return {
        kind: "reminder",
        id: row.id,
        title: row.title,
        at: row.reminder.at,
        zone: row.reminder.zone,
        ...rowRepeat(row.reminder),
      };
    }
    return { kind: row.kind === "reminder" ? "item" : row.kind, id: row.id, title: row.title };
  });
}

/** The whole list as a card: To Do now, every row, the count the rows make. */
export function listCard(read: ToDo): ReceiptCard {
  return { kind: "todo", target: TODO_LIST_TARGET, change: "listed", shown: { count: read.count, rows: cardRows(read) } };
}

/**
 * How the target of a to-do card stands now (rule 1011): `current` while the item reads as the change left it (to do after `added` or `undone`, done after
 * `done`, off both lists after `removed`), `changed` when it has been ticked the other way since or put back, `gone` when it is out of the list. What the card shows is what it showed when it was told (the
 * pointer keeps it, sealed), and the item's words as they read now while it stands; the list's card is that snapshot, as it stood. Undefined when the list cannot be read,
 * so nothing is told.
 */
export function todoReading(receipt: KeptReceipt, read: ToDo | "unavailable"): ReceiptReading | undefined {
  if (read === "unavailable") {
    return undefined;
  }
  if (receipt.change === "listed") {
    return receipt.shown === undefined ? undefined : { standing: "current", shown: receipt.shown };
  }
  const open = read.rows.find((row) => row.kind === "item" && row.id === receipt.target);
  const finished = read.done.find((row) => row.kind === "item" && row.id === receipt.target);
  const kept = receipt.shown === undefined ? {} : { shown: receipt.shown };
  const elsewhere = open !== undefined || finished !== undefined;
  // taken off the list: `current` while it is on neither list, `changed` once it was put back
  if (receipt.change === "removed") {
    return { standing: elsewhere ? "changed" : "current", ...kept };
  }
  const found = receipt.change === "done" ? finished : open;
  if (found !== undefined) {
    return { standing: "current", shown: { ...(receipt.shown ?? {}), title: found.title } };
  }
  return { standing: elsewhere ? "changed" : "gone", ...kept };
}

/**
 * How a reminder's card stands now: a reminder set is `current` while it is active (its words and when it next fires are told as they read now) and `gone` once it
 * fired for the last time or was cancelled; a cancelled one is `current` while it stays off the list. A card keeps what it showed when it was told. Undefined when the
 * reminders cannot be read.
 */
export function reminderReading(receipt: KeptReceipt, lines: readonly ReminderLine[] | "unavailable"): ReceiptReading | undefined {
  if (lines === "unavailable") {
    return undefined;
  }
  const line = lines.find((each) => each.id === receipt.target);
  const kept = receipt.shown === undefined ? {} : { shown: receipt.shown };
  if (receipt.change === "cancelled") {
    return { standing: line === undefined ? "current" : "changed", ...kept };
  }
  if (line === undefined) {
    return { standing: "gone", ...kept };
  }
  const { count } = (receipt.shown ?? {}) as { count?: unknown };
  return {
    standing: "current",
    shown: {
      title: line.text,
      at: line.at,
      zone: line.zone,
      ...repeatOf(line),
      ...(typeof count === "number" ? { count } : {}),
    },
  };
}
