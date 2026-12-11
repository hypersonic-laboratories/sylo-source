/**
 * A signed-in build's to-do list: the person's list as their Sylo keeps it, read over the chat's own connection (client protocol, rules 347 to
 * 358), and the ticks and moves this device makes on it. Your Sylo seeds and completes the list from what is true (a connected account, a chosen
 * autonomy level, a claim of the recovery words); this file shows what it said and carries this device's own ops back.
 *
 *   const live = new LiveTodos({ newId, now });
 *   live.link(chat);                                  // for as long as that chat is the session's
 *   live.set(todoId, true, "hand");                   // shown at once, taken back if your Sylo refuses it
 *   live.order(["t:t-abcdefghij", "r:morning"]);
 *   live.remove(todoId);                              // Undo on the capsule that added it: a silent op, no message (capability `task_card_ops`)
 *   live.rename(todoId, "My morning note");           // the person's own name for it; undefined takes it back (client protocol 1.46)
 *
 * WHAT IT SHOWS
 * - Nothing (`null`, the list is unavailable, never empty) until the first `todos` frame lands. A Sylo older than the list never sends one.
 * - The list as last said, with this device's ops that your Sylo has not answered laid over it in the order made: a tick shows at once, and a
 *   refused one simply stops being laid over, so the list is what your Sylo says again.
 *
 * WHAT IT SENDS
 * - One op at a time, in the order made, so a tick and its undo can't pass each other. An op your Sylo answers `busy` or `no_keys` is sent again
 *   under the same id after a wait that doubles; one the connection dropped (`offline`) is sent again as the next connection opens. Your Sylo
 *   does an op once however often it is sent.
 * - Any other refusal (`unknown`, `unavailable`, `refused`) settles the op: it is taken back and not sent again.
 *
 * Linking and unlinking let go of everything held, so one account's list never shows under another's session. Ids are content (they say what the
 * person did): nothing here logs them.
 */
import type { ChatSnapshot, ChatStore, TodosEvent } from "@/core/chat/store";

import { renameTodo, setTodo, type TodoList } from "./todos";

/** `list` as it stands once `id` and the items under it are off it. */
function withoutTodo(list: TodoList, id: string): TodoList {
  const gone = (item: { readonly id: string; readonly parent?: string }) => item.id === id || item.parent === id;
  return { ...list, items: list.items.filter((item) => !gone(item)), order: list.order.filter((key) => key !== `t:${id}`) };
}

/** What this file needs of the chat: src/core's chat store has it. */
export type TodosLink = Pick<
  ChatStore,
  "takesTodos" | "takesTodoNames" | "takesTaskCardOps" | "todos" | "setTodo" | "orderTodos" | "renameTodo" | "removeTodo" | "onTodos" | "subscribe"
> & {
  getSnapshot(): Pick<ChatSnapshot, "isOpen">;
};

export type LiveTodosOptions = {
  /** A fresh random id for each op. */
  newId: () => string;
  /** The time a tick shows as done at, in milliseconds (the shown list's own until your Sylo's comes). */
  now: () => number;
  /** Told of a to-do this device took off the list once your Sylo has: the capsule that added it stops offering Undo. */
  removed?: (id: string) => void;
  /** Timers, for the tests. */
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
};

/** The first wait before an op your Sylo answered `busy` or `no_keys` is sent again; it doubles each time, up to `RETRY_MAX_MS`. */
export const RETRY_MS = 5_000;
export const RETRY_MAX_MS = 60_000;
/** Refusals that pass: the op is sent again. Any other refusal settles it. */
const PASSING = new Set(["busy", "no_keys"]);

type Op =
  | { readonly kind: "set"; readonly opId: string; readonly id: string; readonly done: boolean; readonly via: "hand" | "chat"; readonly at: number }
  | { readonly kind: "order"; readonly opId: string; readonly keys: readonly string[] }
  | { readonly kind: "rename"; readonly opId: string; readonly id: string; readonly name: string | undefined }
  | { readonly kind: "remove"; readonly opId: string; readonly id: string };

