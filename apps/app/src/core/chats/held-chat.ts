// One chat as this device holds it (the chats spec, rules 21 to 23): the log it checked, one chain of running hashes, and on it the messages it read, each
// checked before its words are shown. What was checked never goes back, whatever a server says later. It asks nobody anything: it is given what a chat's
// object answered, and says how the chat stands and what stands in each place. Everything it holds lies on the device's sealed store (./kept-chats.ts).
import type { ChatLog, ChatMessage, ChatRunPlace, KnownLine } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { ChatNow, ChatRow } from "@sylo/protocol/chat";
import type { TalkNumber } from "../people/talk-keys.ts";
import { sha256 } from "../platform/sha256.ts";
import { nothing, sameBytes } from "./bytes.ts";
import {
  type ChatLines,
  type ChatPair,
  type ChatsCore,
  cardsIn,
  checkLog,
  everyLine,
  type LoggedCard,
  type LogStand,
  type ReadEntry,
  readEntries,
  sameNumber,
} from "./chat-log.ts";
import type { HeldMessage, MessageBody, MessageRow, Shown } from "./messages.ts";
import { type Chain, verdictOf } from "./verdict.ts";

/** How many messages lie together in the store. */
export const HELD_TOGETHER = 100;

/** What a card of the log signed that counts: up to `good`, the `seq` of the newest message that passed under it. */
export interface CardMark extends TalkNumber {
  readonly mine: boolean;
  /** The newest message that ever opened under it here, 0 for none. */
  readonly newest: number;
  readonly good: number;
  /** Past `good`, whether that is only because it can't be said yet (`later`), or because its line isn't borne out here (`line`). */
  readonly past: "later" | "line" | "cut";
}

/** What the store keeps of a chat beside its messages and the log's entries. */
export interface ChatHead {
  /** The first message held, and the running hash before it. */
  readonly low: number;
  readonly before: Uint8Array;
  readonly newest: ChatRunPlace;
  readonly log: ChatLog | null;
  readonly stand: LogStand;
  /** How it stands with entries that came after `log` and weren't taken, until they are given again. */
  readonly left?: LogStand;
  readonly cards: readonly CardMark[];
  /** The highest epoch of a key set this device knew here. */
  readonly epoch: number;
  /** The messages not opened yet, and those with a removal that hasn't passed. */
  readonly closed: readonly number[];
  readonly gone: boolean;
}

/** Where a chat lies in the store. A write that isn't taken gives false, and leaves what was there. */
export interface ChatPlace {
  head(): ChatHead | undefined;
  keepHead(head: ChatHead): boolean;
  /** The messages kept together under a number, each at its `seq`. */
  messages(page: number): readonly HeldMessage[] | undefined;
  keepMessages(page: number, messages: readonly HeldMessage[]): boolean;
  /** Every entry of the log this device took, whole. */
  entries(): readonly Uint8Array[];
  /** Keeps `added` after the first `held` entries. */
  addEntries(held: number, added: readonly Uint8Array[]): boolean;
}

/** Opens a message with the key set of its epoch: the core's answer, `no_set` with none of that epoch here, or `shut` for one that doesn't open. */
export interface ChatOpener {
  open(message: {
    readonly epoch: number;
    readonly from: Uint8Array;
    readonly id: Uint8Array;
    readonly envelope: Uint8Array;
    readonly card: Uint8Array;
  }): { readonly ok: true; readonly message: ChatMessage } | { readonly ok: false; readonly code: string };
}

/** What came of rows given: `hole`, messages between them and those held are still to read; `broken`, they don't fit what this device holds. */
export type Taken = "taken" | "hole" | "broken";

/** What a chat's object said that this device hasn't got. */
export interface Lacking {
  readonly messages: boolean;
  readonly log: boolean;
}

/** Something in the store isn't there or doesn't read: what was read of this chat is read again from its object. */
export class ChatLost extends Error {
  constructor() {
    super("a part of a chat isn't in this device's store");
    this.name = "ChatLost";
  }
}

