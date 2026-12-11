// An offer Sylo makes is a record, and the person's plain yes resolves it in code. The model makes none: the only source is code's own, a saved note
// whose words name a time (`OwnActs`), which keeps one alternative (`make`) for the turn. Every alternative a turn makes is one of that turn's one offer, so an offer that names several notes
// is a set, and the line code shows enumerates all of them from the record's fields. When the turn's reply is committed, `settle` makes the turn's set the thread's one open offer, or lapses the
// thread's open offer when the reply made none. The next message of the person's in that thread resolves it: a plain yes consumes the whole set for `OwnActs` to carry out, a yes that names an
// alternative ("just the first") consumes it for that one, a yes with a change consumes it so the turn's model may write the changed item, anything else lapses it. It lapses after a day.
// Nothing here reads a word of Sylo's own reply, a page, a mail or a quote; the kv holds the checked fields only.
import type { OfferDraft } from "@sylo/cli/context";
import { offerLine, type Proposed, proposalLine } from "@sylo/loop/code-reply";
import { type OfferedKind, type PendingKind, pendingHolds } from "@sylo/loop/own-words";

export type { OfferDraft } from "@sylo/cli/context";

/**
 * The offer the person was shown: every alternative it named, in the order the line names them, and where it stands. One alternative is the offer of one item; several are the set a plain
 * yes resolves together (`each`).
 */
export interface OfferSet {
  readonly id: string;
  readonly thread: string;
  /** Every alternative the person was shown, in the order the line names them. */
  readonly alternatives: readonly OfferDraft[];
  /** True when the set offers one item for each of several (a "reminder for each" of two notes), rather than one item. */
  readonly each: boolean;
  /** The seq of the Sylo message that carried the line, when it was committed. */
  readonly messageSeq?: number | undefined;
  /** When the offer was settled, ms. */
  readonly madeAt: number;
  /** The seq of the person's message that took it (consumed), once one did. */
  readonly answeredBy?: number | undefined;
  /**
   * A reminder code refused for want of a time: the record the person's next message completes by naming the time. Its `alternatives` are empty, so it is never an offer a yes
   * can set; `shown` is the refusal line that carried it, the way an offer's line settles it.
   */
  readonly pending?: PendingKind | undefined;
  /** The line of Sylo's the pending record stands behind. */
  readonly pendingShown?: string | undefined;
  /** Set once a model turn used the record's authority (its one write of that text). */
  readonly used?: true | undefined;
}

/** How long an open offer stands: a day. */
export const OFFER_LIFE_MS = 86_400_000;
const OPEN = "own.offers.open";
const CONSUMED = "own.offers.consumed";
/** The newest consumed offers kept (a yes with a change reads its own back during the turn). */
const CONSUMED_KEPT = 16;

interface Store {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

/** A turn's offer while its reply is being written: every alternative made so far, in the order made. */
interface Held {
  readonly alternatives: readonly OfferDraft[];
  readonly each: boolean;
  /** Code asks the person to confirm what the model's words were taken to mean, not a note's own time: the line opens `Just to be sure`. */
  readonly proposal: boolean;
  /** A reminder refused for want of a time, and the refusal line that says so: the thread's pending record when the turn made no offer. */
  readonly pending?: { readonly text: string; readonly shown: string } | undefined;
}

const isDraft = (value: unknown): value is OfferDraft =>
  typeof value === "object" &&
  value !== null &&
  (Reflect.get(value, "kind") === "remind" || Reflect.get(value, "kind") === "todo") &&
  typeof Reflect.get(value, "text") === "string" &&
  typeof Reflect.get(value, "shown") === "string" &&
  typeof Reflect.get(value, "done") === "string";

const isPending = (value: unknown): value is PendingKind =>
  typeof value === "object" && value !== null && Reflect.get(value, "kind") === "remind" && typeof Reflect.get(value, "text") === "string";

const isOffer = (value: unknown): value is OfferSet => {
  if (typeof value !== "object" || value === null || typeof Reflect.get(value, "id") !== "string" || typeof Reflect.get(value, "thread") !== "string") {
    return false;
  }
  const alternatives = Reflect.get(value, "alternatives");
  if (!Array.isArray(alternatives) || !alternatives.every(isDraft)) {
    return false;
  }
  // A pending record holds no alternative; every other record holds at least one.
  const pending = Reflect.get(value, "pending");
  return pending === undefined
    ? alternatives.length > 0
    : alternatives.length === 0 && isPending(pending) && typeof Reflect.get(value, "pendingShown") === "string";
};

/** The same alternative, offered again in one turn: its kind, its words and the line it shows. */
const sameAlternative = (a: OfferDraft, b: OfferDraft): boolean => a.kind === b.kind && a.text === b.text && a.shown === b.shown;

/** One alternative of a proposal as the line shows it: a list item, or a reminder at its instant; none for a reminder without one. */
function proposedOf(each: OfferDraft): Proposed[] {
  if (each.kind === "todo") {
    return [{ kind: "todo", text: each.text }];
  }
  return each.at === undefined ? [] : [{ kind: "remind", text: each.text, at: each.at, ...(each.zone === undefined ? {} : { zone: each.zone }) }];
}

/** The one line code shows for the set: made from the alternatives' own fields (`offerLine`), so what the person is shown is what their yes sets. */
function shownOf(alternatives: readonly OfferDraft[], proposal: boolean): string {
  if (proposal) {
    const items = alternatives.flatMap(proposedOf);
    return items.length === alternatives.length ? (proposalLine(items) ?? "") : "";
  }
  const timed = alternatives.flatMap((each) =>
    each.kind === "remind" && each.at !== undefined ? [{ text: each.text, at: each.at, ...(each.zone === undefined ? {} : { zone: each.zone }) }] : [],
  );
  return timed.length === alternatives.length ? (offerLine(timed) ?? "") : alternatives.map((each) => each.shown).join(" ");
}

export class Offers {
  readonly #kv: Store;
  readonly #now: () => number;
  /** The offer of each turn still running: in memory, since a turn that restarts makes its offer again. */
  readonly #drafts = new Map<string, Held>();
  #sequence = 0;

