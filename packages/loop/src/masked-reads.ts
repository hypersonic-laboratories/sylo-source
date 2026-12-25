// A CARD NUMBER TYPED IN CHAT NEVER REACHES A MODEL (docs/architecture/loop-modes.md, "Lab has no gates": what is secret is no gate, so this holds in every mode).
//
// The message a store keeps and a device shows is the person's own, as they typed it. What is read FOR A MODEL is not: the turns, the tasks and every background reader (the sweep, the
// journal, the search index, the passes that title or sum up a chat) take the transcript, the queue and a task's mail through this view, which hands over each message of the person's with
// its payment numbers replaced by a fixed mark (`maskPaymentNumbers`). Code still knows one was typed, because the mark is itself a payment number to `isPaymentNumber`: the Wallet line is
// said and no note is kept, as before. Nothing is written through the view but what the reader writes itself, and it never writes a message of the person's.

import { maskPaymentNumbers } from "./keep.ts";

/** The reads that answer messages, or a task's mail, with their words: of a transcript (`latest`, `bySeqs`, `byId`, `around`, `newest`, `older`), a queue and a task's mail (`pending`). */
const MASKED = ["latest", "bySeqs", "byId", "around", "newest", "older", "pending"] as const;

/** What a read may answer, as far as this file looks into it: a message's or a letter's writer and words, the words a reply quotes, and a stretch's list. */
interface Looked {
  readonly from?: unknown;
  readonly text?: unknown;
  readonly replyTo?: unknown;
  readonly quote?: unknown;
  readonly selected?: unknown;
  readonly messages?: unknown;
}

const isObject = (value: unknown): value is Looked => typeof value === "object" && value !== null;

const maskedWords = (words: unknown): unknown => (typeof words === "string" ? maskPaymentNumbers(words) : words);

/** What a reply quotes of the message it answers, masked: its short quote, and the words the person selected; itself when neither holds a payment number. */
function maskedReply(replyTo: unknown): unknown {
  if (!isObject(replyTo)) {
    return replyTo;
  }
  const quote = maskedWords(replyTo.quote);
  const selected = maskedWords(replyTo.selected);
  if (quote === replyTo.quote && selected === replyTo.selected) {
    return replyTo;
  }
  return { ...replyTo, quote, ...(selected === undefined ? {} : { selected }) };
}

/** One message, or one letter of a task's mail: the person's with its words and the words it quotes masked, anything else (and a message that holds no payment number) as it is. */
function maskedOne(value: unknown): unknown {
  if (!isObject(value) || value.from !== "person") {
    return value;
  }
  const { text, replyTo } = value;
  const words = maskedWords(text);
  const quoted = maskedReply(replyTo);
  return words === text && quoted === replyTo
    ? value
    : { ...value, ...(words === text ? {} : { text: words }), ...(quoted === replyTo ? {} : { replyTo: quoted }) };
}

function maskedAll(found: readonly unknown[]): readonly unknown[] {
  const masked = found.map(maskedOne);
  return masked.every((each, at) => each === found[at]) ? found : masked;
}

/**
 * What a read answered, as work for a model takes it: a message, a list of them, or a stretch of the transcript that holds its list as `messages` (`Around`, `Older`), each message of
 * the person's masked (`withoutPaymentNumbers` does this to every read of a store; a reader that must not wait a step longer for its read than the store takes calls it on the answer).
 */
export function withoutPaymentNumbersIn<R>(found: R): R {
  return maskedRead(found) as R;
}

function maskedRead(found: unknown): unknown {
  if (Array.isArray(found)) {
    return maskedAll(found);
  }
  if (isObject(found) && Array.isArray(found.messages)) {
    const messages = maskedAll(found.messages);
    return messages === found.messages ? found : { ...found, messages };
  }
  return maskedOne(found);
}

/** The mark a view answers for itself, so the view of a view is itself. Asked of the object each time: this module holds nothing between calls. */
const isView = (store: object): boolean => Reflect.get(store, Symbol.for("sylo.masked-reads.view")) === true;

/**
 * `store` (a transcript, a queue or a task's mail) as work for a model reads it: every message of the person's that a read answers has its payment numbers masked, in its words and
 * in the words it quotes. Your Sylo's own messages are a model's writing and come back as they are, as does a message that holds no payment number (the same object). Every other
 * member is the store's own, so a write goes through unchanged. The view of a view is itself.
 */
export function withoutPaymentNumbers<T extends object>(store: T): T {
  if (isView(store)) {
    return store;
  }
  // The view stands on an object of its own whose prototype is the store, so it may answer a member with another value than the store's whatever the store's own
  // properties allow (one that cannot be written or redefined must otherwise be answered as it is). Each member is read from the store and called on it.
  return new Proxy(Object.create(store) as T, {
    get(_, key) {
      if (key === Symbol.for("sylo.masked-reads.view")) {
        return true;
      }
      const member: unknown = Reflect.get(store, key, store);
      if (typeof member !== "function") {
        return member;
      }
      if (typeof key !== "string" || !(MASKED as readonly string[]).includes(key)) {
        return member.bind(store);
      }
      return async (...args: unknown[]): Promise<unknown> => maskedRead(await member.apply(store, args));
    },
  });
}

/**
 * `host` (what the turns or the tasks stand on) with the stores named in `stores` read through `withoutPaymentNumbers`; every other member is the host's own, read from it each time
 * as before. The turns and the tasks take their host through this themselves, so no host can hand them a card number by forgetting to. A function of the host is called on the
 * view (its `this` is the view, which reads every member from the host), so a host whose functions use private fields of a class must bind them; the hosts are plain objects.
 */
export function readingMasked<H extends object>(host: H, stores: readonly (keyof H & string)[]): H {
  return new Proxy(Object.create(host) as H, {
    get(_, key) {
      const member: unknown = Reflect.get(host, key, host);
      return typeof key === "string" && (stores as readonly string[]).includes(key) && isObject(member) ? withoutPaymentNumbers(member) : member;
    },
  });
}