/** An answer that isn't of the form the spec gives it. */
export class BadAnswer extends Error {
  constructor(what: string) {
    super(`a chat's object answered with ${what}`);
    this.name = "BadAnswer";
  }
}

const NEW_CHAT: ChatHead = {
  low: 1,
  before: nothing(),
  newest: { seq: 0, run: nothing() },
  log: null,
  stand: "whole",
  cards: [],
  epoch: 0,
  closed: [],
  gone: false,
};

type Opened = Extract<MessageBody, { readonly kind: "opened" }>;
type CardName = Pick<CardMark, "mine" | "rotations" | "n">;

const nameOf = ({ mine, rotations, n }: CardName): string => `${mine ? "me" : "other"}.${rotations}.${n}`;
const isCard = (one: CardName, two: CardName): boolean => one.mine === two.mine && sameNumber(one, two);
const newMark = ({ mine, rotations, n }: CardName): CardMark => ({ mine, rotations, n, newest: 0, good: 0, past: "cut" });

/** Whether something of a message is tried again once a key set or the log is here. */
const isWaiting = ({ body, removal }: HeldMessage): boolean => body.kind === "closed" || removal !== undefined;

const pageOf = (seq: number): number => Math.floor((seq - 1) / HELD_TOGETHER);

function bytesOf(text: string | undefined, length?: number): Uint8Array {
  const data = decodeBase64url(text ?? "");
  if (data === undefined || (length !== undefined && data.length !== length)) {
    throw new BadAnswer("bytes of another form");
  }
  return data;
}

export class HeldChat {
  readonly pair: ChatPair;
  readonly #core: ChatsCore;
  readonly #place: ChatPlace;
  #head: ChatHead;
  /** The head as it was last written. */
  #kept: ChatHead;
  #lines: ChatLines;
  #first: readonly KnownLine[] = [];
  #entries: readonly ReadEntry[];
  #raw: readonly Uint8Array[];
  #cards: readonly LoggedCard[] = [];
  readonly #pages = new Map<number, Map<number, HeldMessage>>();
  readonly #changed = new Set<number>();
  #addedAt: number | undefined;
  /** The cards a message opened under since each was asked about. */
  readonly #moved = new Set<string>();
  /** Whether a message is missing before the one at each `seq`, as far as it was looked at. */
  readonly #gaps = new Map<number, boolean>();

  /** The chat as the store has it, held against `lines`, the ones this device knows now. */
  constructor(core: ChatsCore, pair: ChatPair, place: ChatPlace, lines: ChatLines) {
    this.#core = core;
    this.pair = pair;
    this.#place = place;
    this.#head = place.head() ?? NEW_CHAT;
    this.#kept = this.#head;
    this.#raw = place.entries().slice(0, this.#head.log?.n ?? 0);
    if (this.#raw.length !== (this.#head.log?.n ?? 0)) {
      throw new ChatLost();
    }
    this.#entries = readEntries(core, pair, this.#raw);
    this.#lines = lines;
    this.#settle();
    this.takeLines(lines);
  }

  get newest(): ChatRunPlace {
    return this.#head.newest;
  }

  /** The first message held; the ones before it are read with `before` this. */
  get low(): number {
    return this.#head.low;
  }

  /** The newest entry of the log that passed. */
  get log(): ChatLog | null {
    return this.#head.log;
  }

  get stand(): LogStand {
    const { stand, left } = this.#head;
    return stand === "broken" || stand === "stale" ? stand : (left ?? stand);
  }

  /** The highest epoch of a key set known here: the device never seals under a lower one. */
  get epoch(): number {
    return this.#head.epoch;
  }

  /** The other person's account is deleted (rule 26). */
  get gone(): boolean {
    return this.#head.gone;
  }

  /** The cards of the log, and its entries as they came and as they read. */
  get cards(): readonly LoggedCard[] {
    return this.#cards;
  }

  get entries(): readonly ReadEntry[] {
    return this.#entries;
  }

  get raw(): readonly Uint8Array[] {
    return this.#raw;
  }

  get lines(): ChatLines {
    return this.#lines;
  }

