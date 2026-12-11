// The person's to-do list as a turn's commands reach it (`sylo todo`; commands spec, rules 192 and 193). The model reads the whole of their To Do as their
// Tasks shows it (reminders, items and the app's own first steps by name) and writes only items: a first step is the person's to tick.
import type { TodoBook } from "@sylo/cli/context";
import type { ToDo } from "@sylo/protocol/client/to-do";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import type { Log } from "../log.ts";
import type { RefusalWhy } from "../reminders.ts";
import type { CardItem } from "../todo-cards.ts";
import type { Todos } from "../todos.ts";

/** What a turn's command changed or showed on the list, for the card the server puts under the reply (client protocol, rule 1011). */
export type TodoChange =
  | { readonly change: "added" | "done" | "undone" | "removed"; readonly item: CardItem }
  | { readonly change: "listed"; readonly read: ToDo };

export interface TodoBookParts {
  /** Told which check refused a write, as the write is refused: the host keeps it for the log of that command (`why`). Never changes what is refused. */
  readonly refused?: (why: RefusalWhy) => void;
  /** Which of `owner`, `swept`, `skill` or `follow_up` is the reason the work is not the person's own for a write (`owner` when absent). */
  readonly notOwner?: () => RefusalWhy;
  readonly todos: Pick<Todos, "addTitled" | "standing" | "toDo" | "tick" | "remove" | "removed">;
  /** Where an item this work adds came from (client protocol, rule 1030): read as the item is written, never from a command. */
  readonly source: () => WorkSource;
  /** Whether the turn is the person's own and live: the host says, never the model. */
  readonly ownersTurn: () => boolean;
  /**
   * Told after a write is kept (an item added, ticked off or put back) and when the whole list is read for the person: the host puts the card under the reply.
   * It never fails the change: a card that cannot be told is the host's to count.
   */
  readonly changed?: (change: TodoChange) => Promise<void>;
  /**
   * Refuses every removal (and a tick outside the person's own turn) of this writer. Lab no longer sets it (the model removes and ticks there); kept for a writer that must never take an item off.
   * Absent: the writer removes as before.
   */
  readonly codeRemoves?: () => boolean;
  /** Content-free: what a change from the chat ended as, so a refusal the person is told of can be read back (never a title or an id). */
  readonly log?: Log;
}

/** What a task the person's own message started needs for its list (`taskTodoBook`). */
export interface TaskTodoParts {
  readonly refused?: TodoBookParts["refused"];
  readonly notOwner?: TodoBookParts["notOwner"];
  readonly todos: TodoBookParts["todos"];
  readonly source: () => WorkSource;
  /** Told after an item is added, as a turn's book is: the host puts the card under the reply of the turn that started the task. */
  readonly changed?: TodoBookParts["changed"];
  readonly log?: Log;
}

/** The to-do book of a task: every task has the list as a turn has it, and adds, ticks and removes on the model's own decision. */
export function taskTodoBook(parts: TaskTodoParts): TodoBook {
  return todoBook({
    todos: parts.todos,
    source: parts.source,
    // Never the person's own live turn: the one change a task makes is the add its starting words asked for.
    ownersTurn: () => false,
    ...(parts.changed === undefined ? {} : { changed: parts.changed }),
    ...(parts.log === undefined ? {} : { log: parts.log }),
    ...(parts.refused === undefined ? {} : { refused: parts.refused }),
    ...(parts.notOwner === undefined ? {} : { notOwner: parts.notOwner }),
  });
}

/** One turn's book: the model's own add, tick and remove go, whichever turn, follow-up or task it is in; the list's own answers ("already on your list", full, unavailable) stay. */
export function todoBook(parts: TodoBookParts): TodoBook {
  let listed = false;
  const told = async (change: TodoChange): Promise<void> => {
    try {
      await parts.changed?.(change);
    } catch {
      parts.log?.("todos.card_failed", { change: change.change });
    }
  };
  const addEnded = (outcome: string): void => parts.log?.("todos.chat_add", { outcome });
  return {
    add: async (title, from) => {
      let made: CardItem | undefined;
      const result = await parts.todos.addTitled(title, from ?? parts.source(), (item) => {
        made = item;
      });
      addEnded(result);
      if (result === "added" && made !== undefined) {
        await told({ change: "added", item: made });
      }
      return result;
    },
    toDo: (reminders) => parts.todos.toDo(reminders),
    listed: async (read) => {
      // one card for the list in a turn, however many times the model reads it, and only in a turn the person started
      if (!listed && parts.ownersTurn()) {
        listed = true;
        await told({ change: "listed", read });
      }
      return listed;
    },
    removed: () => parts.todos.removed(),
    remove: async (id) => {
      if (parts.codeRemoves?.() === true) {
        parts.refused?.("code");
        parts.log?.("todos.chat_remove", { outcome: "not_allowed", why: "code_removes" });
        return "not_allowed";
      }
      let made: CardItem | undefined;
      const found = await parts.todos.remove(id, {
        checked: async () => true,
        committed: (item) => {
          made = item;
        },
      });
      parts.log?.("todos.chat_remove", { outcome: found });
      if (found === "done" && made !== undefined) {
        await told({ change: "removed", item: made });
      }
      return found;
    },
    tick: async (id, done) => {
      if (parts.codeRemoves?.() === true && !parts.ownersTurn()) {
        parts.refused?.("code");
        parts.log?.("todos.chat_tick", { done, outcome: "not_allowed", why: "code_changes" });
        return "not_allowed";
      }
      let made: CardItem | undefined;
      const found = await parts.todos.tick(id, done, {
        checked: async () => true,
        committed: (item) => {
          made = item;
        },
      });
      parts.log?.("todos.chat_tick", { done, outcome: found });
      if (found === "done" && made !== undefined) {
        await told({ change: done ? "done" : "undone", item: made });
      }
      return found;
    },
  };
}
