// The quick replies your Sylo offered, and which of the person's messages are taps on one (the commands spec, rule 169; the client protocol, rule 269).
//
// A tap on a `Button`, an `Option`, an `@Reply` or a fare or stay sends its label as an ordinary message, so the words of a message say nothing of whether the person
// typed them or tapped them. A label is written by a turn, and a turn that read a page can write a label that carries what the page said, so a tap on one states
// nothing the person said. The server therefore decides where a message came from once, as it arrives, and keeps it on the message (`PersonMessage.tapped`):
//
// - a device of `TAPPED_MINOR` or later says which message's button it tapped, and a message without that is typed, whatever it says;
// - an older device (every store build before it) sends a tap as plain text, so a message whose words are a label your Sylo offered is a tap.
//
// Two records answer those, and neither can be pushed out by what a later reply offers:
//
// - `messages`, for a device that names the message it tapped: one entry per offering message, whether the work that wrote it was clear of outside content. A
//   message it no longer holds is read as outside, never as clear.
// - two filters of labels, for words alone: every label ever offered (`offered`) and every label ever offered by work that could have been steered by outside content
//   (`outside`), each a Bloom filter, which keeps every label it was given until the thread or message that offered it is erased (below) and never misses one it holds (it
//   can only claim one it was not given). Words not in `offered` were never a label, so they were typed. Words in `outside` are a tap on an outside offer, or are read as one. Words in `offered` alone were offered by clear work
//   only: where the transcript can be read, it is searched for the message that offers them, and words no message offers were typed after all; where it cannot be read
//   (a sealed Sylo that has no keys yet after waking), they are a tap on a clear offer, the cautious reading, since a tap states nothing the person said.
//
// A label is offered before any device can show it: a reply streams to the devices as deltas, and a device draws each `Button` as soon as its line ends, so the words
// of every delta are offered (`streamed`, called for each delta frame before it is sent) with the same mark the commit will give, and the message's id is recorded as soon
// as its first label is on the way. Nothing reaches a device that the filters do not already hold. What was offered and then dropped or rewritten before the commit stays in
// the filters (they are add-only): from outside work it reads as outside, from clear work as typed once no message offers it, and both are right.
//
// The filters stay in clear storage on a sealed Sylo (they are consulted before the keys are held, which a tap that arrives first needs), and so they hold no words: where a
// label's bits fall is a keyed PRF of it (`tap-prf.ts`) under a key derived from the deployment's own secret and never stored beside them, so someone who can read the
// object's storage, a backup or an export can test no guessed label for membership. They forget with the words: erasing a thread or deleting a message empties them, and
// they are made again from the transcript that remains (`forget`, `seed`), so a label of an erased thread no longer matches.
//
// What the filters hold of the past is made once from the transcript (`seed`): every message written before they were kept counts as outside, since nothing is known
// of what wrote it. Until that has been done, words are read as a tap on an outside offer rather than guessed to be typed. Filters made under another key, or none (the
// first version placed labels with no key), are dropped and made again the same way.

import type { TranscriptStore } from "@sylo/loop/store";
import { MAX_TEXT } from "@sylo/protocol/client/frames";
import { uiStreamedTapWords, uiTapWords } from "@sylo/protocol/client/ui";
import { fold } from "./details-stated.ts";
import { hex64, sipHash24 } from "./tap-prf.ts";

/**
 * The mark the commit will give the words of a streamed delta, read now: the turn's own `limited` for a turn's frame, the task's for a task's, and outside for a frame that names
 * neither (work whose source is not named is outside, as `offerFromTask` reads it), since `limited` fails closed for work it does not know.
 */
export function streamsOutside(frame: { readonly turn?: string; readonly runId?: string }, limited: (kind: "turn" | "run", id: string) => boolean): boolean {
  if (frame.turn !== undefined) {
    return limited("turn", frame.turn);
  }
  return frame.runId === undefined || limited("run", frame.runId);
}