  /** The epochs of the messages held that wait for a key set or for the log. */
  get waitingEpochs(): readonly number[] {
    const waiting = this.#head.closed.map((seq) => this.at(seq)).filter(({ body }) => body.kind === "closed" && !body.shut);
    return [...new Set(waiting.map(({ epoch }) => epoch))];
  }

  /** The message at `seq`, one of those held. */
  at(seq: number): HeldMessage {
    const message = seq < this.low || seq > this.newest.seq ? undefined : this.#page(pageOf(seq)).get(seq);
    if (message === undefined) {
      throw new ChatLost();
    }
    return message;
  }

  /** The running hash after `seq` on this device's own chain, or nothing for a place it doesn't reach. */
  runAt(seq: number): Uint8Array | undefined {
    if (seq === this.low - 1) {
      return this.#head.before;
    }
    return seq < this.low || seq > this.newest.seq ? undefined : this.at(seq).run;
  }

  /** The chain as a card is asked about on it. */
  get chain(): Chain {
    return {
      newest: this.newest,
      hashes: (from, to) => Array.from({ length: Math.max(0, to - from) }, (_, index) => this.at(from + 1 + index).hash),
      under: (card, to) => this.#under(card, to),
    };
  }

  /** The lines this device knows moved, or are looked at anew: the log kept is held against them, and each card asked about again (rule 21). */
  takeLines(lines: ChatLines): LogStand {
    this.#lines = lines;
    const { log, stand } = this.#head;
    if (log !== null && stand !== "broken") {
      const checked = checkLog(this.#core, this.pair, log, [], lines);
      this.#head = { ...this.#head, log: checked.log, stand: checked.stand };
    }
    this.#judge("all");
    this.#keep();
    return this.stand;
  }

  /** Takes the log's entries after the newest one held, as `/log` or the socket gave them, `n` the first one's number, and opens what waited for them. */
  takeEntries(n: number, entries: readonly string[], opener: ChatOpener): LogStand {
    const held = this.#raw.length;
    const { log } = this.#head;
    if (this.stand === "broken") {
      return "broken";
    }
    const given = entries.map((entry) => bytesOf(entry));
    const known = given.slice(0, Math.max(0, held + 1 - n));
    if (!known.every((entry, at) => sameBytes(entry, this.#raw[n - 1 + at] ?? nothing()))) {
      return this.#broken();
    }
    const added = given.slice(known.length);
    if (n > held + 1 || added.length === 0) {
      return this.stand;
    }
    const checked = checkLog(this.#core, this.pair, log, added, this.#lines);
    const taken = added.slice(0, checked.taken);
    this.#addedAt ??= held;
    this.#raw = [...this.#raw, ...taken];
    this.#entries = [...this.#entries, ...readEntries(this.#core, this.pair, taken)];
    const { left: _, ...head } = this.#head;
    const isLeft = checked.stand !== "broken" && taken.length < added.length;
    this.#head = { ...head, log: checked.log, ...(isLeft ? { stand: "whole", left: checked.stand } : { stand: checked.stand }) };
    this.#judge("all");
    this.openAgain(opener);
    return this.stand;
  }

  /** Takes where the chat stands, as its object says it, and gives what this device lacks of it. A mark of a deleted account only takes away. */
  takeNow(now: Pick<ChatNow, "newest" | "log" | "gone">): Lacking | "broken" {
    const [seq, n] = [now.newest.seq, now.log.n];
    const run = this.runAt(seq);
    const entry = n === 0 ? nothing() : this.#entries[n - 1]?.id;
    const isElse = (mine: Uint8Array | undefined, theirs: string): boolean => mine !== undefined && !sameBytes(mine, bytesOf(theirs));
    if (this.stand === "broken" || (seq <= this.newest.seq && isElse(run, now.newest.run)) || isElse(entry, now.log.id)) {
      this.#broken();
      return "broken";
    }
    if (now.gone && !this.gone) {
      this.#head = { ...this.#head, gone: true };
      this.#keep();
    }
    return { messages: seq > this.newest.seq, log: n > this.#raw.length };
  }

  /** Takes messages from the newest one held on, in the order of `seq`; the first ones a device ever gets of a chat are its newest page. */
  takeNewer(given: readonly ChatRow[], opener: ChatOpener): Taken {
    if (this.stand === "broken") {
      return "broken";
    }
    const rows = this.#read(given);
    const [first] = rows;
    if (first === undefined) {
      return "taken";
    }
    if (this.newest.seq === 0 && first.seq > 1) {
      // of a page that doesn't begin with the chat, the first row gives the running hash alone: its own envelope is checked with the page before
      this.#head = { ...this.#head, low: first.seq + 1, before: first.run, newest: { seq: first.seq, run: first.run } };
    }
    const added = rows.filter(({ seq }) => seq > this.newest.seq);
    if ((added[0]?.seq ?? this.newest.seq + 1) !== this.newest.seq + 1) {
      return "hole";
    }
    if (!(rows.every((row) => this.#isSame(row)) && this.#leadsOn(this.newest.run, added))) {
      this.#broken();
      return "broken";
    }
    for (const { seq, removal } of rows) {
      if (removal !== undefined && seq >= this.low && seq <= this.newest.seq) {
        this.#remove(seq, removal);
      }
    }
    for (const row of added) {
      this.#head = { ...this.#head, newest: { seq: row.seq, run: row.run } };
      this.#add(row, opener);
    }
    this.#judge("newer");
    this.#keep();
    return "taken";
  }

  /** Takes the page of messages that ends just before the first one held. */
  takeOlder(given: readonly ChatRow[], opener: ChatOpener): Taken {
    if (this.stand === "broken") {
      return "broken";
    }
    const rows = this.#read(given).filter(({ seq }) => seq < this.low);
    const [first, last] = [rows[0], rows.at(-1)];
    if (first === undefined || last?.seq !== this.low - 1) {
      return this.low === 1 ? "taken" : "hole";
    }
    const before = first.seq === 1 ? { rows, run: nothing() } : { rows: rows.slice(1), run: first.run };
    if (!(sameBytes(last.run, this.#head.before) && this.#leadsOn(before.run, before.rows))) {
      this.#broken();
      return "broken";
    }
    for (const row of before.rows.toReversed()) {
      this.#head = { ...this.#head, low: row.seq };
      this.#add(row, opener);
    }
    this.#head = { ...this.#head, before: before.run };
    this.#judge("older");
    this.#keep();
    return "taken";
  }

  /** Takes a removal the socket gave for a message held. Without its sender's signature it takes nothing away (rule 24). */
  takeRemoval(seq: number, removal: string): void {
    if (seq >= this.low && seq <= this.newest.seq) {
      this.#remove(seq, bytesOf(removal));
      this.#keep();
    }
  }

  /** The highest epoch a key set this device checked has. It never goes back. */
  takeEpoch(epoch: number): void {
    if (epoch > this.epoch) {
      this.#head = { ...this.#head, epoch };
      this.#keep();
    }
  }

  /** Opens what couldn't be before, once a key set or the log is here. */
  openAgain(opener: ChatOpener): void {
    for (const seq of this.#head.closed) {
      const { removal } = this.at(seq);
      if (removal !== undefined) {
        this.#remove(seq, removal);
      }
      const message = this.at(seq);
      if (message.body.kind === "closed") {
        this.#put({ ...message, body: this.#open(message, message.body.envelope, opener) });
      }
    }
    this.#head = { ...this.#head, closed: this.#head.closed.filter((seq) => isWaiting(this.at(seq))) };
    this.#judge("older");
    this.#keep();
  }

  /** What stands in the place of the message at `seq`. `spans` are the ones of the list's row (rule 25). */
  shown(seq: number, spans: readonly (readonly [number, number])[] = []): Shown {
    if (spans.some(([from, to]) => seq > from && seq <= to)) {
      return { as: "hidden" };
    }
    const message = this.at(seq);
    const as = this.#standsAs(message);
    if (typeof as === "string") {
      return as === "line" || as === "unchecked" ? { as: "unchecked", line: as === "line" } : { as };
    }
    const { words, reply, seen } = as;
    const run = this.runAt(seen.seq);
    const differs = run !== undefined && !sameBytes(run, seen.run);
    return { as: "words", words, ...(reply === undefined ? {} : { reply }), gap: this.#isGapBefore(message, as), differs };
  }

  /** What the message is good for here: what it says, when it counts. */
  #standsAs(message: HeldMessage): Opened | "line" | "unchecked" | "later" | "missing" | "unknown" | "removed" | "gone" {
    const { body, mine } = message;
    switch (body.kind) {
      case "opened": {
        const mark = this.#head.cards.find((each) => each.mine === mine && sameNumber(each, message.card));
        if (mark !== undefined && message.seq <= mark.good) {
          return body;
        }
        return mark === undefined || mark.past === "cut" ? "unchecked" : mark.past;
      }
      case "closed":
        return body.shut ? "unchecked" : "later";
      case "failed":
        return "unchecked";
      case "gone":
        return this.gone && !mine ? "gone" : "missing";
      default:
        return body.kind;
    }
  }

  /**
   * Whether a message of the same person's is missing before this one: the one before it isn't the one it names, or its count leaves some out. One that
   * doesn't count is nobody's word, and is passed over; while the one before isn't here or can't be checked yet, nothing is said.
   */
  #isGapBefore(message: HeldMessage, body: Opened): boolean {
    const known = this.#gaps.get(message.seq) ?? this.#lookForGap(message, body);
    this.#gaps.set(message.seq, known);
    return known;
  }

  #lookForGap({ seq, mine }: HeldMessage, { count, prev }: Opened): boolean {
    for (let at = seq - 1; at >= this.low; at -= 1) {
      const before = this.at(at);
      if (before.mine !== mine) {
        continue;
      }
      if (sameBytes(before.hash, prev)) {
        return count !== (before.body.kind === "opened" ? before.body.count : before.count) + 1;
      }
      const as = this.#standsAs(before);
      if (as !== "unchecked" && as !== "line") {
        return as !== "later";
      }
    }
    return this.low === 1 && (count !== 1 || !sameBytes(prev, nothing()));
  }

  /** The rows read, each of one of the two and one after another. */
  #read(rows: readonly ChatRow[]): readonly MessageRow[] {
    const read = rows.map((row): MessageRow => {
      const from = bytesOf(row.from, 32);
      const mine = sameBytes(from, this.pair.me);
      if (!(mine || sameBytes(from, this.pair.other))) {
        throw new BadAnswer("a message of someone else's");
      }
      const envelope = row.envelope === undefined ? undefined : bytesOf(row.envelope);
      return {
        seq: row.seq,
        at: row.at,
        run: bytesOf(row.run, 32),
        // worked out here wherever the envelope still is: the row's own word stands only for one that is gone
        hash: envelope === undefined ? bytesOf(row.hash, 32) : sha256(envelope),
        id: bytesOf(row.id, 16),
        mine,
        card: { rotations: row.card.rotations, n: row.card.n },
        count: row.count,
        epoch: row.epoch,
        log: row.log,
        ...(envelope === undefined ? {} : { envelope }),
        ...(row.removal === undefined ? {} : { removal: bytesOf(row.removal) }),
      };
    });
    if (read.some(({ seq }, at) => seq !== (read[0]?.seq ?? 0) + at)) {
      throw new BadAnswer("messages out of their order");
    }
    return read;
  }

  /** Whether a row of a message held is the one held; any other row is. */
  #isSame({ seq, run }: MessageRow): boolean {
    const held = seq > this.newest.seq ? undefined : this.runAt(seq);
    return held === undefined || sameBytes(held, run);
  }

  /** Whether the running hashes go on from `run` over these rows. */
  #leadsOn(run: Uint8Array, rows: readonly MessageRow[]): boolean {
    let before = run;
    for (const row of rows) {
      const after = this.#core.chatRun({ chat: this.pair.chat, before, seq: row.seq, hash: row.hash });
      if (!(after.ok && sameBytes(after.run, row.run))) {
        return false;
      }
      before = after.run;
    }
    return true;
  }

  #add({ envelope, removal, ...row }: MessageRow, opener: ChatOpener): void {
    const gone: MessageBody = { kind: "gone" };
    this.#put({ ...row, body: envelope === undefined ? gone : this.#open(row, envelope, opener) });
    if (removal !== undefined) {
      this.#remove(row.seq, removal);
    }
    this.#note(row.seq);
  }

  /** Rule 21's third step, once the log is there up to the entry the row names. */
  #open(row: Omit<MessageRow, "envelope" | "removal">, envelope: Uint8Array, opener: ChatOpener): MessageBody {
    if (row.log > this.#entries.length) {
      return { kind: "closed", envelope, shut: false };
    }
    const card = this.#cards.find((each) => each.mine === row.mine && sameNumber(each, row.card));
    if (card === undefined) {
      return { kind: "failed", over: false };
    }
    const from = row.mine ? this.pair.me : this.pair.other;
    const opened = opener.open({ epoch: row.epoch, from, id: row.id, envelope, card: card.card });
    if (!opened.ok) {
      return refusedBody(opened.code, envelope);
    }
    const { words, reply, at, count, prev, seen, log } = opened.message;
    if (log.n !== row.log) {
      return { kind: "failed", over: true };
    }
    if (!sameBytes(this.#entries[log.n - 1]?.id ?? nothing(), log.id)) {
      return { kind: "failed", over: false };
    }
    return { kind: "opened", words, ...(reply === undefined ? {} : { reply }), said: at, count, prev, seen };
  }

  /** Takes a message back when its removal is signed by any card of its sender's in the log (rule 24). */
  #remove(seq: number, removal: Uint8Array): void {
    const { removal: waited, ...message } = this.at(seq);
    const { mine, id, body } = message;
    if (body.kind === "removed") {
      return;
    }
    const sender = mine ? this.pair.me : this.pair.other;
    const passes = this.#cards.some((card) => {
      const checked = card.mine === mine && this.#core.verifyChatRemoval({ removal, chat: this.pair.chat, sender, card: card.card });
      return checked !== false && checked.ok && sameBytes(checked.id, id);
    });
    if (passes) {
      this.#put({ ...message, body: { kind: "removed" } });
    } else {
      if (waited === undefined || !sameBytes(waited, removal)) {
        this.#put({ ...message, removal });
      }
      // one the app wrote just before it ended waits from here on
      this.#note(seq);
    }
  }

