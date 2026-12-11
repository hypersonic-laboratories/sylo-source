/**
 * The person's messages your Sylo has not taken yet, kept on this device until it has (client protocol, rule 19), so a message written with no connection is
 * not lost when the system kills the app, the tab reloads or the desktop app quits before it went. One slot of the sealed cache (core/cache: sealed to this
 * device's keys, wiped with the rest at sign-out and for another account), written the moment the queue changes, and before a new message's frame goes on the
 * wire. The next launch takes each back under its own `clientMessageId`, which your Sylo stores once (rule 18): one written within a day goes again by
 * itself, an older one is shown not sent for the person to Retry or Delete. A ghost chat's words never come here: they are never in the queue.
 *
 *   const stop = keepOutbox(store);   // ./use-chat.ts, for as long as the chat lives
 *   keepEarly(held);                  // features/chat/live-chat.ts: the words written before a chat linked
 */
import type { Pending } from "@sylo/protocol/client/session";
import { dropCached, isCacheOpen, onCacheOpen, onCacheWipe, readCached, writeCached } from "../cache/cache.ts";

export const OUTBOX_SLOT = "outbox";
export const OUTBOX_VERSION = 1;
/**
 * How far from now a kept message may have been written and still go by itself: a day. An attachment no message names is let go of after one (rule 552), and
 * a card is not drawn from what was kept a day on (the session's `OPEN_KEEP_MS`); past it, the person decides.
 */
export const OUTBOX_FRESH_MS = 24 * 60 * 60 * 1000;
/** The JSON size past which the newest kept messages are left out: the cache refuses a slot over 1 MB once sealed, and would drop what it held. */
export const OUTBOX_BYTES = 900_000;

/** One kept message: as the session queued it, and when this device first held it (ms). */
export interface KeptSend extends Pending {
  readonly at: number;
}

interface KeptOutbox {
  readonly v: typeof OUTBOX_VERSION;
  readonly sends: readonly unknown[];
}

/** What a chat gives the outbox and takes back from it (./store.ts). */
export interface OutboxChat {
  watchOutbox(listener: (outbox: { readonly pending: readonly Pending[]; readonly unsent: readonly Pending[] }) => void): () => void;
  restoreOutbox(fresh: readonly unknown[], stale: readonly unknown[]): void;
}

interface Binding {
  readonly chat: OutboxChat;
  readonly now: () => number;
  pending: readonly Pending[];
  unsent: readonly Pending[];
  /** When this device first held each message, by id: what the next launch reads its age from. */
  readonly stamps: Map<string, number>;
  /** Whether the slot was read and handed to the chat: nothing is written over it before, or a launch's own writes would take the last one's place. */
  restored: boolean;
  /** The cache was wiped (sign-out, another account): this chat is the last owner's, and nothing of it is written or taken back again. */
  dead: boolean;
}

/** Words written before a chat linked (features/chat/live-chat.ts), in order. */
let early: readonly KeptSend[] = [];
/** The ids of the early words the slot was last written with while no chat was bound: what a write with no chat puts the current ones in place of. */
let earlyWritten: ReadonlySet<string> = new Set();
/** The one chat whose queue is kept. */
let bound: Binding | undefined;
let listening = false;

const isKeptOutbox = (value: unknown): value is KeptOutbox =>
  typeof value === "object" && value !== null && Reflect.get(value, "v") === OUTBOX_VERSION && Array.isArray(Reflect.get(value, "sends"));

/** A kept value's id, when it has one to be told apart by. */
function idOf(value: unknown): string | undefined {
  const frame = typeof value === "object" && value !== null ? Reflect.get(value, "frame") : undefined;
  const id = typeof frame === "object" && frame !== null ? Reflect.get(frame, "clientMessageId") : undefined;
  return typeof id === "string" ? id : undefined;
}

function atOf(value: unknown): number | undefined {
  const at = typeof value === "object" && value !== null ? Reflect.get(value, "at") : undefined;
  return typeof at === "number" && Number.isFinite(at) ? at : undefined;
}

/** What the slot holds, each as it was written: the session reads each again as the codec reads a frame before it takes one (`keptPending`). */
function readKept(): readonly unknown[] {
  return readCached(OUTBOX_SLOT, isKeptOutbox)?.sends ?? [];
}

const sent = (pending: Pending, at: number): KeptSend => ({
  frame: pending.frame,
  text: pending.text,
  ...(pending.thread === undefined ? {} : { thread: pending.thread }),
  at,
});

