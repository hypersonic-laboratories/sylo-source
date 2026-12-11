// The cards under a reply for a reminder a turn set, changed or cancelled (client protocol, rule 1011): the server says what was saved, from the reminder as the
// book now keeps it, so the card never depends on the reply's words. A wrapper of the turn's reminder book: it changes nothing about what the book does.
import type { ReminderBook, ReminderLine } from "@sylo/cli/context";
import type { Log } from "../log.ts";

/** What a turn's reminder book committed: the reminder as it is now kept (set, or set again by a change), or as it was when it went (cancelled). */
export type ReminderChange = { readonly change: "set" | "cancelled"; readonly line: ReminderLine };

export interface ReminderCardParts {
  /** Told after the book committed a change; never fails it. */
  readonly changed: (change: ReminderChange) => Promise<void>;
  readonly log?: Log;
}

/** `book` that also tells the host of each reminder it sets or changes (not one that was already so) and each it cancels. */
export function withReminderCards(book: ReminderBook, parts: ReminderCardParts): ReminderBook {
  const told = async (change: ReminderChange): Promise<void> => {
    try {
      await parts.changed(change);
    } catch {
      parts.log?.("todos.card_failed", { change: change.change });
    }
  };
  const changeOf = book.change?.bind(book);
  return {
    ...book,
    ...(changeOf === undefined
      ? {}
      : {
          change: async (id, draft) => {
            const changed = await changeOf(id, draft);
            if (changed.ok && changed.already !== true) {
              const lines = await book.list();
              const kept = lines === "unavailable" ? undefined : lines.find((line) => line.id === id);
              await told({ change: "set", line: kept ?? { id, at: changed.at, zone: draft.zone, text: draft.text } });
            }
            return changed;
          },
        }),
    add: async (draft) => {
      const added = await book.add(draft);
      if (added.ok && added.already !== true) {
        const lines = await book.list();
        const kept = lines === "unavailable" ? undefined : lines.find((line) => line.id === added.id);
        await told({ change: "set", line: kept ?? { id: added.id, at: added.at, zone: draft.zone, text: draft.text } });
      }
      return added;
    },
    cancel: async (id) => {
      const lines = await book.list();
      const was = lines === "unavailable" ? undefined : lines.find((line) => line.id === id);
      const ended = await book.cancel(id);
      if (ended === "cancelled" && was !== undefined) {
        await told({ change: "cancelled", line: was });
      }
      return ended;
    },
  };
}