/** The record's key in this object's storage. */
export const TAP_OFFERS_KEY = "taps.offers";
/** The key of the filter of the labels ever offered, and of the labels ever offered by outside work: each with the number of its part. */
const OFFERED_KEY = "taps.filter.offered";
const OUTSIDE_KEY = "taps.filter.outside";
/** The key that says the filters hold the transcript's past too (`seed`). */
const SEEDED_KEY = "taps.seeded";
/** The key that says which key the filters were placed under: a check value of it, never the key. */
const KEYED_KEY = "taps.keyed";
/** The most offering messages kept in the record of what each was written by: the newest, the clear ones leaving first. */
const MOST = 1000;
/** A filter is this many parts of this many bytes, so an offer rewrites only the parts its labels fall in. */
const PARTS = 64;
const PART_BYTES = 4096;
const PART_BITS = PART_BYTES * 8;
/** The bits each label sets in its part. */
const BITS = 4;
/** The replies kept as they stream, and the most of one kept: a message is at most `MAX_TEXT` long, and the device's frame carries no more than that, so the cap is never met. */
const FLIGHT_MOST = 32;
/** The ids of let-go streams kept (ids only, a few bytes each). */
const GONE_MOST = 1024;
/**
 * How long a reply that is streaming may say nothing before it is taken for dead (the turn gave way, its commit failed or its run ended, none of which tells this): it then holds
 * no place among the replies kept, and a let-go one stops making unnamed words read as outside. A reply that streams says something every few seconds.
 */
const FLIGHT_IDLE_MS = 15 * 60_000;
const FLIGHT_CAP = 4 * MAX_TEXT;
/** How long a seed that failed waits before it is tried again, doubling with each failure in a row up to the longest wait. */
const RETRY_FIRST_MS = 10_000;
const RETRY_LONGEST_MS = 600_000;

/** The storage this keeps its record in: the object's synchronous key-value storage. */
export interface TapStorage {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): void;
}

/** A message of your Sylo's as the person's screen holds it: what a tap on one of its quick replies is judged by. */
export interface OfferingMessage {
  readonly messageId: string;
  readonly text: string;
}

/**
 * Your Sylo's messages, newest first, a batch at a time, from the whole transcript: none is out of reach, however long ago it was written. It rejects when they cannot
 * be read (a store without its keys).
 */
export type TapView = () => AsyncIterable<readonly OfferingMessage[]>;

/**
 * Your Sylo's messages from the whole transcript, newest first, a stretch of `stretch` messages (of either of you) at a time, only the batches that hold one of
 * your Sylo's: what a device can show a quick reply of, however old, since its history goes back as far as the transcript does. Rejects when the transcript cannot
 * be read (a sealed Sylo without keys).
 */
export async function* syloMessages(transcript: Pick<TranscriptStore, "older">, stretch: number): AsyncGenerator<readonly OfferingMessage[]> {
  let before: number | undefined;
  for (;;) {
    const read = await transcript.older(before, stretch);
    const mine = read.messages.flatMap((message) => (message.from === "sylo" ? [{ messageId: message.messageId, text: message.text }] : []));
    if (mine.length > 0) {
      yield mine;
    }
    if (!read.more || read.lowest === undefined) {
      return;
    }
    before = read.lowest;
  }
}

/** What a tap's label was offered by: work clear of outside content (`own`), or any other (`outside`). */
export type TapMark = "own" | "outside";

type Entry = readonly [hash: string, outside: 0 | 1];

/** A label in the form two labels are compared in: folded, in single spaces. */
function formOf(words: string): string {
  return fold(words).replace(/\s+/gu, " ").trim();
}

/** The labels in some words, each in the form two labels are compared in. */
function formsIn(words: readonly string[]): string[] {
  return [...new Set(words.map(formOf).filter((form) => form !== ""))];
}

/** The labels a committed message offers, each in the form two labels are compared in. */
function formsOf(text: string): string[] {
  return formsIn(uiTapWords(text));
}

/** A reply as it streams: all of its words a device has so far, the labels they offer, and whether they went out as outside work's. */
interface Flight {
  text: string;
  readonly forms: Set<string>;
  outside: boolean;
  /** When it last had words. */
  at: number;
}