  /** Notes a message that waits for the log or for a key set. */
  #note(seq: number): void {
    if (isWaiting(this.at(seq)) && !this.#head.closed.includes(seq)) {
      this.#head = { ...this.#head, closed: [...this.#head.closed, seq] };
    }
  }

  /** Counts what opened just before the app ended: its message was written, and the head after it wasn't. */
  #settle(): void {
    for (const seq of this.#head.closed) {
      const message = this.at(seq);
      if (message.body.kind === "opened") {
        this.#put(message);
      }
    }
    this.#head = { ...this.#head, closed: this.#head.closed.filter((seq) => isWaiting(this.at(seq))) };
  }

  /** The newest message this person signed under `card`, at `to` or before it. */
  #under(card: LoggedCard, to: number): HeldMessage | undefined {
    const newest = this.#head.cards.find((each) => isCard(each, card))?.newest ?? 0;
    if (newest === 0 || newest <= to) {
      return newest === 0 ? undefined : this.at(newest);
    }
    for (let seq = to; seq >= this.low; seq -= 1) {
      const message = this.at(seq);
      if (message.body.kind === "opened" && isCard({ ...message.card, mine: message.mine }, card)) {
        return message;
      }
    }
    return;
  }

  /** Asks what each card is good for where that may have changed: `all`, once the log or the lines moved; or after messages came at either end. */
  #judge(what: "all" | "newer" | "older"): void {
    const { log, cards } = this.#head;
    if (log === null) {
      return;
    }
    if (what === "all") {
      this.#cards = cardsIn(this.#core, this.pair, log);
      this.#first = everyLine(this.#core, this.pair, log, this.#lines);
      this.#head = { ...this.#head, cards: this.#cards.map((card) => cards.find((each) => isCard(each, card)) ?? newMark(card)) };
    }
    const held = { log, cards: this.#cards, first: this.#first };
    const marks = this.#cards.map((card, at): CardMark => {
      const was = this.#head.cards[at] ?? newMark(card);
      const isSettled = was.past !== "later" && (what === "newer" || was.good === was.newest);
      if (what !== "all" && isSettled && !this.#moved.has(nameOf(card))) {
        return was;
      }
      const verdict = verdictOf(this.#core, this.pair, held, this.chain, card);
      // what it showed stays until this can be asked
      return typeof verdict === "string" ? { ...was, past: "later" } : { ...was, good: verdict.good, past: verdict.line ? "line" : "cut" };
    });
    this.#moved.clear();
    this.#head = { ...this.#head, cards: marks };
  }

  /** It holds something that doesn't fit: this device takes nothing more of the chat, for good (rule 23). */
  #broken(): LogStand {
    if (this.stand !== "broken") {
      this.#head = { ...this.#head, stand: "broken" };
      this.#keep();
    }
    return "broken";
  }

  #page(page: number): Map<number, HeldMessage> {
    const loaded = this.#pages.get(page) ?? new Map((this.#place.messages(page) ?? []).map((message) => [message.seq, message]));
    this.#pages.set(page, loaded);
    return loaded;
  }

  #put(message: HeldMessage): void {
    const page = pageOf(message.seq);
    this.#page(page).set(message.seq, message);
    this.#changed.add(page);
    const card = { ...message.card, mine: message.mine };
    if (message.body.kind === "opened") {
      this.#moved.add(nameOf(card));
      const cards = this.#head.cards.map((each) => (isCard(each, card) && each.newest < message.seq ? { ...each, newest: message.seq } : each));
      this.#head = { ...this.#head, cards, epoch: Math.max(this.epoch, message.epoch) };
    }
  }

  /**
   * Writes what changed: the entries and the messages first, then the head that names them. A stop in between leaves the chat as it was, or with messages that
   * opened and that the head still names as waiting (`#settle`).
   */
  #keep(): void {
    this.#gaps.clear();
    const at = this.#addedAt;
    if (at !== undefined && !this.#place.addEntries(at, this.#raw.slice(at))) {
      return;
    }
    this.#addedAt = undefined;
    if (!this.#keepAhead()) {
      return;
    }
    for (const page of this.#changed) {
      if (!this.#place.keepMessages(page, [...this.#page(page).values()])) {
        return;
      }
      this.#changed.delete(page);
    }
    this.#keepHead(this.#head);
  }

  /** Before messages that new entries opened: a head that says those entries. A message written before them would count by an entry nobody holds. */
  #keepAhead(): boolean {
    const { low, before, newest, cards, closed, log } = this.#kept;
    if (this.#changed.size === 0 || log?.n === this.log?.n) {
      return true;
    }
    const marks = this.#head.cards.map((card) => cards.find((each) => isCard(each, card)) ?? newMark(card));
    return this.#keepHead({ ...this.#head, low, before, newest, cards: marks, closed });
  }

  #keepHead(head: ChatHead): boolean {
    const isKept = this.#place.keepHead(head);
    this.#kept = isKept ? head : this.#kept;
    return isKept;
  }
}

/** What becomes of a message the core refuses. Only a signature that fails lets a reading for a cut go on past it (rule 18). */
function refusedBody(code: string, envelope: Uint8Array): MessageBody {
  switch (code) {
    case "no_set":
      return { kind: "closed", envelope, shut: false };
    case "shut":
      return { kind: "closed", envelope, shut: true };
    case "invalid_object":
    case "unknown_critical_extension":
      return { kind: "unknown", envelope };
    default:
      return { kind: "failed", over: code === "bad_signature" };
  }
}
