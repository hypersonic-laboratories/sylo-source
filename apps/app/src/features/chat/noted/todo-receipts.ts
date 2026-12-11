/**
 * A signed-in build's cards for the person's to-dos and reminders: what your Sylo's commands in a turn saved, shown under that turn's reply as
 * "Added to To Do · Buy oat milk" (client protocol, rule 1011). The server writes the card when the change commits, from the list as
 * it then stands, so the reply's own words never have to say what was saved or how many are left. The card is the `receipt` frame of kind `todo`
 * or `reminder`, told live under the reply and again in a sync; this file holds the ones heard, and places each under its turn's reply by the turn's
 * name, or after the person's message when the turn wrote nothing. A card with no reply of its turn held stands by the server's clock (the time it was made),
 * never at the foot of the chat: a relaunch, a sync that tells the old cards again or more replies after never move it.
 *
 *   const receipts = new LiveTodoReceipts();         // ./todo-receipts-link makes the app's one
 *   receipts.link(chat);                             // for as long as that chat is the session's
 *   receipts.place(chat.getSnapshot())               // where each shows: the chat's mirror asks as it draws (../link.ts)
 *
 * WHAT IT HOLDS
 * Each card's kind, change, target, the words and count the frame carried, the turn, thread and message it names, and how the item stood when it was
 * last told. In memory, for as long as the chat is linked. A card told live and the same card told again in a sync (same store, kind, target,
 * change and turn) are one card; a sync only moves its standing. A card whose item has changed since says so and shows what it had.
 */
import type { ReceiptFrame } from "@sylo/protocol/client/frames";
import type { ListedReminder, ReminderRepeat } from "@sylo/protocol/client/reminders";
import { reminderShownSchema, type TodoCardRow, todoItemShownSchema, todoListShownSchema } from "@sylo/protocol/client/todo-receipts";
import { type HeldMessage, replyOf } from "@sylo/protocol/client/turns";
import type { ChatSnapshot, ChatStore, ReceiptEvent } from "@/core/chat/store";

import { isOffline } from "../thread-map";

/** What this file needs of the chat: src/core's chat store has it. */
export type TodoReceiptsLink = Pick<ChatStore, "onReceipts" | "subscribe"> & { getSnapshot(): TodoReceiptsSnapshot };

export type TodoReceiptsSnapshot = Pick<ChatSnapshot, "items" | "isOpen" | "isSynced" | "isReplying" | "status">;

export type TodoReceiptChange = "added" | "done" | "undone" | "listed" | "removed" | "set" | "cancelled";

/** One card, as the chat's row carries it. Plain data: two that read the same are the same. */
export type TodoReceiptRow = {
  /** Its name while the app runs. Opaque. */
  id: string;
  kind: "todo" | "reminder";
  /** The item's or the reminder's id on the server, which Undo names (never shown). */
  target: string;
  change: TodoReceiptChange;
  /** How the item stands against the change: `current` as the change left it, `changed` after it was ticked the other way, `gone` once out of the list. */
  standing: "current" | "changed" | "gone";
  /** The item's or the reminder's words, as the card was told them (a replayed card of an item that has changed has the ones this device held). */
  title?: string;
  /** The count of To Do after the change, told live only. */
  count?: number;
  /** For a reminder set: when it first fires and on whose clock. */
  when?: { at: number; zone: string; repeat?: ReminderRepeat; schedule?: ListedReminder["schedule"] };
  /** For the whole list: every row of To Do, in the order Tasks shows them. */
  rows?: readonly TodoCardRow[];
};

/** Where every card shows: under a message of your Sylo's by its key, or on a row of its own after the message it follows. */
export type TodoPlaced = {
  under: ReadonlyMap<string, readonly TodoReceiptRow[]>;
  loose: readonly { id: string; thread: string | null; after: string | null; at: number; receipts: readonly TodoReceiptRow[] }[];
};

export const NO_TODO_RECEIPTS: TodoPlaced = { under: new Map(), loose: [] };

type Home = { kind: "waiting" } | { kind: "under"; key: string } | { kind: "loose"; row: string; after: string | null };
/** `at` is when the server made the change, on its clock: the stable key a card stands by, whenever and however many times it is told. */
type Held = { row: TodoReceiptRow; made: string; turn: string; thread: string | null; seq?: number; at: number; home: Home };

/** The most cards held: a person's conversation goes on, and a card long since scrolled away is no use. */
const MOST = 80;

const CHANGES: Record<"todo" | "reminder", readonly string[]> = {
  todo: ["added", "done", "undone", "listed", "removed"],
  reminder: ["set", "cancelled"],
};

export class LiveTodoReceipts {
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  #chat: TodoReceiptsLink | undefined;
  #unhear: (() => void) | undefined;
  #held: Held[] = [];
  #heardTurns: string[] = [];
  readonly #knownTurns = new Set<string>();
  #count = 0;
  #rows = 0;