/** Two 32-bit mixes of a text: for the ids of messages, which are random and hold no words, so nothing here is keyed. */
function mix(text: string): readonly [number, number] {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b + code, 0x85ebca6b) ^ (b >>> 13);
  }
  return [a >>> 0, b >>> 0];
}

/** A short digest of a message's id, to keep a record small: two 32-bit mixes joined. Two ids that share one are read as one, which only ever reads a message as a tap. */
function hashOf(text: string): string {
  const [a, b] = mix(text);
  return `${a.toString(16)}${b.toString(16)}.${text.length.toString(36)}`;
}

/**
 * Where labels are placed: a keyed PRF of the label, with the key as soon as it is held. Before that nothing is placed and everything is claimed, which only ever reads
 * words as a tap; what was offered meanwhile is placed the moment the key arrives. (A Sylo derives its key as it starts, before any message, so this is a guard.)
 */
class Placing {
  #key: Uint8Array | undefined;
  readonly #waiting: (() => void)[] = [];

  get keyed(): boolean {
    return this.#key !== undefined;
  }

  /** Holds `key`. */
  use(key: Uint8Array): void {
    this.#key = key;
  }

  /** Does what waited for the key. */
  release(): void {
    for (const wait of this.#waiting.splice(0)) {
      wait();
    }
  }

  /** What the filters were placed under, as a check that is not the key: a PRF of a fixed word under it. */
  check(): string | undefined {
    return this.#key === undefined ? undefined : hex64(sipHash24(this.#key, new TextEncoder().encode("check")));
  }

  /** Two 32-bit numbers placing `form`, undefined before the key is held. */
  of(form: string): readonly [number, number] | undefined {
    if (this.#key === undefined) {
      return undefined;
    }
    const hash = sipHash24(this.#key, new TextEncoder().encode(form));
    return [hash.lo, hash.hi];
  }

  /** Runs `then` once the key is held. */
  whenKeyed(then: () => void): void {
    this.#waiting.push(then);
  }
}

function entriesOf(value: unknown): Entry[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is Entry => Array.isArray(entry) && typeof entry[0] === "string" && (entry[1] === 0 || entry[1] === 1))
    : [];
}

/** The newest `MOST` of `held`, oldest first; what goes is the oldest clear entries (`0`) before any outside one (`1`), so an outside mark is the last thing the record forgets. */
function newest(held: ReadonlyMap<string, 0 | 1>): Entry[] {
  const all = [...held];
  let surplus = all.length - MOST;
  if (surplus <= 0) {
    return all;
  }
  const kept = all.filter((entry) => {
    if (surplus > 0 && entry[1] === 0) {
      surplus -= 1;
      return false;
    }
    return true;
  });
  return kept.slice(kept.length - MOST);
}

/**
 * Which labels it was given, in a fixed space: a label that was given is always found, and one that was not is found only by chance. Nothing is taken out label by label,
 * so what a flood of later labels does is make chance likelier, never lose a label; it is emptied whole (`clear`) when the words it was made from are erased. Kept in `PARTS`
 * values of the storage, so adding a few labels writes a few of them. Where a label falls is a keyed PRF of it (`Placing`), so the storage says nothing of the labels.
 */
class Seen {
  readonly #kv: TapStorage;
  readonly #key: string;
  readonly #placing: Placing;

  constructor(kv: TapStorage, key: string, placing: Placing) {
    this.#kv = kv;
    this.#key = key;
    this.#placing = placing;
  }

