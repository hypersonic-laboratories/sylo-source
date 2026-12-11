/**
 * The cards your Sylo's two Locked requests raise on this device: `lock_open_request` ("Let your Sylo look in Locked?") and
 * `lock_put_request` ("Move into Locked?"). Pure: the source feeds it what the chat says and the dock draws what it lists.
 *
 * The server tells no device that another one answered, so a card ends here by what this device can know: its time passing (an opening waits 2 minutes, as
 * the command does; a move has none, so a card is kept 10 minutes), every item it names leaving the Drive (another device moved them in: `file_gone`,
 * `folder_gone`), or this device's own answer. An ended card stays a few seconds as its receipt and is then gone.
 */
import type { LockPutRequestFrame } from "@sylo/protocol/client/drive-locked";

/** How long an opening card waits on this device: the command's own wait (120 seconds). */
export const OPEN_MS = 120_000;
/** How long a move card waits: the server sets none, so a card left this long is somebody else's old question. */
export const PUT_MS = 10 * 60_000;
/** How long an ended card stays as its receipt. */
export const RECEIPT_MS = 6000;
/** How long a refusal's words stay: long enough to read. */
export const REFUSED_MS = 12_000;

export type LockedAskKind = { readonly kind: "open"; readonly said?: string } | { readonly kind: "put"; readonly items: LockPutRequestFrame["items"] };

export type LockedOutcome = "answering" | "declining" | "done" | "declined" | "expired" | "elsewhere" | "refused";

export type LockedAsk = LockedAskKind & {
  readonly request: string;
  readonly expires: number;
  /** It Appears when drawn. */
  readonly fresh: boolean;
  readonly outcome?: LockedOutcome;
  /** The server's refusal, or why a check came to nothing, in words for the person. */
  readonly words?: string;
  /** When it ended, on this device's clock. */
  readonly endedAt?: number;
};

export type LockedEvent =
  | { readonly kind: "lock_open_request"; readonly request: string; readonly said?: string }
  | { readonly kind: "lock_put_request"; readonly request: string; readonly items: LockPutRequestFrame["items"] }
  | { readonly kind: "file_gone"; readonly id: string }
  | { readonly kind: "folder_gone"; readonly id: string };

const ENDED: ReadonlySet<LockedOutcome> = new Set(["done", "declined", "expired", "elsewhere", "refused"]);

export class LockedAskShelf {
  readonly #cards = new Map<string, LockedAsk>();
  /** Which of a move card's items have left the Drive, as `request:id`. */
  readonly #left = new Set<string>();

  /** What the chat says: a request arrives, or an item leaves the Drive. */
  heard(event: LockedEvent, now: number): boolean {
    if (event.kind === "file_gone" || event.kind === "folder_gone") return this.#gone(event.id, now);
    if (this.#cards.has(event.request)) return false;
    const base = { request: event.request, fresh: true };
    this.#cards.set(
      event.request,
      event.kind === "lock_open_request"
        ? { ...base, kind: "open", expires: now + OPEN_MS, ...(event.said === undefined ? {} : { said: event.said }) }
        : { ...base, kind: "put", expires: now + PUT_MS, items: event.items },
    );
    return true;
  }

  /** Every item a move card names has left the Drive: they were deleted or another device moved them, so the card ends (its receipt says the items are gone). A card this device is answering is left to its own answer. */
  #gone(id: string, now: number): boolean {
    let moved = false;
    for (const card of this.#cards.values()) {
      if (card.kind !== "put" || card.outcome !== undefined || !card.items.some((item) => item.id === id)) continue;
      this.#left.add(`${card.request}:${id}`);
      if (card.items.every((item) => this.#left.has(`${card.request}:${item.id}`))) {
        this.#cards.set(card.request, { ...card, outcome: "elsewhere", endedAt: now });
        moved = true;
      }
    }
    return moved;
  }

  /** Whether a press on `request` counts now: shown, open, unanswered (a second tap of a double tap finds none). */
  answerable(request: string, now: number): boolean {
    const card = this.#cards.get(request);
    return card !== undefined && card.outcome === undefined && card.expires > now;
  }

  /** This device's answer is on its way. */
  answering(request: string, yes: boolean): void {
    const card = this.#cards.get(request);
    if (card === undefined || card.outcome !== undefined) return;
    this.#cards.set(request, { ...card, outcome: yes ? "answering" : "declining" });
  }

  /** What became of this device's answer: done or declined, a refusal with its words, or a check that came to nothing (the card is open again, with `words`). */
  settled(request: string, result: "done" | "declined" | "refused" | "retry", now: number, words?: string): void {
    const card = this.#cards.get(request);
    if (card === undefined || (card.outcome !== "answering" && card.outcome !== "declining")) return;
    const { outcome: _was, words: _said, ...open } = card;
    if (result === "retry") {
      this.#cards.set(request, { ...open, ...(words === undefined ? {} : { words }) });
      return;
    }
    // an answer that ended after its card's time still ends as what it was: the server took it or it did not
    this.#cards.set(request, { ...open, outcome: result, endedAt: now, ...(words === undefined ? {} : { words }) });
  }

  /** The cards to draw, oldest first: each open one, and each ended one for its receipt's time. Ones whose time passed end here. */
  list(now: number): readonly LockedAsk[] {
    for (const [request, card] of this.#cards) {
      if (card.outcome === undefined && card.expires <= now) this.#cards.set(request, { ...card, outcome: "expired", endedAt: now });
      const ended = card.endedAt;
      if (ended !== undefined && now - ended >= (card.outcome === "refused" ? REFUSED_MS : RECEIPT_MS)) this.#cards.delete(request);
    }
    return [...this.#cards.values()];
  }

  /** When the shelf next changes by itself, or undefined: a card's time, or a receipt leaving. */
  nextAt(now: number): number | undefined {
    const at = [...this.#cards.values()].map((card) =>
      card.endedAt === undefined ? card.expires : card.endedAt + (card.outcome === "refused" ? REFUSED_MS : RECEIPT_MS),
    );
    const later = at.filter((moment) => moment > now);
    return later.length === 0 ? undefined : Math.min(...later);
  }

  /** Whether `outcome` is one the card ended with. */
  static ended(outcome: LockedOutcome | undefined): boolean {
    return outcome !== undefined && ENDED.has(outcome);
  }

  clear(): void {
    this.#cards.clear();
  }
}
