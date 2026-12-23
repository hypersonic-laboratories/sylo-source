// The person's to-do list on the wire (client protocol, rules 347 to 358): the `todos` frame, in the sync of every connection of minor 27 or
// more and to every such connection after each change of the list; and the one op a device sends, `todo_op`, answered `todo_result` on its
// own connection. What seeds and completes the list is the desk's in todos.ts; how it is kept is todo-list.ts's.
//
// Every op sets a state: a tick is a set and never a toggle, an order replaces the whole of it, a rename sets the person's name for an item or
// takes it back, so none is done twice however often it is sent and the server remembers no op. They count against the minute's ops the notes', pages' and stickers' ops count against (rule 150).
// An id and a name are content: what is logged of an op is its kind, outcome and code, and nothing else.
//
// The ops run in the object's one order of changes, as the frame that carried them does: each reads the list and writes it in one step.

import type { Speech } from "@sylo/protocol/client/caps";
import { encodeServerFrame, OWN_SPEECH } from "@sylo/protocol/client/codec";
import { PROTOCOL_MINOR, type ServerFrame, type TodoCode, type TodoItem, type TodoOpFrame, type TodosFrame } from "@sylo/protocol/client/frames";
import { deriveParents, MAX_TODO_ORDER, setTodoName, setTodoState } from "@sylo/protocol/client/todos";
import { type Log, logEvent } from "./log.ts";
import type { Allowance } from "./notes.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { isRemoved, type KeptTodo, type TodoList, type TodoStore, withoutRemoved } from "./todo-list.ts";
import { offeredStarters, type TodoSources, type Todos } from "./todos.ts";

/** The `todos` frame for `list` (rule 350): every item in the order added, the order, and the starter ids this server offers. */
export function todosFrame(list: TodoList, offered: readonly string[]): TodosFrame {
  const frame = frameOf(list, offered, true);
  // A list that has grown (items from chat, an order of many keys) after names were given can pass the frame's size (rule 6) with them; the
  // frame then goes without the names, which always fits, so a connection's sync never fails for them (rule 612).
  return fits(frame) ? frame : frameOf(list, offered, false);
}

function frameOf(whole: TodoList, offered: readonly string[], named: boolean): TodosFrame {
  // an item the chat took off the list is kept sealed and never sent (todo-list.ts)
  const list = withoutRemoved(whole);
  return {
    type: "todos",
    items: list.items.map(({ rest: _rest, reopenedAt: _reopenedAt, removedAt: _removedAt, name, ...item }) =>
      named && name !== undefined ? { ...item, name } : item,
    ),
    order: [...list.order],
    offered: offered.slice(0, 64),
  };
}

function fits(frame: TodosFrame): boolean {
  // Measured as the speech with the most to carry reads it: the ids of contacts' records are left out for every other, so a frame that fits this one fits all.
  const fullest: Speech = { minor: PROTOCOL_MINOR, caps: new Set([...OWN_SPEECH.caps, "requests"]) };
  try {
    encodeServerFrame(frame, fullest);
    return true;
  } catch {
    return false;
  }
}

/**
 * A tick, a put-back or a rename the person made on a device, for the one item the frame names (not the children moved with it, not a parent derived from them):
 * what the Journal writes when it lands (docs/architecture/journal.md, "What stays live"). `before` and `after` are the item as the write found it and left it.
 */
export interface TodoHandChange {
  readonly act: "done" | "undone" | "renamed";
  readonly before: TodoItem;
  readonly after: TodoItem;
  readonly at: number;
}

export interface TodoWireHost {
  /** The person's list. */
  readonly todos: TodoStore;
  /** The desk that writes it, whose one write path an op shares with a fact. */
  readonly desk: Pick<Todos, "change">;
  /** What this server has, which says which starters it offers. */
  readonly sources: TodoSources;
  readonly now: () => number;
  /** Whether the list can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** The minute's ops for the person, the notes', the pages' and the stickers' included (rule 150). */
  readonly ops: Allowance;
  /** Sends a frame to every connection that had its sync, each as its minor reads it: one below minor 27 gets none of the list's. */
  readonly broadcast: (frame: ServerFrame) => void;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /**
   * Told of each tick, put-back or rename of an item that landed, after the write and never in the way of it: a throw is for `failed` and changes nothing the
   * device is answered. Not told of an order, of an item the frame did not name, or of a starter (the onboarding steps are not the person's life).
   */
  readonly handChanged?: (change: TodoHandChange) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  /** Something failed that the person can't see, for the error tracker: never an id. */
  readonly failed: (error: unknown) => void;
  readonly log?: Log;
}