  /** The part `at`: none when it was never written, and all ones when it is there and is not a part (damaged, or written by a version that sized it otherwise): it then claims every label, which only ever reads one as a tap. */
  #part(at: number): Uint8Array | undefined {
    const value: unknown = this.#kv.get(`${this.#key}.${at}`);
    if (value === undefined) {
      return undefined;
    }
    return value instanceof Uint8Array && value.length === PART_BYTES ? value : new Uint8Array(PART_BYTES).fill(0xff);
  }

  #bits(form: string): { readonly at: number; readonly bits: number[] } | undefined {
    const placed = this.#placing.of(form);
    if (placed === undefined) {
      return undefined;
    }
    const [a, b] = placed;
    return { at: a % PARTS, bits: Array.from({ length: BITS }, (_, i) => (((a >>> 6) + Math.imul(i, b | 1)) >>> 0) % PART_BITS) };
  }

  /** Whether `form` was given: every label, before the key is held. */
  has(form: string): boolean {
    const placed = this.#bits(form);
    if (placed === undefined) {
      return true;
    }
    const part = this.#part(placed.at);
    return part !== undefined && placed.bits.every((bit) => ((part[bit >>> 3] ?? 0) & (1 << (bit & 7))) !== 0);
  }

  add(forms: readonly string[]): void {
    if (!this.#placing.keyed) {
      this.#placing.whenKeyed(() => this.add(forms));
      return;
    }
    const parts = new Map<number, Uint8Array>();
    for (const form of forms) {
      const placed = this.#bits(form);
      if (placed === undefined) {
        continue;
      }
      let part = parts.get(placed.at);
      if (part === undefined) {
        part = new Uint8Array(this.#part(placed.at) ?? new Uint8Array(PART_BYTES));
        parts.set(placed.at, part);
      }
      for (const bit of placed.bits) {
        part[bit >>> 3] = (part[bit >>> 3] ?? 0) | (1 << (bit & 7));
      }
    }
    for (const [at, part] of parts) {
      this.#kv.put(`${this.#key}.${at}`, part);
    }
  }

  /** Empties it: no label is found until it is given again. */
  clear(): void {
    for (let at = 0; at < PARTS; at += 1) {
      this.#kv.delete(`${this.#key}.${at}`);
    }
  }
}

export class TapOffers {
  readonly #kv: TapStorage;
  readonly #view: TapView | undefined;
  readonly #readable: () => boolean;
  readonly #placing = new Placing();
  readonly #offered: Seen;
  readonly #outside: Seen;
  readonly #now: () => number;
  #seeding: Promise<void> | undefined;
  /** Counts the times the filters were emptied (`forget`), so a seed that was walking the transcript meanwhile adds nothing it read before and ends unfinished. */
  #generation = 0;
  /** A seed that failed is not tried again before `#retryAt`, and the wait doubles with each failure in a row, so a transcript that cannot be walked is not walked per message. */
  #retryAt = 0;
  #failures = 0;
  /** The replies being streamed now, the one that last had words newest last: the words each device has so far. */
  readonly #flight = new Map<string, Flight>();
  /**
   * The replies whose words were let go while they streamed (more streams at once than are kept), each with when it last had words: their next words cannot be read, so the message
   * reads as outside and every tap on it that names it is judged so, and while one is still streaming (it has not committed, and has not been silent for `FLIGHT_IDLE_MS`) words
   * that no label was found for are read as outside too, since a label it drew after it was let go may be what they are (`#wordsOf`).
   */
  readonly #gone = new Map<string, number>();

  /**
   * `view` reads your Sylo's messages from the transcript, and `readable` says whether it can be read now (a sealed Sylo can only once it holds keys). Without a view
   * there is no transcript to search: the filters are all there is.
   */
  constructor(kv: TapStorage, view?: TapView, readable: () => boolean = () => true, now: () => number = Date.now) {
    this.#now = now;
    this.#kv = kv;
    this.#view = view;
    this.#readable = readable;
    this.#offered = new Seen(kv, OFFERED_KEY, this.#placing);
    this.#outside = new Seen(kv, OUTSIDE_KEY, this.#placing);
  }

