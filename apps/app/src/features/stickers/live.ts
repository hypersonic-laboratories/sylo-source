/**
 * A signed-in build's sticker book: the person's book as their Sylo keeps it, read over the chat's own connection (client protocol 1.19,
 * rules 238 to 249), and the two things a device tells their Sylo about it. Your Sylo awards; this file only shows what it said, and
 * carries what this device saw back to it. The celebration follows this book as it follows any (./celebrate/follow): it queues what no
 * device has celebrated yet and calls `markSeen` when a card is kept. Nothing here opens a connection or keeps anything on the device.
 *
 *   const live = new LiveStickers({ newId, currentSpecies, species, claims });   // ./live-link.ts makes the app's one
 *   live.link(chat);                                                            // for as long as that chat is the session's
 *   live.markSeen(["link-gmail"], true);                                        // the card was kept (and it introduced the book)
 *
 * WHAT IT SHOWS
 * - Nothing until the first `stickers` frame lands: `ready` stays false, so the Stickers section is hidden and no empty book says nothing
 *   was done together. A Sylo older than the book (its `welcome` said a minor below 19) never sends one: what was read before is let go,
 *   and the section hides again.
 * - The book as last said: earned in the order earned, offered, introduced. A lost connection keeps it on screen while it comes back; the
 *   next connection's sync says it again.
 * - Every earned id, a newer catalog's included (shown as a newer sticker, never dropped).
 * - Each sticker carries the look it was earned in, as history only (drawn in the current look, ./art/look.ts). One your Sylo sent no
 *   look for (earned before it had any), or a look this app doesn't know, carries the current one.
 * - What this device has celebrated as seen at once, before your Sylo's next `stickers` says so: the book and the queue agree as the card is kept.
 *
 * WHAT IT SENDS
 * - `stickers_seen` when a card is kept, with `introduced` for the card that introduced the book, at most 50 ids an op, each id once (one
 *   your Sylo already says is seen, or already sent, goes no more). Each op keeps its
 *   id and is sent again under it, once the connection is back (`offline`) or after a short wait (`busy`, `no_keys`), until your Sylo
 *   answers it otherwise: your Sylo does it once however often it is sent.
 * - `sticker_claim` for each claim a screen made (core/stickers/claims.ts), sent again under the same id, on every connection that takes
 *   it, until a `sticker_result` settles it, or the book shows the sticker earned.
 *
 * Linking and unlinking let go of everything held, so one account's book never shows under another's session. Ids are content (they say
 * what the person did): nothing here logs them.
 */
import { STICKER_ID } from "@sylo/protocol/client/stickers";

import type { ChatSnapshot, ChatStore, StickersEvent } from "@/core/chat/store";
import type { Species } from "@/presence/store";

import type { EarnedSticker, StickersBook, StickersSource } from "./source";

/** What this file needs of the chat: src/core's chat store has it. */
export type StickersLink = Pick<ChatStore, "takesStickers" | "stickers" | "markStickersSeen" | "claimSticker" | "onStickers" | "subscribe"> & {
  getSnapshot(): Pick<ChatSnapshot, "isOpen">;
};

/** The claims a screen made (core/stickers/claims.ts). */
export interface Claims {
  pending(): readonly string[];
  settled(id: string): void;
  watch(listener: () => void): () => void;
}

export type LiveStickersOptions = {
  /** A fresh random id for each op. */
  newId: () => string;
  /** The look the person has now: a sticker your Sylo sent no look for is drawn in it. */
  currentSpecies: () => Species;
  /** The looks this app draws. */
  species: readonly string[];
  claims: Claims;
  /** Timers, for the tests. */
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
};

/** The most ids one `stickers_seen` names (rule 243). */
export const SEEN_PER_OP = 50;
/** The first wait before an op your Sylo answered `busy` or `no_keys` is sent again; it doubles each time, up to `RETRY_MAX_MS`. */
export const RETRY_MS = 5_000;
export const RETRY_MAX_MS = 60_000;
/** Refusals that pass: the op is sent again. Any other refusal settles it. */
const PASSING = new Set(["busy", "no_keys"]);

const EMPTY: StickersBook = Object.freeze({ ready: false, earned: Object.freeze([]), offered: Object.freeze([]), introduced: false });

type Op =
  | { readonly kind: "seen"; readonly opId: string; readonly ids: readonly string[]; readonly introduced: boolean; sent: boolean }
  | { readonly kind: "claim"; readonly opId: string; readonly id: string; sent: boolean };

export class LiveStickers implements StickersSource {
  readonly #o: LiveStickersOptions;
  readonly #listeners = new Set<() => void>();
  #chat: StickersLink | undefined;
  #stops: (() => void)[] = [];
  /** The latest `stickers` read under this link, kept while the connection comes back. */
  #frame: NonNullable<StickersLink["stickers"]> | undefined;
  #book: StickersBook = EMPTY;
  /** Ids this device celebrated that your Sylo's book doesn't say are seen yet. */
  readonly #seenHere = new Set<string>();
  #introducedHere = false;
  /** Ops waiting for their answer, by id, in the order made. */
  readonly #ops = new Map<string, Op>();
  #timer: unknown;
  #tries = 0;

  constructor(options: LiveStickersOptions) {
    this.#o = options;
  }

  read = (): StickersBook => this.#book;

  subscribe = (onChange: () => void): (() => void) => {
    this.#listeners.add(onChange);
    return () => {
      this.#listeners.delete(onChange);
    };
  };