  constructor(kv: Store, now: () => number = Date.now) {
    this.#kv = kv;
    this.#now = now;
  }

  /**
   * Keeps `draft` as an alternative of the turn's offer. Every alternative of a turn stands together: a plain yes sets all of them, so a turn that offers "a reminder for each" of several
   * items makes one draft for each. The same alternative made again is kept once; `each` marks one item offered for each of several.
   */
  make(turnId: string, draft: OfferDraft, each = false, proposal = false): void {
    const held = this.#drafts.get(turnId);
    const alternatives =
      held === undefined || held.alternatives.some((one) => sameAlternative(one, draft)) ? (held?.alternatives ?? []) : [...held.alternatives, draft];
    const kept = alternatives.length === 0 ? [draft] : alternatives;
    // An offer outranks a pending record: the thread holds one record, and a turn that made an offer shows its line.
    this.#drafts.set(turnId, { alternatives: kept, each: each || held?.each === true || kept.length > 1, proposal: proposal || held?.proposal === true });
  }

  /**
   * A reminder for `text` was refused for a time gone by (`time_passed`) and the refusal line `shown` says so: the turn keeps it as a pending record, which becomes the thread's open record
   * when the message that carries `shown` is committed. A turn that makes an offer keeps the offer instead.
   */
  pend(turnId: string, text: string, shown: string): void {
    const held = this.#drafts.get(turnId);
    if (held !== undefined && (held.alternatives.length > 0 || held.pending !== undefined)) {
      return;
    }
    this.#drafts.set(turnId, { alternatives: [], each: false, proposal: false, pending: { text, shown } });
  }

  /** The turn's draft is let go: its reply stands without an offer (code's line took its place, or the turn read outside content). */
  drop(turnId: string): void {
    this.#drafts.delete(turnId);
  }

  /** The line code shows under the turn's reply, from the turn's alternatives; none when the turn made no offer. */
  shown(turnId: string): string | undefined {
    const held = this.#drafts.get(turnId);
    if (held === undefined) {
      return undefined;
    }
    return held.alternatives.length === 0 ? held.pending?.shown : shownOf(held.alternatives, held.proposal);
  }

  /** The turn's reply is committed as message `seq` of `thread`: its set becomes the thread's open offer, and with none the thread's open offer lapses. */
  settle(turnId: string, thread: string, seq: number | undefined): OfferSet | undefined {
    const held = this.#drafts.get(turnId);
    this.#drafts.delete(turnId);
    const others = this.#open().filter((each) => each.thread !== thread);
    if (held === undefined || (held.alternatives.length === 0 && held.pending === undefined)) {
      this.#kv.put(OPEN, others);
      return undefined;
    }
    this.#sequence += 1;
    const offer: OfferSet = {
      id: `${turnId}:${this.#sequence}`,
      thread,
      alternatives: held.alternatives,
      each: held.each,
      messageSeq: seq,
      madeAt: this.#now(),
      ...(held.alternatives.length === 0 && held.pending !== undefined
        ? { pending: { kind: "remind" as const, text: held.pending.text }, pendingShown: held.pending.shown }
        : {}),
    };
    this.#kv.put(OPEN, [...others, offer]);
    return offer;
  }