  /**
   * Holds the key the labels are placed under (`tap-prf.ts`). Filters made under another key, or under none (the first version), mean nothing under this one and are dropped
   * with the mark that they hold the past, to be made again from the transcript; what was offered before the key arrived is placed now. Call it as the object starts,
   * before any message is judged or any reply streams.
   */
  use(key: Uint8Array): void {
    this.#placing.use(key);
    const check = this.#placing.check();
    if (this.#kv.get(KEYED_KEY) !== check) {
      this.#offered.clear();
      this.#outside.clear();
      this.#kv.delete(SEEDED_KEY);
      if (check !== undefined) {
        this.#kv.put(KEYED_KEY, check);
      }
      this.#generation += 1;
    }
    this.#placing.release();
  }

  /**
   * The words of a thread or a message were erased: the filters are emptied, and made again from the transcript that remains (`seed`, at the next judgment or now), so a label
   * that only the erased words offered is no longer found. A reply still streaming keeps its labels: a device may be drawing them. Until the filters are made again, words
   * read as a tap on an outside offer, never as typed.
   */
  forget(): void {
    this.#generation += 1;
    this.#offered.clear();
    this.#outside.clear();
    this.#kv.delete(SEEDED_KEY);
    for (const flight of this.#flight.values()) {
      const forms = [...flight.forms];
      this.#offered.add(forms);
      if (flight.outside) {
        this.#outside.add(forms);
      }
    }
  }

  /**
   * Message `messageId` of your Sylo's offers the quick replies in its `text`, written by work that was clear of outside content or not (`outside`). A message
   * that offers none leaves no mark. A label offered both ways stays outside: the newest offer does not clear an older one.
   */
  offer(message: OfferingMessage, outside: boolean): void {
    // The commit replaces what the stream built on every device, and holds what was offered of it already.
    this.#flight.delete(message.messageId);
    this.#gone.delete(message.messageId);
    this.#expire();
    const words = formsOf(message.text);
    if (words.length === 0) {
      return;
    }
    this.#offered.add(words);
    if (outside) {
      this.#outside.add(words);
    }
    this.#mark(message.messageId, outside);
  }