  /** Reads `chat`'s book, and sends this device's ops over it, until `unlink`. Lets go of everything held before. */
  link(chat: StickersLink): void {
    this.#letGo();
    this.#chat = chat;
    this.#stops = [chat.subscribe(() => this.#check()), chat.onStickers((event) => this.#heard(event)), this.#o.claims.watch(() => this.#check())];
    this.#read();
    this.#check();
  }

  unlink(chat: StickersLink): void {
    if (this.#chat !== chat) return;
    this.#letGo();
    this.#tell();
  }

  /** These earned stickers were celebrated here (and, with `introduced`, the book was introduced): your Sylo is told, until it answers. */
  markSeen = (ids: readonly string[], introduced?: boolean): void => {
    const seenThere = new Set(this.#frame?.earned.flatMap((each) => (each.seen ? [each.id] : [])) ?? []);
    const fresh = [...new Set(ids)].filter((id) => STICKER_ID.test(id) && !this.#seenHere.has(id) && !seenThere.has(id));
    for (const id of fresh) this.#seenHere.add(id);
    const introduces = !!introduced && !this.#introducedHere && !this.#frame?.introduced;
    if (introduces) this.#introducedHere = true;
    if (fresh.length === 0 && !introduces) return;
    if (fresh.length === 0) {
      // the introduction alone rides on an id already said seen: rule 243 asks for at least one
      const any = ids.find((id) => STICKER_ID.test(id));
      if (any !== undefined) this.#add({ kind: "seen", opId: this.#o.newId(), ids: [any], introduced: true, sent: false });
    }
    for (let i = 0; i < fresh.length; i += SEEN_PER_OP) {
      this.#add({ kind: "seen", opId: this.#o.newId(), ids: fresh.slice(i, i + SEEN_PER_OP), introduced: introduces && i === 0, sent: false });
    }
    this.#rebuild();
    this.#flush();
  };

  #add(op: Op): void {
    this.#ops.set(op.opId, op);
  }

  #letGo(): void {
    for (const stop of this.#stops) stop();
    this.#stops = [];
    this.#chat = undefined;
    this.#frame = undefined;
    this.#book = EMPTY;
    this.#seenHere.clear();
    this.#introducedHere = false;
    // seen ops are this account's; a claim the screen made waits in core/stickers/claims for the next link
    this.#ops.clear();
    this.#stopTimer();
    this.#tries = 0;
  }

  /** What the connection says now: an older Sylo has no book; a connection that takes it is where every op waiting goes. */
  #check(): void {
    const chat = this.#chat;
    if (!chat) return;
    if (chat.getSnapshot().isOpen && !chat.takesStickers && this.#book.ready) {
      this.#frame = undefined;
      this.#book = EMPTY;
      this.#tell();
    }
    this.#takeClaims();
    this.#flush();
  }

  #takeClaims(): void {
    const claimed = new Set([...this.#ops.values()].flatMap((op) => (op.kind === "claim" ? [op.id] : [])));
    for (const id of this.#o.claims.pending()) {
      if (this.#frame?.earned.some((each) => each.id === id)) {
        this.#o.claims.settled(id);
        continue;
      }
      if (!claimed.has(id)) this.#add({ kind: "claim", opId: this.#o.newId(), id, sent: false });
    }
  }

  /** Sends every op not on its way, where the connection takes them (and no wait after a passing refusal is running). */
  #flush(): void {
    const chat = this.#chat;
    if (!chat?.takesStickers || this.#timer !== undefined) return;
    for (const op of [...this.#ops.values()]) {
      if (op.sent || !this.#ops.has(op.opId)) continue;
      op.sent = true;
      const sent = op.kind === "seen" ? chat.markStickersSeen(op.opId, op.ids, op.introduced ? true : undefined) : chat.claimSticker(op.opId, op.id);
      if (!sent) this.#settle(op);
    }
  }

  #heard(event: StickersEvent): void {
    if (event.kind === "stickers") {
      this.#read();
      return;
    }
    const op = this.#ops.get(event.opId);
    if (!op) return;
    op.sent = false;
    if (event.outcome === "done") {
      this.#tries = 0;
      this.#settle(op);
    } else if (event.outcome === "offline") {
      // sent again as the next connection opens (#check)
    } else if (event.outcome === "unsupported") {
      // an older Sylo: a seen goes nowhere; a claim waits for a Sylo that takes it
      if (op.kind === "seen") this.#settle(op);
    } else if (event.code !== undefined && PASSING.has(event.code)) {
      this.#retryLater();
    } else {
      this.#settle(op);
    }
  }

  #settle(op: Op): void {
    this.#ops.delete(op.opId);
    if (op.kind === "claim") this.#o.claims.settled(op.id);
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

  /** The chat's latest `stickers`: kept in place of the last. A closed connection keeps the last. */
  #read(): void {
    const frame = this.#chat?.stickers;
    if (frame === undefined) return;
    this.#frame = frame;
    for (const each of frame.earned) if (each.seen) this.#seenHere.delete(each.id);
    if (frame.introduced) this.#introducedHere = false;
    this.#takeClaims();
    this.#rebuild();
  }

  #rebuild(): void {
    const frame = this.#frame;
    if (!frame) return;
    const now = this.#o.currentSpecies();
    const earned: EarnedSticker[] = frame.earned.map((each) => ({
      id: each.id,
      at: each.at,
      seen: each.seen || this.#seenHere.has(each.id),
      ...(each.quiet ? { quiet: true } : {}),
      species: each.species !== undefined && this.#o.species.includes(each.species) ? (each.species as Species) : now,
    }));
    this.#book = { ready: true, earned, offered: frame.offered, introduced: frame.introduced || this.#introducedHere };
    this.#tell();
  }

  #tell(): void {
    for (const listener of this.#listeners) listener();
  }
}