  /**
   * A message of turn `turnId` was committed as `seq` of `thread` with `text`. The one that carries the turn's offer line settles the offer (`settle`); any other message lets an open offer
   * shown before it (a lower `messageSeq`) lapse. Returns the offer settled.
   */
  landed(turnId: string, thread: string, seq: number, text: string): OfferSet | undefined {
    const line = this.shown(turnId);
    if (line !== undefined && text.includes(line)) {
      return this.settle(turnId, thread, seq);
    }
    // A later message of Sylo's in the thread that shows no offer is the one a yes would answer now: the open offer, shown before it, lapses. A later message of the turn that made the offer
    // (the model's answer to the rest of a mixed message) is no exception: the person's yes answers it, not the code line before it.
    this.#kv.put(
      OPEN,
      this.#open().filter((each) => each.thread !== thread || each.messageSeq === undefined || each.messageSeq >= seq),
    );
    return undefined;
  }

  /** The thread's open offer, none once it is a day old. A pending record (`pending`) is no offer: nothing a yes can set. */
  open(thread: string): OfferSet | undefined {
    return this.#open().find((each) => each.thread === thread && each.pending === undefined && this.#now() - each.madeAt <= OFFER_LIFE_MS);
  }

  /** The thread's open pending record, a reminder code refused for want of a time, with the life of an offer: none once it is a day old. */
  pending(thread: string): PendingKind | undefined {
    return this.#open().find((each) => each.thread === thread && each.pending !== undefined && this.#now() - each.madeAt <= OFFER_LIFE_MS)?.pending;
  }

  /**
   * The person's message `seq` answered the thread's pending record: taken (it named the time) or lapsed (anything else). It leaves the open list either way; a taken one is kept as consumed by that
   * message, once only, for the act or the turn that sets exactly its text. Returns the record taken.
   */
  resolvePending(thread: string, seq: number, taken: boolean): PendingKind | undefined {
    const record = this.#open().find((each) => each.thread === thread && each.pending !== undefined && this.#now() - each.madeAt <= OFFER_LIFE_MS);
    this.#kv.put(
      OPEN,
      this.#open().filter((each) => each.thread !== thread),
    );
    if (record === undefined || record.pending === undefined || !taken) {
      return undefined;
    }
    this.#kv.put(CONSUMED, [...this.#consumed().filter((each) => each.answeredBy !== seq), { ...record, answeredBy: seq }].slice(-CONSUMED_KEPT));
    return record.pending;
  }

  /** The pending record the person's message `seq` completed, if one did: what the act or the turn that answers that message may set (`spendPending`). */
  pendingTakenBy(seq: number): PendingKind | undefined {
    return this.#consumed().find((each) => each.answeredBy === seq && each.pending !== undefined && each.used !== true)?.pending;
  }

  /**
   * A write of exactly `text` under the authority of the pending record message `seq` completed: true once, and the record is spent. A write of other words, a second write, or a message
   * that completed no record is false.
   */
  spendPending(seq: number, text: string): boolean {
    const held = this.#consumed();
    const record = held.find((each) => each.answeredBy === seq && each.pending !== undefined && each.used !== true);
    if (record?.pending === undefined || !pendingHolds(record.pending, text)) {
      return false;
    }
    this.#kv.put(
      CONSUMED,
      held.map((each) => (each === record ? { ...each, used: true as const } : each)),
    );
    return true;
  }

  /**
   * The person's message `seq` answered the thread's open offer: it is taken off the open list and kept as consumed by that message (a yes, plain, named or with a change), or just dropped
   * (`taken` false: anything else lapses it). Returns the offer taken.
   */
  resolve(thread: string, seq: number, taken: boolean): OfferSet | undefined {
    const offer = this.open(thread);
    this.#kv.put(
      OPEN,
      this.#open().filter((each) => each.thread !== thread),
    );
    if (offer === undefined || !taken) {
      return undefined;
    }
    const consumed: OfferSet = { ...offer, answeredBy: seq };
    this.#kv.put(CONSUMED, [...this.#consumed().filter((each) => each.answeredBy !== seq), consumed].slice(-CONSUMED_KEPT));
    return consumed;
  }

  /** The offer the person's message `seq` consumed, for the books of the turn that answers it. */
  consumedBy(seq: number): OfferSet | undefined {
    return this.#consumed().find((each) => each.answeredBy === seq && each.pending === undefined);
  }

  #open(): OfferSet[] {
    const held = this.#kv.get(OPEN);
    return Array.isArray(held) ? held.filter(isOffer) : [];
  }

  #consumed(): OfferSet[] {
    const held = this.#kv.get(CONSUMED);
    return Array.isArray(held) ? held.filter(isOffer) : [];
  }
}

/** The kinds a taken offer held across every alternative it showed, so a yes to a to-do and a reminder together asks for both. Undefined when no offer was taken. */
export function offeredOf(offer: OfferSet | undefined): OfferedKind | undefined {
  const kinds = [...new Set(offer?.alternatives.map((each) => each.kind) ?? [])];
  return kinds.length === 0 ? undefined : { kinds };
}