  constructor(options: { now?: () => number } = {}) {
    this.#now = options.now ?? Date.now;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  link(chat: TodoReceiptsLink): void {
    if (this.#chat === chat) return;
    this.unlink();
    this.#chat = chat;
    const unhear = chat.onReceipts((event) => this.#heard(event));
    const unwatch = chat.subscribe(() => {
      if (this.#held.some((held) => held.home.kind === "waiting")) this.#tell();
    });
    this.#unhear = () => {
      unhear();
      unwatch();
    };
  }

  /** Lets go of the chat linked, or of `chat` if it is the one, and of every card held. */
  unlink(chat?: TodoReceiptsLink): void {
    if (this.#chat === undefined || (chat !== undefined && chat !== this.#chat)) return;
    this.#unhear?.();
    this.#unhear = undefined;
    this.#chat = undefined;
    this.#held = [];
    this.#heardTurns = [];
    this.#knownTurns.clear();
    this.#tell();
  }

  isLinkedTo(chat: unknown): boolean {
    return this.#chat !== undefined && this.#chat === chat;
  }

  /** The to-do `target` is off the list, as this device took it off: the cards that added it stand as an item gone, with no Undo. */
  gone(target: string): void {
    let moved = false;
    for (const held of this.#held) {
      if (held.row.kind === "todo" && held.row.target === target && held.row.standing === "current") {
        held.row = { ...held.row, standing: "gone" };
        moved = true;
      }
    }
    if (moved) this.#tell();
  }

  /** Places the cards against the chat as `snapshot` shows it, and gives each by where it shows. */
  place(snapshot: TodoReceiptsSnapshot): TodoPlaced {
    if (this.#held.length === 0) return NO_TODO_RECEIPTS;
    const messages: HeldMessage[] = [];
    const keys = new Set<string>();
    // the messages by their number and thread: a turn that wrote nothing stands after the message it answered
    const numbered = new Map<string, string>();
    const oldest = new Map<string, number>();
    for (const item of snapshot.items) {
      if (item.kind === "gap") continue;
      if (item.kind === "sylo" && item.turn !== undefined) this.#hearTurn(item.turn);
      if (item.seq !== undefined) {
        const room = item.thread ?? "";
        numbered.set(`${room}\n${item.seq}`, item.key);
        oldest.set(room, Math.min(oldest.get(room) ?? item.seq, item.seq));
      }
      const thread = item.thread === undefined ? {} : { thread: item.thread };
      const writing = item.kind === "sylo" && item.isStreaming;
      const placed = item.kind === "sylo" ? !writing : item.status === "sent";
      if (!placed && !writing) continue;
      keys.add(item.key);
      messages.push(
        item.kind === "person"
          ? { id: item.key, from: "person", whole: true, ...thread }
          : {
              id: item.key,
              from: "sylo",
              whole: !writing,
              ...thread,
              ...(item.turn === undefined ? {} : { turn: item.turn }),
              ...(item.runId === undefined ? {} : { runId: item.runId }),
            },
      );
    }
    const isOver = (snapshot.isOpen && snapshot.isSynced && !snapshot.isReplying) || isOffline(snapshot);
    const earlier = snapshot.items.some((item) => item.kind === "gap");
    for (const held of this.#held) {
      if (held.home.kind === "under" && !keys.has(held.home.key)) held.home = { kind: "waiting" };
      if (held.home.kind === "under") {
        // a turn can write more after its first reply (a task's card and final reply carry the same turn): the card stands under the turn's
        // last reply as it stands now, which is where a reload puts it. Nothing to say yet (the turn waits) leaves it where it is.
        const reply = replyOf(held.thread === null ? { turn: held.turn } : { turn: held.turn, thread: held.thread }, messages, this.#heardTurns, isOver);
        if (reply.place === "under") held.home = { kind: "under", key: reply.id };
        continue;
      }
      // no turn is heard in order here: a turn still running keeps its card waiting, a finished one's stands under its reply or after the message it answered
      const where = replyOf(held.thread === null ? { turn: held.turn } : { turn: held.turn, thread: held.thread }, messages, this.#heardTurns, isOver);
      if (where.place === "under") {
        held.home = { kind: "under", key: where.id };
        continue;
      }
      // a card on a row of its own is placed again at every look, by what is held now: it never keeps a place chosen while the chat was only partly here
      if (held.home.kind !== "loose" && where.place !== "alone") continue;
      const after = anchorOf(held, snapshot.items, numbered, oldest, earlier);
      if (after === undefined) {
        // nothing held to stand beside yet (the message it follows is older than what is here): it waits, and shows once that part of the chat is here
        held.home = { kind: "waiting" };
        continue;
      }
      held.home = { kind: "loose", row: held.home.kind === "loose" ? held.home.row : `todoed:${++this.#rows}`, after };
    }
    const under = new Map<string, TodoReceiptRow[]>();
    const loose = new Map<string, TodoPlaced["loose"][number] & { receipts: TodoReceiptRow[] }>();
    for (const held of this.#held) {
      if (held.home.kind === "under") under.set(held.home.key, [...(under.get(held.home.key) ?? []), held.row]);
      else if (held.home.kind === "loose") {
        const row = loose.get(held.home.row) ?? { id: held.home.row, thread: held.thread, after: held.home.after, at: held.at, receipts: [] };
        row.receipts.push(held.row);
        loose.set(held.home.row, row);
      }
    }
    return { under, loose: [...loose.values()] };
  }

  /** A card told live or again in a sync; one of a kind this build does not know, or a frame that does not read, is passed over. */
  #heard({ receipt, store }: ReceiptEvent): void {
    if (receipt.kind !== "todo" && receipt.kind !== "reminder") return;
    if (!CHANGES[receipt.kind].includes(receipt.change)) return;
    const made = `${store ?? ""}\n${receipt.kind}\n${receipt.target}\n${receipt.change}\n${receipt.turn}`;
    const known = this.#held.find((held) => held.made === made);
    if (known !== undefined) {
      // the same change told again: the item may have been ticked, or gone, since, and the list's card is told again as the turn's changes move it (the newest stands)
      const again = receipt.shown === undefined ? undefined : rowOf(receipt, known.row.id);
      const next = again === undefined ? { ...known.row, standing: receipt.standing } : again;
      if (!sameRow(known.row, next)) {
        known.row = next;
        this.#tell();
      }
      return;
    }
    const row = rowOf(receipt, `todoed-${++this.#count}`);
    if (row === undefined) return;
    this.#held.push({
      row,
      made,
      turn: receipt.turn,
      thread: receipt.thread ?? null,
      ...(receipt.seq === undefined ? {} : { seq: receipt.seq }),
      at: Number.isFinite(receipt.at) ? receipt.at : this.#now(),
      home: { kind: "waiting" },
    });
    if (this.#held.length > MOST) this.#held = this.#held.slice(-MOST);
    this.#tell();
  }

  #hearTurn(turn: string): void {
    if (this.#knownTurns.has(turn)) return;
    this.#knownTurns.add(turn);
    this.#heardTurns.push(turn);
  }

  #tell(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}

/**
 * The row a card on a row of its own stands after: the message it answered (by its `seq`), else the last message of its thread made at or before the
 * time the card was, read on the server's clock. Never "the last message there is": a card told again in a sync, for a turn this device holds no reply
 * of, would then stand at the foot of the chat under every later reply. `null` is the top of the thread; undefined is no place yet (the message it
 * follows is older than what this device holds).
 */
function anchorOf(
  held: Held,
  items: TodoReceiptsSnapshot["items"],
  numbered: ReadonlyMap<string, string>,
  oldest: ReadonlyMap<string, number>,
  earlier: boolean,
): string | null | undefined {
  const room = held.thread ?? "";
  if (held.seq !== undefined) {
    const answered = numbered.get(`${room}\n${held.seq}`);
    if (answered !== undefined) return answered;
    if (held.seq < (oldest.get(room) ?? 0)) return undefined;
  }
  let after: string | null = null;
  for (const item of items) {
    if (item.kind === "gap" || (item.thread ?? "") !== room) continue;
    if (item.kind === "sylo" ? item.isStreaming : item.status !== "sent") continue;
    if (item.at === undefined) continue;
    if (item.at > held.at) break;
    after = item.key;
  }
  return after === null && earlier ? undefined : after;
}

/** The card as the chat's row carries it; undefined for words the card may not show (it is passed over rather than drawn wrong). */
function rowOf(receipt: ReceiptFrame, id: string): TodoReceiptRow | undefined {
  const base = {
    id,
    kind: receipt.kind as "todo" | "reminder",
    target: receipt.target,
    change: receipt.change as TodoReceiptChange,
    standing: receipt.standing,
  };
  if (receipt.shown === undefined) return base;
  if (receipt.change === "listed") {
    const list = todoListShownSchema.safeParse(receipt.shown);
    return list.success ? { ...base, count: list.data.count, rows: list.data.rows } : undefined;
  }
  if (receipt.kind === "todo") {
    const item = todoItemShownSchema.safeParse(receipt.shown);
    return item.success ? { ...base, title: item.data.title, ...(item.data.count === undefined ? {} : { count: item.data.count }) } : undefined;
  }
  const reminder = reminderShownSchema.safeParse(receipt.shown);
  if (!reminder.success) return undefined;
  const { title, at, zone, repeat, schedule, count } = reminder.data;
  return {
    ...base,
    title,
    ...(count === undefined ? {} : { count }),
    ...(at === undefined || zone === undefined
      ? {}
      : { when: { at, zone, ...(repeat === undefined ? {} : { repeat }), ...(schedule === undefined ? {} : { schedule }) } }),
  };
}

/** Whether two cards read the same: what they say, and how the item stands against it. */
function sameRow(a: TodoReceiptRow, b: TodoReceiptRow): boolean {
  return JSON.stringify({ ...a, id: "" }) === JSON.stringify({ ...b, id: "" });
}
