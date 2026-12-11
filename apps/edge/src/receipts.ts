// The receipts your Sylo left under its replies, kept and told again (client protocol, rules 860 to 866). Live, a card under a reply is the frame
// that told the change: a `note` of a turn's (rule 141) or a `page_receipt` (rule 201), sent once to the connections open then. This desk keeps a
// pointer to each, sealed in the object's own storage (`ReceiptStore`), and a sync brings each back as a `receipt` frame that says where it stood
// and how the note or page it is about stands now.
//
// A pointer holds a kind, a target's id, a version and the turn's name: never a word. The words of a card are read from the note or page at sync
// time, by the kind's own desk, and kept nowhere, so a fact the person forgot for good leaves nothing of itself here. A kind a later minor adds
// registers its own `standing`; this file knows two, and the cards for a to-do or a reminder (rule 1011), which it tells live as well: `told` sends
// the `receipt` under the turn's reply when the change commits and keeps the pointer, with the words and the count in the frame alone.

import type { KeptReceipt, ReceiptStore } from "@sylo/loop/receipt-store";
import { RECEIPT_AGE_MS } from "@sylo/loop/receipt-store";
import { type NoteFrame, type PageReceiptFrame, type ReceiptFrame, receiptFrameSchema } from "@sylo/protocol/client/frames";
import { MAX_RECEIPTS_REPLAYED, RECEIPT_SCHEDULE_MINOR, RECEIPTS_MINOR } from "@sylo/protocol/client/receipts";
import { readWorkSource, type WorkSource } from "@sylo/protocol/client/work-source";
import type { DreamCard } from "./dreaming-desk.ts";
import { type Log, logEvent } from "./log.ts";
import type { NoteCorrection } from "./notes.ts";
import { wantsKey } from "./sealed-store.ts";

/** How a kind's target stands against a receipt for it, and the target as it reads now where the card may show it. */
export interface ReceiptReading {
  readonly standing: ReceiptFrame["standing"];
  readonly shown?: Record<string, unknown>;
  /** The version the target reads at now, where the card stands for it at a later version than its pointer's (a first save that only gained a mark since): the frame names this one. */
  readonly version?: number;
}

/** Reads the target of a receipt now: undefined when it cannot be read (the keys went), and then the receipt is not told. */
export type ReceiptKindReader = (receipt: KeptReceipt) => Promise<ReceiptReading | undefined>;

export interface ReceiptsHost {
  readonly log?: Log;
  readonly store: ReceiptStore;
  readonly now: () => number;
  /** Something failed that the person can't see, for the error tracker: never anything of a receipt. */
  readonly failed: (error: unknown) => void;
  /** The kinds this version tells, each with how it reads its target. */
  readonly kinds: Readonly<Record<string, ReceiptKindReader>>;
  /** Tells a card to every connection that reads receipts, in its turn among the frames (a to-do's or a reminder's, told live). */
  readonly broadcast?: (frame: ReceiptFrame) => void;
}

/** The turn a live card stands under: its name, its thread and the message it answers (the thread and the message are read when the card is told). */
export interface ReceiptWork {
  readonly turn: string;
  readonly thread: () => string | undefined;
  readonly seq: () => number | undefined;
}

/** A card a command's commit tells live (rule 1011): which kind and target, what happened, and what the card shows. */
export interface ReceiptCard {
  readonly kind: "todo" | "reminder";
  readonly target: string;
  readonly change: string;
  readonly shown: Record<string, unknown>;
}

/** Whether a corrected note's change only filed it: the words and the topic are those it had, and its subjects are what changed (rule 863). */
export function isFilingOnly(frame: NoteFrame): boolean {
  const { was, text, topic } = frame;
  return was !== undefined && text === was.text && (topic ?? "") === (was.topic ?? "");
}

/** What your Sylo did to a note in a turn: forgot it, kept it, or corrected one it kept before. */
function noteChange(frame: NoteFrame, corrected: boolean): "added" | "changed" | "forgot" {
  if (frame.gone !== undefined) {
    return "forgot";
  }
  return corrected || frame.was !== undefined ? "changed" : "added";
}

/** The most pointers one turn keeps for the cards of its to-do and reminder changes. */
export const MAX_KEPT_PER_TURN = 10;

/** Whether a pointer is the card of the whole list (a to-do's or a reminder's change `listed`). */
function isListCard(receipt: KeptReceipt): boolean {
  return receipt.change === "listed" && (receipt.kind === "todo" || receipt.kind === "reminder");
}

