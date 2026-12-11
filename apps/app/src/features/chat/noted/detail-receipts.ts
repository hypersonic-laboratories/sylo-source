/**
 * A signed-in build's receipts for the person's details: what a command of your Sylo's in a turn of the conversation did to them, shown under
 * that turn's reply as "Saved to Personal Info · Address" (client protocol, rule 835). Your Sylo's words never say a detail was saved: this receipt
 * does, and only once the save has happened, since the server sends it with the list the command changed. This file holds the ones it heard,
 * places each under its turn's reply by the turn's name, as the pages' receipts are (./page-receipts), and holds nothing else: no value (the
 * receipt carries none), and a label only as the list that came with it said it, for a card that names an id by it.
 *
 *   const receipts = new LiveDetailReceipts({ newId });   // ./detail-receipts-link makes the app's one
 *   receipts.link(chat);                                  // for as long as that chat is the session's
 *   receipts.place(chat.getSnapshot())                    // where each shows: the chat's mirror asks as it draws (../link.ts)
 *
 * Sent once and live, never replayed: a device that was away has no card, and finds the detail in Settings, in Personal Info.
 */
import type { BookFor, Detail, DetailReceipt, DetailType } from "@sylo/protocol/client/details";
import { type HeldMessage, replyOf } from "@sylo/protocol/client/turns";
import type { ChatSnapshot, ChatStore } from "@/core/chat/store";

import { isOffline } from "../thread-map";

/** What this file needs of the chat: src/core's chat store has it. */
export type DetailReceiptsLink = Pick<ChatStore, "onJournal" | "subscribe"> & { getSnapshot(): DetailReceiptsSnapshot };

export type DetailReceiptsSnapshot = Pick<ChatSnapshot, "items" | "isOpen" | "isSynced" | "isReplying" | "status">;

/** One receipt, as the chat's row carries it. Plain data: two that read the same are the same. */
export type DetailReceiptRow = {
  readonly id: string;
  readonly change: DetailReceipt["change"];
  readonly type: DetailType;
  /** The detail it is about, which the card opens (a removed one is gone: it opens the list). */
  readonly detail: string;
  /** What the list that came with it called the detail, for an id: "Passport". */
  readonly label?: string;
  /** Whom the detail is for when it is someone they book for (rule 1017), by the name the people that came with it gave: "Mia". Absent for their own. */
  readonly who?: string;
};

/** Where every receipt shows: under a message of your Sylo's by its key, or on a row of its own after the message it follows. */
export type DetailPlaced = {
  under: ReadonlyMap<string, readonly DetailReceiptRow[]>;
  loose: readonly { id: string; thread: string | null; after: string | null; at: number; receipts: readonly DetailReceiptRow[] }[];
};

export const NO_DETAIL_RECEIPTS: DetailPlaced = { under: new Map(), loose: [] };

type Home = { kind: "waiting" } | { kind: "under"; key: string } | { kind: "loose"; row: string; after: string | null };
type Held = { row: DetailReceiptRow; turn?: string; thread: string | null; at: number; home: Home };

/** The most receipts held: a person's conversation goes on, and a card long since scrolled away is no use. */
const MOST = 60;
const MOST_LABELS = 200;

export class LiveDetailReceipts {
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  #chat: DetailReceiptsLink | undefined;
  #unhear: (() => void) | undefined;
  #held: Held[] = [];
  #heardTurns: string[] = [];
  readonly #labels = new Map<string, string>();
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