/** The bound chat's messages as they are kept: the queue in order, then those shown not sent, each with the time this device first held it. */
function fromChat(binding: Binding): KeptSend[] {
  const now = binding.now();
  const stamp = (id: string): number => {
    const at = binding.stamps.get(id) ?? early.find((each) => each.frame.clientMessageId === id)?.at ?? now;
    binding.stamps.set(id, at);
    return at;
  };
  const sends = [
    ...binding.pending.map((pending) => sent(pending, stamp(pending.frame.clientMessageId))),
    ...binding.unsent.map((pending) => sent(pending, stamp(pending.frame.clientMessageId))),
  ];
  const held = new Set(sends.map((each) => each.frame.clientMessageId));
  for (const id of [...binding.stamps.keys()]) {
    if (!held.has(id)) {
      binding.stamps.delete(id);
    }
  }
  return sends;
}

/** `first`, then whatever of `then` has an id `first` does not. */
function union(first: readonly unknown[], then: readonly KeptSend[]): unknown[] {
  const ids = new Set(first.map(idOf));
  return [...first, ...then.filter((each) => !ids.has(each.frame.clientMessageId))];
}

/** Writes what is kept now, in place of what the slot held; with nothing to keep, the slot goes. */
function write(): void {
  if (!isCacheOpen()) {
    return;
  }
  let sends: unknown[];
  if (bound !== undefined) {
    if (!bound.restored || bound.dead) {
      return;
    }
    sends = union(fromChat(bound), early);
  } else {
    // no chat yet: what the slot holds stays, the early words in place of those it was last written with
    sends = union(
      readKept().filter((each) => !earlyWritten.has(idOf(each) ?? "")),
      early,
    );
  }
  earlyWritten = new Set(early.map((held) => held.frame.clientMessageId));
  // past the slot's bound the newest are left out: those written first have waited longest, and go first
  while (sends.length > 0 && new TextEncoder().encode(JSON.stringify({ v: OUTBOX_VERSION, sends })).byteLength > OUTBOX_BYTES) {
    sends = sends.slice(0, -1);
  }
  if (sends.length === 0) {
    dropCached(OUTBOX_SLOT);
  } else {
    writeCached(OUTBOX_SLOT, { v: OUTBOX_VERSION, sends });
  }
}

/** Hands what the slot holds to the bound chat, once: one written within a day goes again, an older one is shown not sent. */
function restore(binding: Binding): void {
  if (binding.restored || binding.dead || !isCacheOpen()) {
    return;
  }
  binding.restored = true;
  const now = binding.now();
  // the words written before the chat linked go from where they are held, with all they carry (features/chat/live-chat.ts)
  const held = new Set(early.map((each) => each.frame.clientMessageId));
  const fresh: unknown[] = [];
  const stale: unknown[] = [];
  for (const value of readKept()) {
    const id = idOf(value);
    if (id === undefined || held.has(id)) {
      continue;
    }
    // a time that can't be read is an age that can't be told: the person decides
    const at = atOf(value);
    binding.stamps.set(id, at ?? 0);
    (at !== undefined && Math.abs(now - at) <= OUTBOX_FRESH_MS ? fresh : stale).push(value);
  }
  binding.chat.restoreOutbox(fresh, stale);
  write();
}

/**
 * Hears the cache once: the words held before it opened are kept when it does; and a wipe (signing out, another account) makes the held words and the
 * bound chat the last owner's, so nothing of them reaches the next owner's shelf.
 */
function listen(): void {
  if (listening) {
    return;
  }
  listening = true;
  // words written before the cache opened, with no chat yet, are kept once it does
  onCacheOpen(() => {
    if (bound === undefined && early.length > 0) {
      write();
    }
  });
  onCacheWipe(() => {
    early = [];
    earlyWritten = new Set();
    if (bound !== undefined) {
      bound.dead = true;
    }
  });
}

/**
 * Keeps `chat`'s messages your Sylo has not taken on the device, at once on every change, and gives it back what the last launch kept, as soon as the cache
 * is open. Returns the way to stop.
 */
export function keepOutbox(chat: OutboxChat, now: () => number = Date.now): () => void {
  listen();
  const binding: Binding = { chat, now, pending: [], unsent: [], stamps: new Map(), restored: false, dead: false };
  bound = binding;
  const unwatch = chat.watchOutbox(({ pending, unsent }) => {
    const retried = new Set(binding.unsent.map((each) => each.frame.clientMessageId));
    // a message the person sent again from "Not sent" is a day younger: it goes by itself after a kill like any new one
    for (const { frame } of pending) {
      if (retried.has(frame.clientMessageId)) {
        binding.stamps.delete(frame.clientMessageId);
      }
    }
    binding.pending = pending;
    binding.unsent = unsent;
    if (bound === binding) {
      write();
    }
  });
  const stopOpen = onCacheOpen(() => restore(binding));
  return () => {
    unwatch();
    stopOpen();
    if (bound === binding) {
      bound = undefined;
    }
  };
}

/** Keeps the words written before a chat linked (features/chat/live-chat.ts) with the rest, at once: all of them, in order; none once a chat has them. */
export function keepEarly(sends: readonly KeptSend[]): void {
  listen();
  early = sends;
  write();
}
