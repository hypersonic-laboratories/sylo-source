/**
 * The confirm cards the dock shows (./ConfirmDock): the open ones your Sylo holds (src/core's `confirmCards`), oldest first, and each
 * that ended while on screen, kept a few seconds as its receipt (rule 229: a settled card shows how it ended). Pure: the dock feeds it
 * what the chat says and draws what it lists.
 *
 *   const shelf = new ConfirmShelf(chat.confirmCards, Date.now());
 *   shelf.heard(card, Date.now());              // each confirm_card event
 *   if (shelf.answerable(cardId)) …             // a press counts only on a card that waits for an answer
 *   shelf.answered(cardId, true);               // the person pressed Allow (false: Not now)
 *   shelf.sync(chat.confirmCards, chat.changedConfirmCards);
 *   shelf.list(Date.now());                     // what to draw
 *
 * A card that ended before this device ever showed it isn't shown: there is nothing to answer and nobody saw the question. One that was
 * on screen and ended stays as its receipt for RECEIPT_MS, then goes (and stays in the conversation as its kept copy, ../asks/kept.ts).
 * Nothing steps back: an answered card keeps its answer while the chat's list blinks, and a card listed again sits still.
 *
 * One shelf per chat for the app's life (`confirmShelf`), so a chat screen mounted again finds every answer where it left it.
 */
import type { ConfirmCardFrame } from "@sylo/protocol/client/frames";

/** How long an ended card stays as its receipt. */
export const RECEIPT_MS = 6000;
/** How long past its time an answered card the chat stopped listing (and never said the end of) is kept, for its ending to come in. */
export const ANSWER_GRACE_MS = 10_000;

export interface ShelfCard {
  readonly card: ConfirmCardFrame;
  /** Came again changed while open (rule 228): no yes goes under it. */
  readonly changed: boolean;
  /** This device's answer, once given. */
  readonly answered?: boolean;
  /** It came while the dock was up (it Appears); one already there when it mounted simply sits. */
  readonly fresh: boolean;
  /** When it ended, on this device's clock. */
  readonly endedAt?: number;
}

export class ConfirmShelf {
  readonly #cards = new Map<string, ShelfCard>();
  /** Every card this shelf has shown: one listed again after a connection started over is no arrival. */
  readonly #seen = new Set<string>();

  constructor(open: ReadonlyMap<string, ConfirmCardFrame>, changed: ReadonlySet<string> = new Set()) {
    for (const card of open.values()) {
      this.#cards.set(card.cardId, { card, changed: changed.has(card.cardId), fresh: false });
      this.#seen.add(card.cardId);
    }
  }

  /** A confirm_card event: a card opened, came again, or ended. */
  heard(card: ConfirmCardFrame, now: number, changed = false): void {
    const known = this.#cards.get(card.cardId);
    if (card.state === "open") {
      // the frame it opened with is the one its words are written from (rule 228): a later one only marks it changed
      if (known === undefined) {
        this.#cards.set(card.cardId, { card, changed, fresh: !this.#seen.has(card.cardId) });
        this.#seen.add(card.cardId);
      } else if (changed && !known.changed) this.#cards.set(card.cardId, { ...known, changed: true });
      return;
    }
    if (known === undefined) return;
    // ended: kept as its receipt, its words as they were asked, and when it ended (the first time it was told)
    this.#cards.set(card.cardId, { ...known, card: { ...known.card, state: card.state }, endedAt: known.endedAt ?? now });
  }

  /** Whether `cardId` takes an answer now: shown, open, and not answered from here yet (a second press of a double tap finds none). */
  answerable(cardId: string): boolean {
    const known = this.#cards.get(cardId);
    return known !== undefined && known.card.state === "open" && known.endedAt === undefined && known.answered === undefined;
  }

  /** The person's answer, as this device sent it. */
  answered(cardId: string, yes: boolean): void {
    const known = this.#cards.get(cardId);
    if (known === undefined || known.answered !== undefined) return;
    this.#cards.set(cardId, { ...known, answered: yes });
  }

  /**
   * What the chat holds now: an open card it has that isn't here yet is added; one shown as open that it no longer holds (a connection
   * that started over and doesn't show it) goes; the changed marks are taken from it. Whether anything changed.
   */
  sync(open: ReadonlyMap<string, ConfirmCardFrame>, changed: ReadonlySet<string>): boolean {
    let moved = false;
    for (const card of open.values()) {
      const known = this.#cards.get(card.cardId);
      if (known === undefined) {
        // one seen before (a connection that started over listed it again) sits still: it Appears only the first time
        this.#cards.set(card.cardId, { card, changed: changed.has(card.cardId), fresh: !this.#seen.has(card.cardId) });
        this.#seen.add(card.cardId);
        moved = true;
      } else if (changed.has(card.cardId) && !known.changed) {
        this.#cards.set(card.cardId, { ...known, changed: true });
        moved = true;
      }
    }
    for (const [cardId, known] of this.#cards) {
      // an answered card keeps its answer while the chat's list blinks (a connection starting over): it never steps back to waiting, and it goes
      // when your Sylo says how it ended, or once its time has passed (`list`)
      if (known.endedAt === undefined && known.answered === undefined && !open.has(cardId)) {
        this.#cards.delete(cardId);
        moved = true;
      }
    }
    return moved;
  }

  /** The cards to draw now, oldest first: every open one, and each ended one for RECEIPT_MS. */
  list(now: number): readonly ShelfCard[] {
    for (const [cardId, known] of this.#cards) {
      if (known.endedAt !== undefined && now - known.endedAt >= RECEIPT_MS) this.#cards.delete(cardId);
      // an answered card the chat no longer lists, and never said the end of, goes once its time is well past
      else if (known.endedAt === undefined && known.answered !== undefined && now > known.card.expires + ANSWER_GRACE_MS) this.#cards.delete(cardId);
    }
    return [...this.#cards.values()];
  }

  /** When the next ended card leaves, or undefined. */
  nextLeaving(): number | undefined {
    const ends = [...this.#cards.values()].flatMap((known) => (known.endedAt === undefined ? [] : [known.endedAt + RECEIPT_MS]));
    return ends.length === 0 ? undefined : Math.min(...ends);
  }
}

/** The one shelf of a chat, for the app's life: a screen mounted again (the app back from the background, a thread opened again) finds it as it was. */
const shelves = new WeakMap<object, ConfirmShelf>();
export function confirmShelf(chat: object, open: ReadonlyMap<string, ConfirmCardFrame>, changed: ReadonlySet<string>): ConfirmShelf {
  let shelf = shelves.get(chat);
  if (shelf === undefined) {
    shelf = new ConfirmShelf(open, changed);
    shelves.set(chat, shelf);
  } else shelf.sync(open, changed);
  return shelf;
}