/** What a tick or a rename did to the item it named, or none when the item came out as it went in (a parent derived from it, a name set again). */
function handAct(op: "set" | "rename", before: TodoItem, after: TodoItem): TodoHandChange["act"] | undefined {
  if (op === "set") {
    if (before.state === after.state) {
      return undefined;
    }
    return after.state === "done" ? "done" : "undone";
  }
  return (before.name ?? before.title) === (after.name ?? after.title) ? undefined : "renamed";
}

/** The list's frames and ops, for the person's connections. */
export class TodoWire {
  readonly #host: TodoWireHost;
  readonly #log: Log;
  readonly #offered: readonly string[];
  /** The `todos` last told every connection, as text: a change of the list that changes nothing of it tells nothing. */
  #told: string | undefined;

  constructor(host: TodoWireHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#offered = offeredStarters(host.sources);
  }

  /**
   * The `todos` of a sync (rule 350): none while the list can't be read (rule 357) or the keys went as it was read, and the connection then
   * goes on without it, which a client shows as the list unavailable. A list before anything is kept is an empty one, which still says what
   * this server offers; the seed follows as soon as keys are held.
   */
  async syncFrame(): Promise<TodosFrame | undefined> {
    try {
      const read = await this.#host.todos.get();
      if (read.state === "unavailable") {
        return undefined;
      }
      return todosFrame(read.state === "set" ? read.list : { version: 0, catalog: 0, items: [], order: [], rest: {} }, this.#offered);
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return undefined;
      }
      throw error;
    }
  }