export class LiveTodos {
  readonly #o: LiveTodosOptions;
  readonly #listeners = new Set<() => void>();
  #chat: TodosLink | undefined;
  #stops: (() => void)[] = [];
  /** The latest `todos` read under this link, kept while the connection comes back. */
  #frame: NonNullable<TodosLink["todos"]> | undefined;
  /** This device's ops your Sylo has not settled, in the order made; the first is the one on its way. */
  #ops: Op[] = [];
  #inFlight: string | undefined;
  #list: TodoList | null = null;
  /** The list this device kept from the last launch (core/cache): shown until your Sylo's own lands, and never once it has. */
  #seed: TodoList | null = null;
  #timer: unknown;
  #tries = 0;

  constructor(options: LiveTodosOptions) {
    this.#o = options;
  }

  /** The list as it shows now, or null where there is none to show. */
  read = (): TodoList | null => this.#list;

  subscribe = (onChange: () => void): (() => void) => {
    this.#listeners.add(onChange);
    return () => {
      this.#listeners.delete(onChange);
    };
  };

  /**
   * Shows `list` (what this device kept of the last launch) until your Sylo's own lands, when there is none yet: a tick on it shows at once and is
   * sent once a connection takes it. A list your Sylo has said is not given way to.
   */
  seed(list: TodoList): void {
    if (this.#frame !== undefined || this.#seed !== null) return;
    this.#seed = list;
    this.#rebuild();
  }

  /** Whether what shows is the kept list, not yet your Sylo's own. */
  isSeed = (): boolean => this.#frame === undefined && this.#seed !== null;

  /** Reads `chat`'s list, and sends this device's ops over it, until `unlink`. Lets go of everything held before. */
  link(chat: TodosLink): void {
    // a tick made on the kept list before the first link is still to be sent; a later link lets go of the last chat's ops with the rest
    const waiting = this.#chat === undefined ? this.#ops : [];
    this.#letGo();
    this.#ops = waiting;
    this.#chat = chat;
    this.#stops = [chat.subscribe(() => this.#check()), chat.onTodos((event) => this.#heard(event))];
    this.#read();
    this.#check();
  }

  unlink(chat: TodosLink): void {
    if (this.#chat !== chat) return;
    this.#letGo();
    this.#seed = null;
    this.#rebuild();
  }

  /**
   * The to-do `id` done or not, as the person's hand or a message they sent did it. Shown at once; false where there is no list to change.
   * One op, whatever it moves: your Sylo ticks a parent's subtasks with it and reopens a parent with its subtask (rule 352), as `setTodo` shows.
   */
  set = (id: string, done: boolean, via: "hand" | "chat"): boolean => {
    const at = this.#o.now();
    const list = this.#list;
    if (!list || !setTodo(list, id, done, via, at)?.changed) return false;
    this.#ops.push({ kind: "set", opId: this.#o.newId(), id, done, via, at });
    this.#rebuild();
    this.#flush();
    return true;
  };

  /** The To Do section's whole top-level order. Shown at once. */
  order = (keys: readonly string[]): boolean => {
    if (!this.#list) return false;
    this.#ops.push({ kind: "order", opId: this.#o.newId(), keys });
    this.#rebuild();
    this.#flush();
    return true;
  };

  /** Whether your Sylo, on this connection, keeps the person's own names for to-dos (it is of the minor that brought them). */
  canRename = (): boolean => this.#chat?.takesTodoNames === true;

  /**
   * The to-do `id` given the person's own name (`undefined` takes it back). Shown at once, taken back if your Sylo refuses it; false where there
   * is no list to change, the to-do isn't in it, or this connection can't keep names.
   */
  rename = (id: string, name: string | undefined): boolean => {
    if (!this.canRename() || !this.#list || !renameTodo(this.#list, id, name)?.changed) return false;
    this.#ops.push({ kind: "rename", opId: this.#o.newId(), id, name });
    this.#rebuild();
    this.#flush();
    return true;
  };

  /** Whether your Sylo, on this connection, takes a to-do off the list when told to, with no message (capability `task_card_ops`). */
  canRemove = (): boolean => this.#chat?.takesTaskCardOps === true;

  /**
   * The to-do `id` taken off the list, as Undo on the capsule that added it asks: shown at once, taken back if your Sylo refuses it, and no message sent.
   * False where this connection can't do it.
   */
  remove = (id: string): boolean => {
    if (!this.canRemove()) return false;
    this.#ops.push({ kind: "remove", opId: this.#o.newId(), id });
    this.#rebuild();
    this.#flush();
    return true;
  };

  #letGo(): void {
    for (const stop of this.#stops) stop();
    this.#stops = [];
    this.#chat = undefined;
    this.#frame = undefined;
    this.#ops = [];
    this.#inFlight = undefined;
    this.#stopTimer();
    this.#tries = 0;
  }

  /** What the connection says now: an older Sylo keeps no list; a connection that takes ops is where the waiting ones go. */
  #check(): void {
    const chat = this.#chat;
    if (!chat) return;
    if (chat.getSnapshot().isOpen && !chat.takesTodos) {
      this.#ops = [];
      this.#inFlight = undefined;
      if (this.#frame !== undefined || this.#seed !== null) {
        this.#frame = undefined;
        this.#seed = null;
        this.#rebuild();
      }
      return;
    }
    this.#flush();
  }

  /** Sends the first op waiting, when none is on its way, where the connection takes it (and no wait after a passing refusal is running). */
  #flush(): void {
    const chat = this.#chat;
    const op = this.#ops[0];
    if (!chat?.takesTodos || !op || this.#inFlight !== undefined || this.#timer !== undefined) return;
    this.#inFlight = op.opId;
    const sent =
      op.kind === "set"
        ? chat.setTodo(op.opId, op.id, op.done, op.via)
        : op.kind === "order"
          ? chat.orderTodos(op.opId, op.keys)
          : op.kind === "remove"
            ? chat.removeTodo(op.opId, op.id)
            : chat.renameTodo(op.opId, op.id, op.name);
    if (!sent) this.#settle(op);
  }

  #heard(event: TodosEvent): void {
    if (event.kind === "todos") {
      this.#read();
      return;
    }
    const op = this.#ops.find((each) => each.opId === event.opId);
    if (!op || this.#inFlight !== op.opId) return;
    this.#inFlight = undefined;
    if (event.outcome === "done") {
      this.#tries = 0;
      if (op.kind === "remove") this.#o.removed?.(op.id);
      this.#settle(op);
    } else if (event.outcome === "offline") {
      // sent again as the next connection opens (#check)
    } else if (event.outcome === "unsupported") {
      this.#ops = [];
      this.#rebuild();
    } else if (event.code !== undefined && PASSING.has(event.code)) {
      this.#retryLater();
    } else {
      this.#settle(op);
    }
  }

  /** An op your Sylo answered, or one that could not be made: it stops being laid over the list, and the next goes. */
  #settle(op: Op): void {
    this.#ops = this.#ops.filter((each) => each !== op);
    if (this.#inFlight === op.opId) this.#inFlight = undefined;
    this.#rebuild();
    this.#flush();
  }

  #retryLater(): void {
    if (this.#timer !== undefined) return;
    const wait = Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** this.#tries);
    this.#tries += 1;
    const set = this.#o.setTimer ?? ((run, ms) => setTimeout(run, ms));
    this.#timer = set(() => {
      this.#timer = undefined;
      this.#flush();
    }, wait);
  }

  #stopTimer(): void {
    if (this.#timer === undefined) return;
    (this.#o.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)))(this.#timer);
    this.#timer = undefined;
  }

  /** The chat's latest `todos`: kept in place of the last. A closed connection keeps the last. */
  #read(): void {
    const frame = this.#chat?.todos;
    if (frame === undefined) return;
    this.#frame = frame;
    this.#seed = null;
    this.#rebuild();
  }

  /** The list your Sylo last said, with the ops it has not settled laid over it in order. */
  #rebuild(): void {
    const frame = this.#frame;
    let list: TodoList | null = frame ? { items: frame.items, order: frame.order, offered: frame.offered } : this.#seed;
    if (list) {
      for (const op of this.#ops) {
        if (op.kind === "order") list = { ...list, order: op.keys };
        else if (op.kind === "rename") list = renameTodo(list, op.id, op.name)?.list ?? list;
        else if (op.kind === "remove") list = withoutTodo(list, op.id);
        else list = setTodo(list, op.id, op.done, op.via, op.at)?.list ?? list;
      }
    }
    this.#list = list;
    for (const listener of this.#listeners) listener();
  }
}