  link(chat: DetailReceiptsLink): void {
    if (this.#chat === chat) return;
    this.unlink();
    this.#chat = chat;
    const unhear = chat.onJournal((event) => {
      if (event.kind !== "details") return;
      this.#remember(event.details);
      if (event.opId === undefined && event.receipt !== undefined) this.#heard(event.receipt, event.details, event.people ?? []);
    });
    const unwatch = chat.subscribe(() => {
      if (this.#held.some((held) => held.home.kind === "waiting")) this.#tell();
    });
    this.#unhear = () => {
      unhear();
      unwatch();
    };
  }

  /** Lets go of the chat linked, or of `chat` if it is the one, and of every receipt held. */
  unlink(chat?: DetailReceiptsLink): void {
    if (this.#chat === undefined || (chat !== undefined && chat !== this.#chat)) return;
    this.#unhear?.();
    this.#unhear = undefined;
    this.#chat = undefined;
    this.#held = [];
    this.#heardTurns = [];
    this.#labels.clear();
    this.#knownTurns.clear();
    this.#tell();
  }

  isLinkedTo(chat: unknown): boolean {
    return this.#chat !== undefined && this.#chat === chat;
  }

  /** Places the receipts against the chat as `snapshot` shows it, and gives each by where it shows. */
  place(snapshot: DetailReceiptsSnapshot): DetailPlaced {
    if (this.#held.length === 0) return NO_DETAIL_RECEIPTS;
    const messages: HeldMessage[] = [];
    const keys = new Set<string>();
    let last = new Map<string | null, string>();
    for (const item of snapshot.items) {
      if (item.kind === "gap") continue;
      if (item.kind === "sylo" && item.turn !== undefined) this.#hearTurn(item.turn);
      const thread = item.thread === undefined ? {} : { thread: item.thread };
      const writing = item.kind === "sylo" && item.isStreaming;
      const placed = item.kind === "sylo" ? !writing : item.status === "sent";
      if (!placed && !writing) continue;
      keys.add(item.key);
      if (item.kind === "sylo" && placed) last = new Map(last).set(item.thread ?? null, item.key);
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
    for (const held of this.#held) {
      if (held.home.kind === "under" && !keys.has(held.home.key)) held.home = { kind: "waiting" };
      if (held.home.kind !== "waiting") continue;
      if (held.turn !== undefined) {
        const where = replyOf(held.thread === null ? { turn: held.turn } : { turn: held.turn, thread: held.thread }, messages, this.#heardTurns, isOver);
        if (where.place === "under") held.home = { kind: "under", key: where.id };
        else if (where.place === "alone") held.home = { kind: "loose", row: `detailed:${++this.#rows}`, after: where.after ?? null };
      } else if (isOver) {
        // a receipt that names no turn: under the last reply in the thread once nothing is being written
        const key = last.get(held.thread);
        held.home = key === undefined ? { kind: "loose", row: `detailed:${++this.#rows}`, after: null } : { kind: "under", key };
      }
    }
    const under = new Map<string, DetailReceiptRow[]>();
    const loose = new Map<string, DetailPlaced["loose"][number] & { receipts: DetailReceiptRow[] }>();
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

  #hearTurn(turn: string): void {
    if (this.#knownTurns.has(turn)) return;
    this.#knownTurns.add(turn);
    this.#heardTurns.push(turn);
  }

  /** The labels of the ids and other details of every list heard, so the card of one taken away can still say what it was. */
  #remember(list: readonly Detail[]): void {
    for (const detail of list) {
      if (detail.label === undefined || (detail.type !== "id" && detail.type !== "other")) continue;
      this.#labels.delete(detail.id);
      this.#labels.set(detail.id, detail.label);
    }
    for (const first of this.#labels.keys()) {
      if (this.#labels.size <= MOST_LABELS) break;
      this.#labels.delete(first);
    }
  }

  #heard(receipt: DetailReceipt, list: readonly Detail[], people: readonly BookFor[]): void {
    if (this.#chat !== undefined) {
      for (const item of this.#chat.getSnapshot().items) if (item.kind === "sylo" && item.turn !== undefined) this.#hearTurn(item.turn);
    }
    if (receipt.turn !== undefined) this.#hearTurn(receipt.turn);
    // the same command run twice in a turn (a retry) shows its card once: "already in" adds nothing to the card of the detail it repeats
    if (receipt.change === "same" && receipt.turn !== undefined && this.#held.some((held) => held.row.detail === receipt.id && held.turn === receipt.turn))
      return;
    const label = list.find((detail) => detail.id === receipt.id)?.label ?? this.#labels.get(receipt.id);
    const who = receipt.for === undefined ? undefined : people.find((person) => person.id === receipt.for)?.name;
    this.#held.push({
      row: {
        id: `detailed-${++this.#count}`,
        change: receipt.change,
        type: receipt.type,
        detail: receipt.id,
        ...(label === undefined || (receipt.type !== "id" && receipt.type !== "other") ? {} : { label }),
        ...(who === undefined ? {} : { who }),
      },
      ...(receipt.turn === undefined ? {} : { turn: receipt.turn }),
      thread: receipt.thread ?? null,
      at: this.#now(),
      home: { kind: "waiting" },
    });
    if (this.#held.length > MOST) this.#held = this.#held.slice(-MOST);
    this.#tell();
  }

  #tell(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}
