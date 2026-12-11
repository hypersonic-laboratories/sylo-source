// The cards for a change to the person's to-dos and reminders (the client protocol, rule 1011): what a `receipt` of kind `todo` or `reminder` holds in
// `shown`. Your Sylo's reply says what it did in its own words; this card says what was saved, written by the server when the change commits and
// counted by the function Tasks is drawn with (`toDoOf`), so the item and the count never depend on the model's sentence.
//
// Live, the card carries the item's words and the To Do count after the change. A sync tells it again with what the card showed when it was told, the count of
// that change included, so it reads the same under its reply after the app is reopened; the item's `standing` says whether it still stands as the change left it,
// and its words are those it reads now while it does. The whole list (`listed`) is the one card whose rows are its point: every row of To Do, in the order
// Tasks shows them, told again as the turn's own changes move it, and as it stood under the reply in a sync.
import * as z from "zod";
import { RECEIPT_CHANGES, type ReceiptStanding } from "./receipts.ts";
import { cleanReminderText, MAX_REMINDERS, REMINDER_ID, REMINDER_ZONE, reminderRepeats, reminderScheduleSchema } from "./reminders.ts";
import { MAX_TODO_ITEMS, TODO_ID } from "./todos.ts";

/** The target of the card for the whole list (`listed`): there is one list. */
export const TODO_LIST_TARGET = "list";

/** The most rows the list's card holds: every reminder and item a person may have, and the app's own few first steps. */
export const MAX_TODO_CARD_ROWS = MAX_TODO_ITEMS + MAX_REMINDERS + 8;

const count = z.int().min(0).max(MAX_TODO_CARD_ROWS);
// One clean line for every title the card shows: a line or paragraph separator ends a line as a newline does (a card must not read as two).
const itemWords = z.string().refine((value) => cleanReminderText(value) === value, "one clean line");
const reminderWords = z.string().refine((value) => cleanReminderText(value) === value, "one clean line");
const zone = z.string().regex(REMINDER_ZONE);

/** What an item's card shows (`added`, `done`, `undone`): its words and, told live, the count of To Do after the change. */
export const todoItemShownSchema = z.strictObject({ title: itemWords, count: count.exactOptional() });

/** What a reminder's card shows: its words, for a reminder set when it first fires and where its clock is, and, told live, the count of To Do after it. */
export const reminderShownSchema = z.strictObject({
  title: reminderWords,
  at: z.int().min(0).exactOptional(),
  zone: zone.exactOptional(),
  repeat: z.enum(reminderRepeats).exactOptional(),
  // How it repeats, whole, where the three words do not say it (several times a day, some weekdays, days of the month): the same `schedule` Tasks draws its row from.
  schedule: reminderScheduleSchema.exactOptional(),
  count: count.exactOptional(),
});

/** One row of To Do on the list's card: a reminder with when it fires, an item, or one of the app's first steps. */
export const todoCardRowSchema = z
  .strictObject({
    kind: z.enum(["reminder", "item", "first-step"]),
    id: z.string().min(1).max(64),
    title: itemWords,
    at: z.int().min(0).exactOptional(),
    zone: zone.exactOptional(),
    repeat: z.enum(reminderRepeats).exactOptional(),
    schedule: reminderScheduleSchema.exactOptional(),
  })
  .refine(
    (row) =>
      row.kind === "reminder"
        ? row.at !== undefined && row.zone !== undefined
        : row.at === undefined && row.zone === undefined && row.repeat === undefined && row.schedule === undefined,
    {
      message: "a reminder's row says when it fires, any other row does not",
    },
  );
export type TodoCardRow = z.infer<typeof todoCardRowSchema>;

/** What the list's card shows: the rows of To Do in the order Tasks shows them, and the count, which is the rows. */
export const todoListShownSchema = z
  .strictObject({ count, rows: z.array(todoCardRowSchema).max(MAX_TODO_CARD_ROWS) })
  .refine((list) => list.count === list.rows.length, "the count is the rows");

interface ReceiptMembers {
  readonly target: string;
  readonly change: string;
  readonly version?: number | undefined;
  readonly standing: ReceiptStanding;
  readonly held?: number | undefined;
  readonly shown?: Record<string, unknown> | undefined;
}

/**
 * A to-do's card (rule 1011): the item's id (`list` for the whole list), no version and no `held`, and what the card showed, whatever the item's standing now.
 * The list's card always has its rows.
 */
export function todoReceiptHolds({ target, change, version, standing, held, shown }: ReceiptMembers): boolean {
  if (!(RECEIPT_CHANGES.todo as readonly string[]).includes(change) || version !== undefined || held !== undefined) {
    return false;
  }
  if (change === "listed") {
    return target === TODO_LIST_TARGET && standing === "current" && todoListShownSchema.safeParse(shown).success;
  }
  if (!TODO_ID.test(target)) {
    return false;
  }
  return shown === undefined || todoItemShownSchema.safeParse(shown).success;
}

/** A reminder's card (rule 1011): its id, no version and no `held`, and what the card showed (a reminder set also says when and how it repeats). */
export function reminderReceiptHolds({ target, change, version, held, shown }: ReceiptMembers): boolean {
  if (!(RECEIPT_CHANGES.reminder as readonly string[]).includes(change) || !REMINDER_ID.test(target) || version !== undefined || held !== undefined) {
    return false;
  }
  if (shown === undefined) {
    return true;
  }
  const read = reminderShownSchema.safeParse(shown);
  return read.success && (change !== "set" || (read.data.at !== undefined && read.data.zone !== undefined));
}
