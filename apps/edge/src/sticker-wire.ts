// The person's sticker book on the wire (client protocol, rules 238 to 249): the `stickers` frame, in the sync of every connection of minor
// 19 or more and to every such connection after each change of the book; the two ops a device sends, `stickers_seen` and `sticker_claim`,
// each answered `sticker_result` on its own connection; and the time zone a device's `hello` reports, which the book keeps so the person's
// days are counted in their own (rule 246). What earns a sticker is the desk's in stickers.ts; how the book is kept is sticker-book.ts's.
//
// Both ops are done once however often they are sent: a sticker seen stays seen, the book once introduced stays introduced, and a sticker
// claimed is never awarded twice, so the server remembers no op. They count against the minute's ops the notes' and the pages' ops count
// against (rule 150). An id is content: what is logged of an op is its kind, outcome and code, and of a zone nothing at all.
//
// The ops run in the object's one order of changes, as the frame that carried them does: each reads the book and writes it in one step,
// and an award the desk queued runs after it. The zone is written the same way, queued, and only once keys can open the book.
import type { ServerFrame, StickerClaimFrame, StickerCode, StickersFrame, StickersSeenFrame } from "@sylo/protocol/client/frames";
import { MAX_STICKERS_EARNED, MAX_STICKERS_OFFERED } from "@sylo/protocol/client/frames";
import { isClaimable } from "@sylo/protocol/client/stickers";
import { type Log, logEvent } from "./log.ts";
import type { Allowance } from "./notes.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { emptyBook, keptLook, type StickerBook, type StickerLook, type StickerStore } from "./sticker-book.ts";
import { awardIn, earnedBy } from "./stickers.ts";

/** A time zone by its IANA name, in the characters those names use (the key release spec, rule 8): what the book keeps. */
const TIME_ZONE = /^[A-Za-z0-9_+/-]{1,64}$/;

/**
 * Whether `zone` is one the book keeps (rule 246): an IANA name in rule 8's characters that `Intl` knows. Anything else a `hello` carries is
 * ignored, never refused, and the person's days are counted in the zone kept before, or UTC.
 */