  /** Records the mark of message `messageId` as the newest, and never as clearer than one it already holds. */
  #mark(messageId: string, outside: boolean): void {
    const messages = this.#messages();
    const id = hashOf(messageId);
    const mark = outside || messages.get(id) === 1 ? 1 : 0;
    if (messages.get(id) === mark && [...messages.keys()].at(-1) === id) {
      return;
    }
    messages.delete(id);
    messages.set(id, mark);
    this.#kv.put(TAP_OFFERS_KEY, { messages: newest(messages) });
  }

  /**
   * A delta of a reply, offered before it is sent to any device: the words a device holds of message `messageId` once this frame reaches it, read as the device draws them
   * (`uiStreamedTapWords`, a statement whole once its line ends), are offered with the mark the commit will give, `outside` (work that was not clear of outside content,
   * or that cannot be told). The labels and the message's id are in the record before the frame goes out, so a tap on a `Button` the device draws while the reply streams
   * is judged by what was offered, never read as typed. Call it for every delta frame, in order, before it is sent.
   */
  streamed(delta: { readonly messageId: string; readonly text: string }, outside: boolean): void {
    this.#expire();
    if (this.#gone.has(delta.messageId)) {
      // Its first words were let go: what this adds cannot be read from a tail, so it is not offered; it reads as outside (marked when it was let go), whatever it draws.
      this.#gone.set(delta.messageId, this.#now());
      return;
    }
    let flight = this.#flight.get(delta.messageId);
    const first = flight === undefined;
    if (flight === undefined) {
      flight = { text: "", forms: new Set(), outside, at: this.#now() };
    } else {
      flight.at = this.#now();
      // The newest last: what is let go, if anything must be, is the stream that has said nothing for longest, which is one that ended without a commit and not one still writing.
      this.#flight.delete(delta.messageId);
    }
    this.#flight.set(delta.messageId, flight);
    for (const old of [...this.#flight.keys()].slice(0, Math.max(0, this.#flight.size - FLIGHT_MOST))) {
      this.#flight.delete(old);
      this.#letGo(old);
    }
    flight.text = (flight.text + delta.text).slice(0, FLIGHT_CAP);
    // A statement is whole when its line ends, so the labels a device draws change only when a line does (or at the first words, which may hold a whole block).
    if (!first && !delta.text.includes("\n") && (!outside || flight.outside)) {
      return;
    }
    const all = formsIn(uiStreamedTapWords(flight.text));
    const fresh = all.filter((form) => !flight.forms.has(form));
    const widened = outside && !flight.outside;
    if (fresh.length === 0 && !widened) {
      return;
    }
    flight.outside ||= outside;
    for (const form of fresh) {
      flight.forms.add(form);
    }
    // Every label of the reply so far goes in with the mark it has now: one that went out as clear work's stays offered as it was, and the filter of outside labels takes it too when the work turned out to be outside.
    this.#offered.add(fresh);
    if (flight.outside) {
      this.#outside.add([...flight.forms]);
    }
    this.#mark(delta.messageId, flight.outside);
  }

  /**
   * A reply taken back (a delta that replaces, capability `delta_replace`): what it streamed is no longer read, so the words that follow in the same message start a stream of their own.
   * The labels the taken-back words offered stay offered: an offer is only ever added to.
   */
  retract(messageId: string): void {
    this.#flight.delete(messageId);
  }

  /** A stream whose words are let go: its labels so far stay offered, and the rest of it is not read, so it is outside for good (the mark never gets clearer). */
  #letGo(messageId: string): void {
    this.#gone.delete(messageId);
    this.#gone.set(messageId, this.#now());
    for (const old of [...this.#gone.keys()].slice(0, Math.max(0, this.#gone.size - GONE_MOST))) {
      this.#gone.delete(old);
    }
    this.#mark(messageId, true);
  }

  /** Lets go of the replies that have said nothing for `FLIGHT_IDLE_MS`: the turn gave way, the commit failed or the run ended, so they hold no place and no longer limit what unnamed words read as. */
  #expire(): void {
    const before = this.#now() - FLIGHT_IDLE_MS;
    for (const [id, flight] of this.#flight) {
      if (flight.at < before) {
        this.#flight.delete(id);
      }
    }
    for (const [id, at] of this.#gone) {
      if (at < before) {
        this.#gone.delete(id);
      }
    }
  }

  /**
   * A message a task wrote: its quick replies are as steerable as the task was when it wrote them (`limited` says so for the task `runId`, read now and failing closed
   * for a message that names none).
   */
  offerFromTask(message: OfferingMessage & { readonly runId?: string }, limited: (runId: string) => boolean): void {
    this.offer(message, message.runId === undefined || limited(message.runId));
  }

  /** A line your Sylo says outside any turn (a call's ask, a notice): no work known to be clear wrote it, so what it offers is outside. */
  offerLine(message: OfferingMessage): void {
    this.offer(message, true);
  }

  /**
   * Makes the filters hold the transcript's past, once: every message of your Sylo's that offers quick replies and that the record of messages does not hold as written by
   * clear work counts as outside, as nothing is known of what wrote it (an offer made before this was kept, or one it has since forgotten). It reads the whole
   * transcript, so it needs the transcript to be readable, and it rejects when it cannot read it; what it did not finish is made again by the next call.
   */
  seed(): Promise<void> {
    const view = this.#view;
    if (view === undefined || this.#kv.get(SEEDED_KEY) === true) {
      return Promise.resolve();
    }
    this.#seeding ??= (async () => {
      const generation = this.#generation;
      try {
        for await (const batch of view()) {
          if (!this.#seedBatch(batch, generation)) {
            return;
          }
        }
        if (generation === this.#generation) {
          this.#kv.put(SEEDED_KEY, true);
        }
      } finally {
        this.#seeding = undefined;
      }
    })();
    return this.#seeding;
  }

  /** Adds one batch of the transcript to the filters; false when they were emptied since the walk began (words were erased), so the walk adds no more and is not done. */
  #seedBatch(batch: readonly { readonly messageId: string; readonly text: string }[], generation: number): boolean {
    const clear = this.#messages();
    for (const message of batch) {
      const words = formsOf(message.text);
      if (words.length === 0) {
        continue;
      }
      if (generation !== this.#generation) {
        return false;
      }
      this.#offered.add(words);
      if (clear.get(hashOf(message.messageId)) !== 0) {
        this.#outside.add(words);
      }
    }
    return true;
  }

  /**
   * Where a person's message `text` came from, as it arrives: the mark of the offer it is a tap on, or none when it was typed. `tapped` is the message of your
   * Sylo's whose reply the device says it tapped; `says` is whether the device says so at all (it does from `TAPPED_MINOR`), and a message from one that does and names
   * none is typed. A message that names an offer the record does not hold is a tap on an outside one.
   *
   * From a device that does not say, the words alone are judged, by what was ever offered and never by what is still in view. Words no message ever offered are typed.
   * Words some outside work offered are a tap on an outside offer. Words only clear work offered are a tap on a clear one, once a message that offers them is found in the
   * transcript; words no message offers (the filter claimed them by chance, or the thread that offered them was erased) are typed. Where the transcript cannot be read, the
   * words are a tap on a clear offer, and until the filters hold the transcript's past they are a tap on an outside one: neither is ever read as typed.
   */
  async originOf(text: string, says: boolean, tapped?: string): Promise<TapMark | undefined> {
    if (tapped !== undefined) {
      return this.#messages().get(hashOf(tapped)) === 0 ? "own" : "outside";
    }
    if (says) {
      return undefined;
    }
    const form = formOf(text);
    return form === "" ? undefined : this.#wordsOf(form);
  }

  /** The mark of words alone, by the filters and the transcript behind them. */
  async #wordsOf(form: string): Promise<TapMark | undefined> {
    if (!(await this.#pastKept())) {
      return "outside";
    }
    if (this.#outside.has(form)) {
      return "outside";
    }
    if (!this.#offered.has(form)) {
      // A reply whose words were let go while it streams may have drawn this label since, unread: while one is, nothing no filter holds is read as typed.
      this.#expire();
      return this.#gone.size > 0 ? "outside" : undefined;
    }
    return this.#found(form);
  }

  /** Whether the filters hold the transcript's past, making them hold it first when the transcript can be read. */
  async #pastKept(): Promise<boolean> {
    if (this.#view === undefined || this.#kv.get(SEEDED_KEY) === true) {
      return true;
    }
    if (!this.#readable() || this.#now() < this.#retryAt) {
      return false;
    }
    try {
      // A walk that the words being erased cut short is made again, a few times at most: erasures come one at a time.
      for (let tries = 0; tries < 3 && this.#kv.get(SEEDED_KEY) !== true; tries += 1) {
        await this.seed();
      }
      this.#failures = 0;
      return this.#kv.get(SEEDED_KEY) === true;
    } catch {
      // A walk that failed is not made again for every message that arrives: the wait doubles with each failure in a row, and meanwhile words read as outside, never typed.
      this.#failures += 1;
      this.#retryAt = this.#now() + Math.min(RETRY_LONGEST_MS, RETRY_FIRST_MS * 2 ** Math.min(this.#failures - 1, 16));
      return false;
    }
  }

  /** Words only clear work offered: a tap on a clear offer once a message that offers them is found, typed when none is, and a tap on an outside one when it cannot be searched. */
  async #found(form: string): Promise<TapMark | undefined> {
    // A reply that is still streaming is in no transcript yet: a label on a device's screen is a tap on it, not typed words.
    for (const flight of this.#flight.values()) {
      if (flight.forms.has(form)) {
        return "own";
      }
    }
    if (this.#view === undefined || !this.#readable()) {
      return "own";
    }
    try {
      for await (const batch of this.#view()) {
        if (batch.some((message) => formsOf(message.text).includes(form))) {
          return "own";
        }
      }
    } catch {
      return "outside";
    }
    return undefined;
  }

  #messages(): Map<string, 0 | 1> {
    const value: unknown = this.#kv.get(TAP_OFFERS_KEY);
    const record = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
    return new Map(entriesOf(record.messages));
  }
}