/** A to-do's or a reminder's card in a sync without the count it showed when it was told: a count for an earlier change would disagree with Tasks now. */
function withoutCount(frame: ReceiptFrame): ReceiptFrame {
  if ((frame.kind !== "todo" && frame.kind !== "reminder") || frame.shown === undefined || !("count" in frame.shown)) {
    return frame;
  }
  const { count: _count, ...rest } = frame.shown as Record<string, unknown>;
  return { ...frame, shown: rest } as ReceiptFrame;
}

/** What a card of the nightly tidy shows: the members of its proposal, in the words a client draws. */
function shownOf(card: DreamCard): Record<string, unknown> {
  const { id: _id, ...proposal } = card.proposal;
  return { ...proposal };
}

/** What is kept of an app's card the person dropped: the id and the app, with none of its words and no chat. */
function droppedMarker(card: DreamCard, source: WorkSource): Record<string, unknown> {
  return { kind: card.proposal.kind, title: "", detail: "", refs: [], source: { app: source.app, by: source.by } };
}

/** A card read back from its pointer; undefined for one that does not read as a proposal. */
function cardOf(receipt: KeptReceipt): DreamCard | undefined {
  const shown = receipt.shown;
  const state = receipt.change;
  if (shown === undefined || (state !== "proposed" && state !== "kept" && state !== "dropped")) {
    return undefined;
  }
  const { kind, title, detail, refs, subject, text, source } = shown as Record<string, unknown>;
  // A card a Hub app proposed says so. A card that names a source this version cannot read (a newer build's, after a rollback) may be an app's, so it is not read
  // as the tidy's, whose words are the person's own once kept: it does not read as a card at all, and nothing of it is filed.
  const from = readWorkSource(source);
  if (
    (source !== undefined && source !== null && from === undefined) ||
    (kind !== "page" && kind !== "link" && kind !== "habit") ||
    typeof title !== "string" ||
    typeof detail !== "string" ||
    !Array.isArray(refs)
  ) {
    return undefined;
  }
  const proposal: DreamCard["proposal"] = {
    id: receipt.target,
    kind,
    title,
    detail,
    refs: refs.filter((ref): ref is number => typeof ref === "number"),
    ...(typeof subject === "object" && subject !== null ? { subject: subject as NonNullable<DreamCard["proposal"]["subject"]> } : {}),
    ...(typeof text === "string" ? { text } : {}),
    ...(from === undefined ? {} : { source: from }),
  };
  return { proposal, state, at: receipt.at };
}

export class ReceiptDesk {
  readonly #host: ReceiptsHost;
  readonly #log: Log;
  #turnKept: { turn: string; n: number } | undefined;