export function isKnownZone(zone: string): boolean {
  if (!TIME_ZONE.test(zone)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The `stickers` frame for `book` (rule 242): every sticker earned, in the order earned, ids this server's catalog doesn't know included,
 * each with the look it was earned in; the ids this server offers; and whether the person met the book. A look is sent whole or not at
 * all: a bot only with its species.
 */
export function stickersFrame(book: StickerBook, offered: readonly string[]): StickersFrame {
  const earned = [...book.earned].slice(0, MAX_STICKERS_EARNED).map(([id, sticker]) => ({
    id,
    at: sticker.at,
    seen: sticker.seen,
    ...(sticker.quiet === true ? { quiet: true as const } : {}),
    ...(sticker.species === undefined ? {} : { species: sticker.species, ...(sticker.bot === undefined ? {} : { bot: sticker.bot }) }),
  }));
  return { type: "stickers", earned, offered: offered.slice(0, MAX_STICKERS_OFFERED), introduced: book.introduced };
}

/** The book `ids` were celebrated in, and the person met when `introduced` says so (rule 243); undefined when that changes nothing. */
export function seenIn(book: StickerBook, ids: readonly string[], introduced: boolean): StickerBook | undefined {
  const earned = new Map(book.earned);
  let changed = false;
  for (const id of ids) {
    const sticker = earned.get(id);
    // An id not earned is ignored: a device may have celebrated a sticker of a book since wiped.
    if (sticker !== undefined && !sticker.seen) {
      earned.set(id, { ...sticker, seen: true });
      changed = true;
    }
  }
  const met = book.introduced || introduced;
  return changed || met !== book.introduced ? { ...book, earned, introduced: met } : undefined;
}

export interface StickerWireHost {
  /** The person's book. */
  readonly stickers: StickerStore;
  /** The catalog's ids this server offers: those whose source it has (stickers.ts, `offeredStickers`). */
  readonly offered: readonly string[];
  readonly now: () => number;
  /** Whether the book can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** Your Sylo's look now, which a sticker claimed now is drawn in for good; undefined while it has none. */
  readonly look: () => StickerLook | undefined;
  /** The minute's ops for the person, the notes' and the pages' included (rule 150). */
  readonly ops: Allowance;
  /** The object's one order of changes, for the zone's write, which nothing waits on. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** Sends a frame to every connection that had its sync, each as its minor reads it: one below minor 19 gets none of the book's. */
  readonly broadcast: (frame: ServerFrame) => void;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  /** The book changed and is kept: what the outbox holds goes to the backend. */
  readonly changed: () => void;
  /** A claim was carried out (or found already made): the to-do list completes from it too. */
  readonly claimed?: (id: string) => void;
  /** Something failed that the person can't see, for the error tracker: never an id. */
  readonly failed: (error: unknown) => void;
  /** Keeps the object awake for work queued after the frame that caused it. */
  readonly keepAlive?: (work: Promise<unknown>) => void;
  readonly log?: Log;
}

/** The book's frames and ops, for the person's connections. */
export class StickerWire {
  readonly #host: StickerWireHost;
  readonly #log: Log;
  /** The `stickers` last told every connection, as text: a change of the book that changes nothing of it (the days, the zone) tells nothing. */
  #told: string | undefined;
  /** The zone a device reported that the book doesn't keep yet: written once keys can open it. */
  #zone: string | undefined;

  constructor(host: StickerWireHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /**
   * The `stickers` of a sync (rule 242): none while the book can't be read (rule 247) or the keys went as it was read, and the connection
   * then goes on without it. The book before anything is kept is an empty one, which still says what this server offers.
   */
  async syncFrame(): Promise<StickersFrame | undefined> {
    try {
      const read = await this.#host.stickers.get();
      if (read.state === "unavailable") {
        return undefined;
      }
      return stickersFrame(read.state === "set" ? read.book : emptyBook(), this.#host.offered);
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return undefined;
      }
      throw error;
    }
  }

  /** The book changed (an award, an op, a zone, a book read back): every connection is told it, unless nothing they're told of changed. */
  told(book: StickerBook): void {
    const frame = stickersFrame(book, this.#host.offered);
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

  /** Tells every connection the book as it is now, unless it is what they were told: after a history read back may have brought another. */
  async tell(): Promise<void> {
    const frame = await this.syncFrame();
    const text = frame === undefined ? undefined : JSON.stringify(frame);
    if (frame !== undefined && text !== this.#told) {
      this.#told = text;
      this.#host.broadcast(frame);
    }
  }

  /**
   * A device says stickers were celebrated, and maybe that the person met the book (rule 243): answered on its connection alone, after the
   * `stickers` that tells every connection of the change. Ids not earned are ignored; done again, it changes nothing and is answered `done`.
   */
  seen(socket: WebSocket, frame: StickersSeenFrame): Promise<void> {
    return this.#answer(socket, frame.opId, "seen", () => this.#change((book) => seenIn(book, frame.ids, frame.introduced === true)));
  }

  /**
   * A device claims a sticker only it witnesses (rule 244): awarded as every sticker is, never twice, and only one on the claimable list;
   * any other is refused `not_claimable`, changing nothing.
   */
  claim(socket: WebSocket, frame: StickerClaimFrame): Promise<void> {
    return this.#answer(socket, frame.opId, "claim", async () => {
      if (!isClaimable(frame.id)) {
        return "not_claimable";
      }
      let awarded = 0;
      const code = await this.#change((book) => {
        const made = awardIn(book, earnedBy({ fact: "claimed", id: frame.id }), {
          at: this.#host.now(),
          look: keptLook(this.#host.look()),
          quiet: false,
        });
        awarded = made?.awarded.length ?? 0;
        return made?.book;
      });
      if (awarded > 0) {
        this.#log("stickers.awarded", { count: awarded, quiet: false });
      }
      if (code === undefined) {
        this.#host.claimed?.(frame.id);
      }
      return code;
    });
  }

  /**
   * A device's `hello` reported the zone it is in (rule 246): kept in the book, for the person's days, if it is one `Intl` knows; ignored
   * otherwise. Written in the object's order once keys can open the book, and never waited for.
   */
  reported(zone: string): void {
    if (!isKnownZone(zone)) {
      return;
    }
    this.#zone = zone;
    this.#writeZone();
  }

  /** Keys came: a zone reported while none were is written now. */
  keysCame(): void {
    this.#writeZone();
  }

  // Checks in rule 245's order and answers with the first code that holds, or `done`. Whatever goes wrong otherwise is reported and answered
  // `refused`: the op changed nothing a device needs to know of, and it may send it again.
  async #answer(socket: WebSocket, opId: string, op: "seen" | "claim", carryOut: () => Promise<StickerCode | undefined>): Promise<void> {
    let code: StickerCode | undefined;
    if (!this.#host.ready()) {
      code = "no_keys";
    } else if (!this.#host.ops.take(this.#host.now())) {
      code = "busy";
    } else {
      try {
        code = await carryOut();
      } catch (error) {
        if (error instanceof SealedStoreLocked) {
          code = "no_keys";
        } else {
          this.#host.failed(error);
          code = "refused";
        }
      }
    }
    this.#log("stickers.op", { op, outcome: code === undefined ? "done" : "refused", ...(code === undefined ? {} : { code }) });
    this.#host.sendTo(socket, { type: "sticker_result", opId, ...(code === undefined ? { outcome: "done" } : { outcome: "refused", code }) });
    // After the answer, so the device reads why before it is asked for a session.
    if (code === "no_keys") {
      this.#host.rekey();
    }
  }

  /** Writes what `make` makes of the book, in one step, and tells of it: `unavailable` when the book can't be read, never written over. */
  async #change(make: (book: StickerBook) => StickerBook | undefined): Promise<StickerCode | undefined> {
    const update = await this.#host.stickers.update(make);
    if (update.outcome === "unavailable") {
      return "unavailable";
    }
    if (update.changed) {
      this.#host.changed();
      this.told(update.book);
    }
    return undefined;
  }

  #writeZone(): void {
    const zone = this.#zone;
    if (zone === undefined || !this.#host.ready()) {
      return;
    }
    const work = this.#host
      .serialize(async () => {
        const update = await this.#host.stickers.update((book) => (book.zone === zone ? undefined : { ...book, zone }));
        // A book that can't be read keeps its zone: the next connection's report tries again.
        if (this.#zone === zone) {
          this.#zone = undefined;
        }
        if (update.outcome === "done" && update.changed) {
          this.#host.changed();
          this.told(update.book);
        }
      })
      .catch((error: unknown) => {
        // The keys went between the check and the write: the zone stays, for when they come back.
        if (!(error instanceof SealedStoreLocked)) {
          this.#host.failed(error);
        }
      });
    this.#host.keepAlive?.(work);
  }
}
