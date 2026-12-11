/**
 * Every word a to-do or reminder card says (./todo-receipts), worked out from plain data: "Added to To Do · Buy oat milk" as one line with its Undo, and,
 * for the whole list, "To Do · 5" over the rows as Tasks shows them. The count is the server's, read from the same function Tasks is drawn with, never
 * the reply's. Pure, and read whole by its tests.
 */

import { t } from "@lingui/core/macro";
import type { TodoCardRow } from "@sylo/protocol/client/todo-receipts";
import { reminderWhen } from "../../things/reminders";
import type { ReceiptView } from "./receipt";
import type { TodoReceiptRow } from "./todo-receipts";

/** What a change did, in a few words, before the item's own. */
function whatWords(change: TodoReceiptRow["change"]): string {
  switch (change) {
    case "added":
      return t`Added to To Do`;
    case "done":
      return t`Done in To Do`;
    case "undone":
      return t`Put back in To Do`;
    case "removed":
      return t`Removed from To Do`;
    case "listed":
      return t`To Do`;
    case "set":
      return t`Reminder set`;
    case "cancelled":
      return t`Reminder cancelled`;
  }
}

/** The count as the card says it: Tasks' own heading and number, never broken across two lines. */
export function countWords(count: number): string {
  const heading = t`To Do`;
  return `${heading.replaceAll(" ", "\u00A0")}\u00A0${count}`;
}

/** One row of the list as a line: a reminder says when it fires. */
export function rowWords(row: TodoCardRow, now: number, home: string | undefined): string {
  if (row.kind !== "reminder" || row.at === undefined || row.zone === undefined) return row.title;
  return `${row.title} · ${reminderWhen({ at: row.at, zone: row.zone, ...(row.repeat === undefined ? null : { repeat: row.repeat }), ...(row.schedule === undefined ? null : { schedule: row.schedule }) }, now, home)}`;
}

/** What the card says when it no longer stands as the change left it. */
function sinceWords(receipt: Pick<TodoReceiptRow, "standing" | "change">): string | undefined {
  if (receipt.standing === "current") return undefined;
  if (receipt.standing === "gone") return receipt.change === "cancelled" ? t`Not on the list` : t`No longer on the list`;
  return t`Changed since`;
}

/** What the capsule draws. Every card opens Tasks, where the list is. */
export function todoReceiptView(receipt: TodoReceiptRow, now: number, home: string | undefined): ReceiptView {
  const what = whatWords(receipt.change);
  const since = sinceWords(receipt);
  const quiet = since !== undefined || receipt.change === "cancelled" || receipt.change === "removed";
  const mark =
    receipt.change === "done"
      ? "check"
      : receipt.change === "listed"
        ? "list"
        : receipt.change === "cancelled" || receipt.change === "removed"
          ? "minus"
          : receipt.change === "added"
            ? "box"
            : "plus";
  if (receipt.change === "listed") {
    const rows = receipt.rows ?? [];
    const title = receipt.count === undefined ? what : `${what} · ${receipt.count}`;
    const text = rows.map((row) => rowWords(row, now, home)).join("\n");
    return {
      mark,
      quiet: false,
      title,
      ...(rows.length === 0 ? { line: t`Nothing is on it` } : { text }),
      acts: [],
      opens: { hint: t`Opens Tasks` },
      label: rows.length === 0 ? t`${title}. Nothing is on it.` : `${title}. ${rows.map((row) => rowWords(row, now, home)).join(". ")}.`,
      reading: ["listed", receipt.count ?? "", ...rows.map((row) => `${row.id}:${row.title}:${row.repeat ?? ""}:${JSON.stringify(row.schedule ?? "")}`)].join(
        "|",
      ),
    };
  }
  const title = receipt.title === undefined ? what : `${what} · ${receipt.title}`;
  const when =
    receipt.when === undefined
      ? undefined
      : reminderWhen(
          {
            at: receipt.when.at,
            zone: receipt.when.zone,
            ...(receipt.when.repeat === undefined ? null : { repeat: receipt.when.repeat }),
            ...(receipt.when.schedule === undefined ? null : { schedule: receipt.when.schedule }),
          },
          now,
          home,
        );
  // a to-do just added is one line with its way back: the count and the page it joins are Tasks' to say
  const justAdded = receipt.change === "added" && receipt.standing === "current";
  const counted = receipt.count === undefined ? undefined : countWords(receipt.count);
  const line = since ?? (justAdded ? undefined : [when, counted].filter((part) => part !== undefined).join(" · ") || undefined);
  return {
    mark,
    quiet,
    title,
    ...(line === undefined ? {} : { line }),
    acts: justAdded && receipt.title !== undefined ? [{ key: "undo", label: t`Undo`, hint: t`Takes it off your To Do` }] : [],
    opens: { hint: t`Opens Tasks` },
    label: line === undefined ? t`${title}.` : t`${title}. ${line}.`,
    reading: [
      receipt.change,
      receipt.standing,
      receipt.title ?? "",
      receipt.count ?? "",
      receipt.when?.at ?? "",
      receipt.when?.repeat ?? "",
      JSON.stringify(receipt.when?.schedule ?? ""),
    ].join("|"),
  };
}