  constructor(host: ReceiptsHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** Keeps a pointer to a change of a note that your Sylo made in a turn (rule 863); a change that only filed what the turn made moves its card on. */
  async note(frame: NoteFrame, correction?: NoteCorrection): Promise<void> {
    if (frame.cause !== "turn" || frame.turn === undefined) {
      return;
    }
    const target = String(frame.note);
    const change = noteChange(frame, correction !== undefined);
    const filingOnly = correction?.filingOnly ?? isFilingOnly(frame);
    await this.#guard(async () => {
      if (change === "changed" && filingOnly && (await this.#host.store.moveOn("note", target, frame.turn ?? "", "added", frame.version))) {
        return;
      }
      await this.#host.store.keep(
        {
          kind: "note",
          target,
          change,
          version: frame.version,
          at: frame.gone ?? this.#host.now(),
          turn: frame.turn ?? "",
          ...(frame.thread === undefined ? {} : { thread: frame.thread }),
          ...(frame.seq === undefined ? {} : { seq: frame.seq }),
        },
        this.#host.now(),
      );
    });
  }

  /** Keeps a pointer to a `page_receipt` just sent (rule 863). */
  async page(frame: PageReceiptFrame): Promise<void> {
    if (frame.turn === undefined) {
      return;
    }
    const turn = frame.turn;
    await this.#guard(() =>
      this.#host.store.keep(
        {
          kind: "page",
          target: frame.page,
          change: frame.change,
          version: frame.version,
          at: this.#host.now(),
          turn,
          ...(frame.thread === undefined ? {} : { thread: frame.thread }),
          ...(frame.seq === undefined ? {} : { seq: frame.seq }),
          ...(frame.held === undefined ? {} : { held: frame.held }),
        },
        this.#host.now(),
      ),
    );
  }

  /**
   * Tells a card for a change a turn's command committed (rule 1011) to every connection, as `current`, and keeps its pointer: no word and no count,
   * which a sync reads from the item as it stands. A card the codec would refuse is counted and not sent; nothing here fails the change.
   */
  async told(card: ReceiptCard, work: ReceiptWork): Promise<boolean> {
    const thread = work.thread();
    const seq = work.seq();
    const at = this.#host.now();
    const frame: ReceiptFrame = {
      type: "receipt",
      kind: card.kind,
      target: card.target,
      change: card.change,
      at,
      turn: work.turn,
      ...(thread === undefined ? {} : { thread }),
      ...(seq === undefined ? {} : { seq }),
      standing: "current",
      shown: card.shown,
    };
    if (!receiptFrameSchema.safeParse(frame).success) {
      this.#log("receipts.unsendable", { receipts: 1 });
      return false;
    }
    try {
      this.#host.broadcast?.(frame);
    } catch (error) {
      this.#host.failed(error);
    }
    // What the card showed is kept with the pointer (sealed, rule 1011), so the card reads the same under its reply after the app is reopened. A turn that changes
    // many items keeps pointers for its first few, so one turn cannot push every note's and page's card out of the store; the list's card has a few of its own.
    // The list's card is told again as each change of the turn moves it, and a sync tells the last: it keeps one pointer for the turn, replacing the one before.
    if (card.change === "listed" || this.#keptFor(work.turn)) {
      await this.keep(
        {
          kind: card.kind,
          target: card.target,
          change: card.change,
          at,
          turn: work.turn,
          shown: card.shown,
          ...(thread === undefined ? {} : { thread }),
          ...(seq === undefined ? {} : { seq }),
        },
        card.change === "listed" ? { replacing: true } : undefined,
      );
    }
    return true;
  }

  /** Whether this turn may keep another pointer for a to-do or a reminder: at most `MAX_KEPT_PER_TURN`. */
  #keptFor(turn: string): boolean {
    this.#turnKept = this.#turnKept?.turn === turn ? this.#turnKept : { turn, n: 0 };
    this.#turnKept.n += 1;
    return this.#turnKept.n <= MAX_KEPT_PER_TURN;
  }

  /** Keeps a pointer for a kind a later change of this version adds (the person's details, for one): the kind registers its reader in `kinds`. */
  async keep(receipt: KeptReceipt, how?: { readonly replacing: true }): Promise<void> {
    await this.#guard(() => this.#host.store.keep(receipt, this.#host.now(), how));
  }

  /**
   * A card of the nightly tidy in its state (rule 1019), told to every connection and kept: the proposal's words are in the pointer, sealed as the rest of it is.
   * It stands under no reply, so its turn is the fixed name `dream`. The latest state of a card is the newest pointer for its target.
   */
  async dreamTold(card: DreamCard): Promise<void> {
    const shown = shownOf(card);
    const frame: ReceiptFrame = {
      type: "receipt",
      kind: "dream",
      target: card.proposal.id,
      change: card.state,
      at: card.at,
      turn: "dream",
      standing: "current",
      shown,
    };
    if (receiptFrameSchema.safeParse(frame).success) {
      try {
        this.#host.broadcast?.(frame);
      } catch (error) {
        this.#host.failed(error);
      }
    }
    // A card a Hub app proposed from a side chat rests on that chat, as a journal line the same call wrote does: erasing the chat takes the open card (rule 63). The
    // person's answer rests on no chat, so the app is not told it may propose the same fact again. A kept card's words are the fact they chose to keep, a note that
    // stays by rule 63; a dropped card's words are ones they turned down, so only a marker is kept, wordless and with no chat: the id is all the check needs.
    const from = card.state === "dropped" ? card.proposal.source : undefined;
    const thread = card.state === "proposed" ? card.proposal.source?.thread : undefined;
    await this.keep({
      kind: "dream",
      target: card.proposal.id,
      change: card.state,
      at: card.at,
      turn: "dream",
      shown: from === undefined ? shown : droppedMarker(card, from),
      ...(thread === undefined ? {} : { thread }),
    });
  }

  /** Every card of the nightly tidy kept, in its newest state, oldest first. Needs the key; throws without it. */
  async dreamCards(): Promise<DreamCard[]> {
    const now = this.#host.now();
    const kept = await this.#host.store.latest(MAX_RECEIPTS_REPLAYED, now - RECEIPT_AGE_MS);
    const newest = new Map<string, DreamCard>();
    for (const receipt of kept) {
      const card = receipt.kind === "dream" ? cardOf(receipt) : undefined;
      if (card !== undefined) {
        newest.set(card.proposal.id, card);
      }
    }
    return [...newest.values()];
  }

  /** A side thread was erased: its receipts go with its messages (rule 63). */
  async erasedThread(thread: string): Promise<void> {
    await this.#guard(() => this.#host.store.erasedThread(thread));
  }

  /**
   * The sync's receipts (rule 864), to a connection of the minor that brought them: the newest `MAX_RECEIPTS_REPLAYED` the store kept within its age,
   * oldest first, each with how its target stands now. One whose kind this version does not tell, or whose target cannot be read, is passed over.
   */
  async syncFrames(minor: number): Promise<ReceiptFrame[]> {
    if (minor < RECEIPTS_MINOR) {
      return [];
    }
    const now = this.#host.now();
    let kept: readonly KeptReceipt[];
    try {
      // A receipt is kept 30 days (rule 863): past that it goes, whether or not a later card was kept to drop it.
      await this.#host.store.expire(now - RECEIPT_AGE_MS);
      kept = await this.#host.store.latest(MAX_RECEIPTS_REPLAYED, now - RECEIPT_AGE_MS);
    } catch (error) {
      this.#log("receipts.unread", { receipts: 1 });
      if (!wantsKey(error)) {
        this.#host.failed(error);
      }
      return [];
    }
    const frames: ReceiptFrame[] = [];
    // Two cards for one target at one version read it once.
    const readings = new Map<string, Promise<ReceiptReading | undefined>>();
    // A connection below `RECEIPT_SCHEDULE_MINOR` is told the cards as it always was: the list's card live only, and an item's card without the count it showed then.
    const older = minor < RECEIPT_SCHEDULE_MINOR;
    for (const receipt of older ? kept.filter((each) => !isListCard(each)) : kept) {
      try {
        const frame = await this.#told(receipt, readings);
        if (frame !== undefined) {
          frames.push(frame);
        }
      } catch (error) {
        if (wantsKey(error)) {
          return [];
        }
        this.#log("receipts.unresolved", { receipts: 1 });
        this.#host.failed(error);
      }
    }
    return older ? frames.map(withoutCount) : frames;
  }

  /** One pointer as a frame read against its target now; undefined for a kind this version doesn't tell, a target that can't be read, or a frame the schema refuses. */
  async #told(receipt: KeptReceipt, readings: Map<string, Promise<ReceiptReading | undefined>>): Promise<ReceiptFrame | undefined> {
    const read = this.#host.kinds[receipt.kind];
    // A to-do's or a reminder's card reads its own pointer's `shown`, so two of them are never one reading.
    const own = receipt.kind === "todo" || receipt.kind === "reminder" ? `\n${receipt.turn}\n${receipt.at}` : "";
    const key = `${receipt.kind}\n${receipt.target}\n${receipt.version ?? ""}\n${receipt.change}${own}`;
    let pending = readings.get(key);
    if (pending === undefined && read !== undefined) {
      pending = read(receipt);
      readings.set(key, pending);
    }
    const reading = await pending;
    if (reading === undefined) {
      // A card that is kept and not told because its target can't be read now is counted (a kind this version doesn't tell is not a card left out): content-free.
      if (read !== undefined) {
        this.#log("receipts.unreadable", { receipts: 1, kind: receipt.kind });
      }
      return undefined;
    }
    const frame: ReceiptFrame = {
      type: "receipt",
      kind: receipt.kind,
      target: receipt.target,
      change: receipt.change,
      ...(receipt.version === undefined ? {} : { version: reading.version ?? receipt.version }),
      at: receipt.at,
      turn: receipt.turn,
      ...(receipt.thread === undefined ? {} : { thread: receipt.thread }),
      ...(receipt.seq === undefined ? {} : { seq: receipt.seq }),
      standing: reading.standing,
      ...(receipt.held === undefined ? {} : { held: receipt.held }),
      ...(reading.shown === undefined ? {} : { shown: reading.shown }),
    };
    if (receiptFrameSchema.safeParse(frame).success) {
      return frame;
    }
    this.#log("receipts.unsendable", { receipts: 1 });
    return undefined;
  }

  /** A change is made by the time its pointer is kept, so nothing here may fail its caller: a lost pointer is counted, and the live card was told. */
  async #guard(task: () => Promise<unknown>): Promise<void> {
    try {
      await task();
    } catch (error) {
      this.#unkept(error);
    }
  }

  #unkept(error: unknown): void {
    this.#log("receipts.unkept", { receipts: 1 });
    if (!wantsKey(error)) {
      this.#host.failed(error);
    }
  }
}
