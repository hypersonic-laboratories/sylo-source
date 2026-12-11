/**
 * A signed-in build's cards of the nightly tidy (client protocol, rules 1019 to 1021). A card is a `receipt` of the kind `dream`, told live and
 * again in every sync; its newest `change` is its state. Only `proposed` cards are shown. Keeping or dropping one is a frame back, answered once.
 *
 *   const dreams = new LiveDreams({ newId });   // ./live-link.ts makes the app's one, and links it to the session's chat
 *   dreams.link(chat);
 *
 * WHAT IT WILL NOT DO
 * - Send while not connected, or to a Sylo that doesn't take it: the card says so and nothing is sent.
 * - Send twice for a card: a press while its answer is on its way does nothing.
 * - Keep anything past the session: the cards are in memory, and unlinking lets go of them.
 */
import type { ChatSnapshot, ChatStore, DreamEvent, ReceiptEvent } from "@/core/chat/store";

import type { DreamCard, DreamKind, DreamStatus, DreamsSource, DreamsState } from "./source";

/** What this file needs of the chat: src/core's chat store has it. */
export type DreamsLink = Pick<ChatStore, "takesDreams" | "answerDream" | "onDream" | "onReceipts"> & {
  getSnapshot(): Pick<ChatSnapshot, "isOpen">;
};

/** The ids `dream_answer` can name (rule 1020). */
const PROPOSAL = /^[a-z0-9_-]{1,24}$/u;

type Entry = {
  at: number;
  change: string;
  shown: Shown | undefined;
  status: DreamStatus;
  opId?: string | undefined;
};

type Shown = { readonly kind: DreamKind; readonly title: string; readonly detail: string };

const EMPTY: DreamsState = { cards: [] };

function shownOf(value: Record<string, unknown> | undefined): Shown | undefined {
  if (value === undefined) return undefined;
  const { kind, title, detail } = value;
  if (kind !== "page" && kind !== "link" && kind !== "habit") return undefined;
  if (typeof title !== "string" || title === "" || typeof detail !== "string") return undefined;
  return { kind, title, detail };
}

export class LiveDreams implements DreamsSource {
  readonly #newId: () => string;
  readonly #listeners = new Set<() => void>();
  readonly #entries = new Map<string, Entry>();
  #chat: DreamsLink | undefined;
  #unhear: (() => void)[] = [];
  #state: DreamsState = EMPTY;
  #last: DreamsState["last"];

  constructor(options: { newId: () => string }) {
    this.#newId = options.newId;
  }

  /** Hears `chat`'s cards and answers from now on, in place of any linked before. */
  link(chat: DreamsLink): void {
    if (this.#chat === chat) return;
    this.#let();
    this.#chat = chat;
    this.#unhear = [chat.onReceipts((event) => this.#receipt(event)), chat.onDream((event) => this.#answered(event))];
  }

  unlink(chat: DreamsLink): void {
    if (this.#chat !== chat) return;
    this.#let();
    this.#chat = undefined;
    this.#entries.clear();
    this.#last = undefined;
    this.#publish();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getState = (): DreamsState => this.#state;

  answer = (id: string, keep: boolean): void => {
    const entry = this.#entries.get(id);
    if (entry === undefined || entry.change !== "proposed" || entry.status === "answering" || entry.status === "gone") return;
    const chat = this.#chat;
    if (chat === undefined || !chat.getSnapshot().isOpen) {
      this.#mark(entry, "offline");
      return;
    }
    if (!chat.takesDreams) {
      this.#mark(entry, "older");
      return;
    }
    const opId = this.#newId();
    entry.opId = opId;
    this.#mark(entry, "answering");
    chat.answerDream(opId, id, keep);
  };

  #receipt(event: ReceiptEvent): void {
    const { receipt } = event;
    if (receipt.kind !== "dream" || !PROPOSAL.test(receipt.target)) return;
    const was = this.#entries.get(receipt.target);
    // a card told again with the same time or an older one changes nothing: the newest change is its state
    if (was !== undefined && receipt.at <= was.at) return;
    const shown = shownOf(receipt.shown) ?? was?.shown;
    const next: Entry = { at: receipt.at, change: receipt.change, shown, status: "open" };
    // an answer on its way stays on its way until it is answered, while the card stands
    if (was?.opId !== undefined && receipt.change === "proposed") {
      next.opId = was.opId;
      next.status = was.status;
    }
    this.#entries.set(receipt.target, next);
    this.#publish();
  }

  #answered(event: DreamEvent): void {
    for (const entry of this.#entries.values()) {
      if (entry.opId !== event.opId) continue;
      entry.opId = undefined;
      if (event.outcome === "kept" || event.outcome === "dropped") {
        // the card is told again with its new change; until then it is already settled here, and an older tale of it changes nothing
        entry.change = event.outcome;
        entry.status = "open";
        this.#last = { outcome: event.outcome };
      } else {
        entry.status = event.outcome === "gone" ? "gone" : "offline";
      }
      this.#publish();
      return;
    }
  }

  #mark(entry: Entry, status: DreamStatus): void {
    entry.status = status;
    this.#publish();
  }

  #let(): void {
    for (const unhear of this.#unhear) unhear();
    this.#unhear = [];
  }

  #publish(): void {
    const cards: DreamCard[] = [];
    for (const [id, entry] of this.#entries) {
      if (entry.change !== "proposed" || entry.shown === undefined) continue;
      cards.push({ id, ...entry.shown, status: entry.status });
    }
    // oldest first: the order they were made, which is the order they were told
    cards.sort((a, b) => (this.#entries.get(a.id)?.at ?? 0) - (this.#entries.get(b.id)?.at ?? 0));
    this.#state = { cards, ...(this.#last === undefined ? {} : { last: this.#last }) };
    for (const listener of [...this.#listeners]) listener();
  }
}