  /** The list changed (a seed, a completion, an op, a list read back): every connection is told it, unless nothing they're told of changed. */
  told(list: TodoList): void {
    const frame = todosFrame(list, this.#offered);
    const text = JSON.stringify(frame);
    if (text === this.#told) {
      return;
    }
    this.#told = text;
    this.#host.broadcast(frame);
  }

  /** The keys went: what connections were told is no longer known to be what the next session reads, so the next change tells them again. */
  forget(): void {
    this.#told = undefined;
  }

  /** Tells every connection the list as it is now, unless it is what they were told: after a history read back may have brought another. */
  async tell(): Promise<void> {
    const frame = await this.syncFrame();
    const text = frame === undefined ? undefined : JSON.stringify(frame);
    if (frame !== undefined && text !== this.#told) {
      this.#told = text;
      this.#host.broadcast(frame);
    }
  }

  /**
   * A device ticks an item, puts the To Do section in a new order or renames an item (rules 352 and 612): answered on its connection alone, after the `todos` that tells
   * every connection of the change. Checked in rule 353's order and answered with the first code that holds; done again, it changes nothing
   * and is answered `done`.
   */
  async op(socket: WebSocket, frame: TodoOpFrame): Promise<void> {
    let code: TodoCode | undefined;
    if (!this.#host.ready()) {
      code = "no_keys";
    } else if (!this.#host.ops.take(this.#host.now())) {
      code = "busy";
    } else {
      try {
        code = await this.#carryOut(frame);
      } catch (error) {
        if (error instanceof SealedStoreLocked) {
          code = "no_keys";
        } else {
          this.#host.failed(error);
          code = "refused";
        }
      }
    }
    this.#log("todos.op", { op: frame.op, outcome: code === undefined ? "done" : "refused", ...(code === undefined ? {} : { code }) });
    this.#host.sendTo(socket, { type: "todo_result", opId: frame.opId, ...(code === undefined ? { outcome: "done" } : { outcome: "refused", code }) });
    // After the answer, so the device reads why before it is asked for a session.
    if (code === "no_keys") {
      this.#host.rekey();
    }
  }

  async #carryOut(frame: TodoOpFrame): Promise<TodoCode | undefined> {
    let unknown = false;
    let wide = false;
    // The list as the write found it, for the item a tick or a rename changed (`#handChange`).
    let found: TodoList | undefined;
    const update = await this.#host.desk.change((list) => {
      found = list;
      if (frame.op === "order") {
        return this.#ordered(list, frame.keys ?? []);
      }
      if (frame.op === "remove") {
        return this.#removed(list, frame, () => {
          unknown = true;
        });
      }
      if (frame.op === "rename") {
        return this.#renamed(
          list,
          frame,
          () => {
            unknown = true;
          },
          () => {
            wide = true;
          },
        );
      }
      return this.#set(list, frame, () => {
        unknown = true;
      });
    });
    if (update.outcome === "unavailable") {
      return "unavailable";
    }
    if (unknown) {
      return "unknown";
    }
    if (wide) {
      return "refused";
    }
    if (update.changed) {
      this.told(update.list);
      this.#handChange(frame, found, update.list);
    }
    return undefined;
  }

  // What the Journal is told of a tick or a rename of the one item the frame names, once the write stands and the list is told; nothing here can change the answer.
  #handChange(frame: TodoOpFrame, found: TodoList | undefined, list: TodoList): void {
    if (this.#host.handChanged === undefined || found === undefined || frame.id === undefined || (frame.op !== "set" && frame.op !== "rename")) {
      return;
    }
    try {
      const before = found.items.find((item) => item.id === frame.id);
      const after = list.items.find((item) => item.id === frame.id);
      if (before === undefined || after === undefined || after.starter !== undefined) {
        return;
      }
      const act = handAct(frame.op, before, after);
      if (act !== undefined) {
        this.#host.handChanged({ act, before, after, at: this.#host.now() });
      }
    } catch (error) {
      this.#host.failed(error);
    }
  }

  // The item set to the state asked for, and its parents derived on the same write (rule 352).
  #set(list: TodoList, frame: TodoOpFrame, notFound: () => void): TodoList | undefined {
    if (frame.id === undefined || frame.done === undefined || frame.via === undefined) {
      return undefined;
    }
    const set = setTodoState(list.items, frame.id, frame.done, frame.via, this.#host.now(), this.#offered);
    if (set === undefined) {
      notFound();
      return undefined;
    }
    const derived = deriveParents(set.items, this.#offered, this.#host.now());
    return set.changed || derived !== set.items ? { ...list, items: derived as TodoList["items"] } : undefined;
  }

  // The item the person's own card added, taken off the list as a chat's removal does (`removedAt`: kept sealed, neither told nor counted); nothing changes when it is off already (capability `task_card_ops`).
  #removed(list: TodoList, frame: TodoOpFrame, notFound: () => void): TodoList | undefined {
    const target =
      frame.id === undefined ? undefined : list.items.find((item) => item.id === frame.id && item.title !== undefined && item.starter === undefined);
    if (target === undefined) {
      notFound();
      return undefined;
    }
    if (isRemoved(target)) {
      return undefined;
    }
    const at = this.#host.now();
    return { ...list, items: list.items.map((item): KeptTodo => (item.id === target.id ? { ...item, removedAt: at } : item)) as TodoList["items"] };
  }

  // The item given the person's name, or its name taken back when the frame names none (rules 612 and 614); nothing changes when it already is so.
  #renamed(list: TodoList, frame: TodoOpFrame, notFound: () => void, tooWide: () => void): TodoList | undefined {
    if (frame.id === undefined) {
      return undefined;
    }
    const named = setTodoName(list.items, frame.id, frame.name);
    if (named === undefined) {
      notFound();
      return undefined;
    }
    if (!named.changed) {
      return undefined;
    }
    const next = { ...list, items: named.items as TodoList["items"] };
    // A list whose `todos` would pass the frame's size (rule 6) takes no more names: items of 120 wide characters twice over, a title and a name.
    if (!this.#fits(next)) {
      tooWide();
      return undefined;
    }
    return next;
  }

  #fits(list: TodoList): boolean {
    return fits(frameOf(list, this.#offered, true));
  }

  // The whole of the order replaced with `keys`, dropping the ones that match nothing (rule 351); the last write wins.
  #ordered(list: TodoList, keys: readonly string[]): TodoList | undefined {
    const tops = new Set(list.items.filter((item) => item.parent === undefined).map((item) => `t:${item.id}`));
    const kept = keys.filter((key) => !key.startsWith("t:") || tops.has(key)).slice(0, MAX_TODO_ORDER);
    const same = kept.length === list.order.length && kept.every((key, index) => key === list.order[index]);
    return same ? undefined : { ...list, order: kept };
  }
}
