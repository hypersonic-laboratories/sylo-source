/**
 * A signed-in build's receipts: what your Sylo noted, changed or forgot in a reply, shown under that reply with a way back (client
 * protocol, rules 141, 142 and 144). Your Sylo tells every connected device of each change to a note as it makes it. This file keeps the
 * ones a conversation turn made, places each under the reply being written in its thread, and carries out what the person presses.
 * Nothing here opens a connection, reads a record or keeps anything on the device.
 *
 *   const receipts = new LiveReceipts({ newId, putBacks });   // ./live-link.ts makes the app's one, on the notes' own put-backs
 *   receipts.link(chat);                                      // for as long as that chat is the session's
 *   receipts.place(chat.getSnapshot(), now)                   // where each shows: the chat's mirror asks as it draws (../link.ts)
 *
 * WHICH CHANGES GET A RECEIPT
 * A `note` event whose cause is a turn, and no other: a background errand's note and a device's own change show in Mepedia, not here.
 * One that only files a note the same turn remembered (your Sylo files a note it kept naming no one once the turn ends) makes no receipt
 * of its own: the "Remembered" shows who or what the note is about now.
 * The event is sent live, once; a sync tells the same card again as a `receipt` (rules 860 to 866), so a device that was away, reloaded or
 * is another of the person's shows the card where it stood, and says so when the fact has changed or been forgotten since. A change this
 * device heard live and a `receipt` for it are one card, and a reconnect brings none twice.
 *
 * WHICH RECEIPTS SHOW
 * Every one, unless the person's own setting says not to be told when your Sylo remembers something (What Sylo keeps, `say`: the
 * one setting your Sylo keeps for every device, read from features/mepedia/keeping, never a switch of this device's). With it off a
 * "Remembered" nobody has pressed is not placed under its reply, and nothing else is hidden: a note your Sylo changed or forgot
 * always shows, with its way back, since a change to, or the removal of, something the person had is never silent; and so does a
 * "Remembered" the person asked something of from here, whatever came of it. A hidden receipt is still held, so turning the
 * setting on again shows it where it belongs. Until a setting has been read, every receipt shows.
 *
 * WHERE A RECEIPT GOES, AND HOW LONG IT STAYS
 * Under the reply of the turn that made the change, by name (client protocol, rules 172 and 173): your Sylo names the turn on the
 * change, and each of that turn's messages carries the same name, while it is written, once it is whole, and in a replay. So a receipt
 * goes under its own turn's reply wherever that is in the thread and whenever the change arrives: never under the next turn's when two
 * run back to back, never under a background run's report, and never under a message that names no turn. A change made before any
 * words waits for the turn's first; one made after the last goes under the turn's last reply once the turn is over, which a later
 * turn's name says as well as your Sylo resting; a turn that wrote nothing in that thread gets a row of its own where its reply would
 * have been, before anything the next turn writes there. Which message that is, is the protocol's own to say (`replyOf`).
 *
 * A change that names no turn, as from a Sylo of the minor before, is placed as it was before names: as a turn's steps are
 * (src/core/chat/thread.ts), with the reply being written in the thread the turn is in, waiting for the first words when there are
 * none yet, and under the last reply, or on a row of its own, once nothing is being thought or written.
 *
 * Either way a receipt stays with its message for as long as the app runs and the message is in the thread; it is in memory only, like
 * the steps. A reconnect neither drops it nor brings it again. While this device is between connections a change still waiting for its
 * reply keeps waiting, so the reply the sync brings is the one it goes under.
 *
 * WHAT IT WILL NOT DO
 * - Offer a way back that can't work. Remove needs the note as this device last heard of it and the marker of its store; Undo needs the
 *   words before the change, held here; Put back needs the note's words held for it (see below). Without them the receipt says what
 *   happened and offers nothing.
 * - Act on another note. Every op names the note by its id, the version this receipt heard, and the marker of the store the event came
 *   under, kept with the receipt since then and never read afresh (rule 138). Your Sylo checks all three again.
 * - Say something happened before your Sylo said so. A press shows as on its way until its answer; one never answered ends in words.
 * - Show words that are no longer the note's. When this device hears the note was changed again or forgotten, by anyone, every earlier
 *   receipt of it lets go of the words it showed and of its way back. Notes forgotten for good (everything, or an import) are told with
 *   no event of their own: your Sylo says what the removal took, an import's notes or every note up to an id, and each receipt it
 *   covers says so at once, with no list held (`#tookForGood`); what the session holds of the notes says the same, as far as it can,
 *   for a device that missed that (`#forGood`).
 *
 * THE WORDS HELD HERE
 * - `was`, the words before a change your Sylo made, for Undo: in memory, with the receipt, and let go ten minutes after the event (a few
 *   seconds less), when Undo lands or can no longer work, when the note changes again or goes, when the session holds another store's
 *   marker, and when the session ends. They are never put on the chat's row, in a list, on the device, or in a log.
 * - A forgotten or removed note's words, for Put back: not here at all. They are handed to the notes' own shelf at once
 *   (features/mepedia/noted/live.ts `putBacks`), which holds them for ten minutes and lets go of them by its own rules. Mepedia's bar and
 *   this receipt read that one shelf, so they always offer the same notes back until the same moment, and a put-back from either is one op.
 * - A kept note's words, shown on its receipt while they are still the note's.
 * An Undo that was sent and not yet answered is the session's to resend, with those words, until your Sylo answers or the time these
 * words are let go: the op names that time, and the session gives it up then, connected or not (rule 174). A put-back's op is the
 * shelf's, and names the shelf's own time the same way.
 *
 * Nothing here is logged or reported: a note's words are the person's.
 */
import { toOwner } from "@sylo/mepedia/names";
import { noteFrameSchema } from "@sylo/protocol/client/frames";
import { type HeldMessage, replyOf } from "@sylo/protocol/client/turns";
import type { ChatSnapshot, ChatStore, NoteEvent, ReceiptEvent } from "@/core/chat/store";
import type { NotedHeld, NotedSubject, NotedWhy } from "@/features/mepedia/noted/source";
import { type NotePutBacks, PUT_BACK_MARGIN_MS, PUT_BACK_MS, type PutBackAnswer, SLOW_MS, whyOf } from "../../mepedia/noted/live";

import { isOffline } from "../thread-map";
import type { NotedAct, NotedReceipt, NotedStanding, NotedWhat, ReceiptSubject } from "./receipt";
import { filingOf, isFilingOnly, isOwnName, pageStands, sameSubjects } from "./subjects";

/** What this file needs of the chat: src/core's chat store has it. */
export type ReceiptsLink = Pick<ChatStore, "notes" | "editNote" | "removeNotes" | "onNotes" | "onReceipts" | "subscribe"> & { getSnapshot(): PlaceSnapshot };

/** What placing reads of the chat's snapshot. */
export type PlaceSnapshot = Pick<ChatSnapshot, "items" | "isOpen" | "isSynced" | "isReplying" | "erased" | "status">;

export type ReceiptsOptions = {
  now?: () => number;
  /** A fresh random id for each op. */
  newId: () => string;
  /** The notes' own put-backs: the one place a removed note's words are held. */
  putBacks: NotePutBacks;
  /**
   * The person's setting for what their Sylo keeps, as far as this device has read it: whether "Remembered" shows under a reply
   * (`says`), and when that may have changed. Without it every receipt shows.
   */
  keeping?: SaysSource;
  /** What the person is called now: a chip with their own name opens their own page. */
  person?: () => string | undefined;
};

/** What the receipts read of the person's setting (features/mepedia/keeping/live.ts has it). */
export type SaysSource = { readonly says: boolean; subscribe(listener: () => void): () => void };

/** A row of receipts with no reply of its own: the turn noted something in a thread and wrote nothing there. */
export type LooseRow = {
  id: string;
  thread: string | null;
  /** The key of the message it follows; null at the top of its thread. */
  after: string | null;
  at: number;
  receipts: readonly NotedReceipt[];
};

/** Where every receipt shows now. */
export type Placed = {
  /** By the key of the message of your Sylo's they are under, in the order they came. */
  under: ReadonlyMap<string, readonly NotedReceipt[]>;
  loose: readonly LooseRow[];
};

export const NOTHING_PLACED: Placed = { under: new Map(), loose: [] };

/** A note's words, and as it reads now the subjects it is about, so a way back gives them back with the words (client protocol, rule 182). */
type Words = { text: string; topic?: string; about?: readonly NotedSubject[]; sensitive?: true };

type Home =
  /** Not shown yet: the reply it goes under hasn't begun. */
  | { kind: "waiting" }
  /** `landed`: the message was seen whole; until then it is only being written, and a lost connection takes it out of the thread. */
  | { kind: "under"; key: string; landed: boolean }
  | { kind: "loose"; row: string; after: string | null };

type Held = {
  id: string;
  what: NotedWhat;
  note: number;
  /** The marker the event came under: what every op from this receipt names. Undefined: no op is ever sent. */
  store: string | undefined;
  /** The note's version as this receipt last heard of it. */
  version: number;
  thread: string | null;
  /** The turn that made the change, by the name your Sylo gives it: what its reply carries too. Undefined from a Sylo that names none. */
  turn?: string;
  /** The import that brought the note in, where it came from one: what taking that import out names. */
  batch?: string;
  /** The person's message the turn was answering, where your Sylo said. */
  seq?: number;
  at: number;
  standing: Exclude<NotedStanding, "putting">;
  /** The note as it reads, while it is still the note's as far as this device has heard. */
  now?: Words;
  /** The note was sensitive when this device last heard of it: its words stay hidden on the receipt until the person shows them, whether or not they are held. */
  sensitive?: true;
  /** The words before your Sylo's change, and when they are let go. */
  before?: Words & { until: number };
  /** The op from here that your Sylo hasn't answered. */
  doing?: { opId: string; sentAt: number };
  /** What the note did while that op was on its way: read once the answer says whose doing it was. */
  seen?: { version: number; gone: boolean; words?: Words; at: number };
  /** Your Sylo has said how many notes it keeps since this receipt's change, and it was one at least. */
  counted?: true;
  failed?: { act: NotedAct; why: NotedWhy };
  /**
   * A sync told this receipt again (rules 860 to 866), where it was not heard live: it stands where its turn's reply is, or after the person's
   * message the turn answered when the turn wrote none, and its turn's name is not one this device heard in its order.
   */
  replayed?: true;
  /** The person asked something of this receipt from here, whatever came of it: it is theirs to see from then on. */
  pressed?: true;
  /**
   * Your Sylo's change was to the note's subjects alone, at `version`: which of the subjects it names now are new (their places in its
   * list) and how many it was taken off. No name: the names are the note's own while it reads so, and the words before's while held.
   */
  filing?: { version: number; added: readonly number[]; taken: number };
  home: Home;
};

/** A note's words as held here, with who or what it is about: a way back gives the subjects back with the words (rule 182). */
const wordsOf = (from: { text: string; topic?: string; about?: readonly NotedSubject[]; sensitive?: true }): Words => ({
  text: from.text,
  ...(from.topic === undefined ? {} : { topic: from.topic }),
  ...(from.about === undefined ? {} : { about: from.about }),
  ...(from.sensitive === true ? { sensitive: true as const } : {}),
});

/**
 * Whether a change is the turn that remembered a note filing that same note, and nothing else: `held` is still the turn's "Remembered" as
 * your Sylo left it, with the words it shows, and the change is that turn's own, to the note's subjects alone.
 */
function isFiledInTurn(held: Held, frame: { cause?: string; turn?: string; gone?: number }, words: Words): boolean {
  if (held.what !== "added" || held.standing !== "made" || held.failed !== undefined || held.now === undefined) return false;
  if (frame.cause !== "turn" || frame.gone !== undefined || held.turn === undefined || frame.turn !== held.turn) return false;
  return isFilingOnly(held.now, words);
}

/**
 * Whether a later version of the note still says what this receipt showed it as, so nothing changed: the receipt stands as made with no op on its way, and the words are the same
 * and not a turn's own filing (that has a receipt of its own). A repeat that only cites another message, or a mark or topic the sweep added, is no change.
 */
function isSameSaying(held: Held, frame: { cause?: string }, words: Words): boolean {
  if (held.standing !== "made" || held.failed !== undefined || held.before !== undefined || held.now === undefined || held.now.text !== words.text)
    return false;
  // A topic gained by a turn is no change either (a first save the same turn files under a topic); a topic that changed or went is, and so is a subject filing (it has a receipt).
  return (
    frame.cause !== "turn" || (((held.now.topic ?? "") === (words.topic ?? "") || (held.now.topic ?? "") === "") && sameSubjects(held.now.about, words.about))
  );
}

/** Whether the note is out of your Sylo's notes as this receipt stands: only then is there something to put back. */
function isOut(held: Held): boolean {
  return held.standing === "removed" || (held.what === "forgot" && held.standing === "made");
}

/**
 * Whether the note still reads as kept on this receipt, as far as this device has heard: what a removal for good is news for. One with
 * an op on its way stands as removing or undoing, and your Sylo's answer says what became of its note.
 */
function isKept(held: Held): boolean {
  const kept = held.standing === "made" || held.standing === "undone" || held.standing === "back" || held.standing === "changed_since";
  return kept && !isOut(held);
}

/** One of the chat's messages as the protocol's placing reads it: its key, who wrote it, where, and the turn or run your Sylo named. */
function messageOf(item: Exclude<PlaceSnapshot["items"][number], { kind: "gap" }>): HeldMessage {
  const thread = item.thread === undefined ? {} : { thread: item.thread };
  if (item.kind === "person") return { id: item.key, from: "person", whole: true, ...thread };
  return {
    id: item.key,
    from: "sylo",
    whole: !item.isStreaming,
    ...thread,
    ...(item.turn === undefined ? {} : { turn: item.turn }),
    ...(item.runId === undefined ? {} : { runId: item.runId }),
  };
}

/**
 * Whether a receipt is one the person's setting can hide: a "Remembered" as your Sylo left it, which nobody has pressed. Never a
 * change or a removal, and never a "Remembered" the person asked something of from here, whatever it came to: on its way (it stands
 * as `removing`), done (`removed`, `back`), never answered (`unsure`), not done and saying why (`failed`), or answered with the note
 * having gone or changed meanwhile, which reads as "forgotten since" or "changed since" and is all the answer the press got.
 */
function isOnlyRemembered(held: Held): boolean {
  if (held.what !== "added" || held.failed !== undefined || held.pressed) return false;
  return held.standing === "made" || held.standing === "changed_since" || held.standing === "gone_since" || held.standing === "reread";
}

/** Whether the words before a change read as the note does now: the same words and topic, about the same subjects in the same order. */
function sameWords(
  was: { readonly text: string; readonly topic?: string | undefined; readonly about?: readonly NotedSubject[] | undefined },
  words: Words,
): boolean {
  return was.text === words.text && (was.topic ?? "") === (words.topic ?? "") && sameSubjects(was.about, words.about);
}

export class LiveReceipts {
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #putBacks: NotePutBacks;
  readonly #keeping: SaysSource | undefined;
  readonly #person: (() => string | undefined) | undefined;
  /** Whether "Remembered" showed when last looked: only a change in it is worth a redraw. */
  #says = true;
  readonly #listeners = new Set<() => void>();
  #chat: ReceiptsLink | undefined;
  #unhear: (() => void) | undefined;
  /** Every receipt, in the order they came. */
  #held: Held[] = [];
  /** The changes a receipt was made for, so one told twice makes one. */
  readonly #made = new Set<string>();
  /** The notes (store and number) last heard to be sensitive: a removal's frame carries no mark, and its receipt must not show the words it held. */
  readonly #sensitive = new Set<string>();
  /** The ops on their way, by op, to the receipt that sent them. */
  readonly #ops = new Map<string, string>();
  #count = 0;
  #rows = 0;
  /** What the put-backs held for these receipts when last heard: only a change in it is worth a redraw. */
  #holding = "";
  /** Which pages the subjects of notes out of your Sylo's notes were known to leave, when last looked: only a change is worth a redraw. */
  #leaving = "";
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Where everything showed when last placed, and the snapshot that was for: the same again while nothing here has changed since. */
  #placed: { snapshot: PlaceSnapshot; placed: Placed } | undefined;
  /**
   * The turns' names in the order this device first heard each, on a message, on a reply being written or on a change to a note:
   * turns run one at a time, so a name heard after another's says that turn is over (rule 173). They are heard as a change arrives
   * (the names on the messages the chat holds by then, in the order it shows them, then the change's own) and at every look while a
   * receipt is held. Names alone, for as long as this chat is linked: none is let go before, since a name heard a second time would
   * read as a later turn's.
   */
  #heardTurns: string[] = [];
  readonly #knownTurns = new Set<string>();

  constructor(options: ReceiptsOptions) {
    this.#now = options.now ?? Date.now;
    this.#newId = options.newId;
    this.#putBacks = options.putBacks;
    this.#keeping = options.keeping;
    this.#person = options.person;
  }

  /** Whether a "Remembered" shows under its reply now, by the person's setting as this device last read it. */
  get saysRemembered(): boolean {
    return this.#keeping?.says ?? true;
  }

  /** Hears `chat`'s notes from now on, in place of any linked before. */
  link(chat: ReceiptsLink): void {
    if (this.#chat === chat) return;
    this.unlink();
    this.#chat = chat;
    const unhear = chat.onNotes((event) => this.#heard(event));
    const unreplay = chat.onReceipts((event) => this.#replayed(event));
    const unlisten = this.#putBacks.listen((answered) => this.#putBackHeard(answered));
    // every step of the chat is looked at, whoever draws: a reply is being written for a moment only, and a receipt waiting for it
    // must be there when it is
    const unwatch = chat.subscribe(() => {
      if (this.#held.length > 0) this.place(chat.getSnapshot());
    });
    // the person's setting may hide a "Remembered", or show it again: only its own change says when
    this.#says = this.saysRemembered;
    const unsay = this.#keeping?.subscribe(() => {
      const says = this.saysRemembered;
      if (says === this.#says) return;
      this.#says = says;
      this.#changed();
    });
    this.#unhear = () => {
      unhear();
      unreplay();
      unlisten();
      unwatch();
      unsay?.();
    };
  }

  /** Lets go of the chat linked, or of `chat` if it is the one: every receipt, and every word held here, goes with it. */
  unlink(chat?: ReceiptsLink): void {
    if (this.#chat === undefined || (chat !== undefined && chat !== this.#chat)) return;
    this.#unhear?.();
    this.#unhear = undefined;
    this.#chat = undefined;
    this.#held = [];
    this.#made.clear();
    this.#sensitive.clear();
    this.#ops.clear();
    this.#holding = "";
    this.#leaving = "";
    this.#says = true;
    this.#placed = undefined;
    this.#heardTurns = [];
    this.#knownTurns.clear();
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#changed();
  }

  /** Whether `chat` is the one whose notes are heard. */
  isLinkedTo(chat: unknown): boolean {
    return this.#chat !== undefined && this.#chat === chat;
  }

  /**
   * Every word of a note this holder has in memory now: the notes as its receipts show them, and the words before a change held for
   * Undo. Nothing draws from this: it is here so the tests can hold the holder to its times.
   */
  get wordsHeld(): readonly string[] {
    return this.#held.flatMap((held) =>
      [held.now, held.before, held.seen?.words].flatMap((words) =>
        words === undefined ? [] : [words.text, ...(words.topic === undefined ? [] : [words.topic]), ...(words.about ?? []).map((subject) => subject.name)],
      ),
    );
  }

  /** Told whenever what a receipt says may have changed: the chat's mirror draws again. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  // ───────────────────────────────────────── where each receipt shows

  /**
   * Places the receipts still waiting for a reply against the chat as `snapshot` shows it, lets go of those whose message has left the
   * thread, and gives every receipt as it reads now, by where it shows.
   */
  place(snapshot: PlaceSnapshot, now: number = this.#now()): Placed {
    if (this.#held.length === 0) return NOTHING_PLACED;
    const swept = this.#sweep(now);
    // asked again for the snapshot just placed, with nothing changed here since (the mirror and this holder both look at each step)
    if (!swept && this.#placed?.snapshot === snapshot) return this.#placed.placed;
    this.#hearTurns(snapshot.items);
    const keys = new Map<string, boolean>();
    // the messages by their number and thread, for a card told again whose turn wrote nothing: it goes after the message the turn answered
    const numbered = new Map<string, string>();
    const last = new Map<string | null, PlaceSnapshot["items"][number]>();
    const writing = new Map<string | null, string>();
    // the messages that have a place in the thread, or are being written, as the protocol's placing reads them
    const messages: HeldMessage[] = [];
    for (const item of snapshot.items) {
      if (item.kind === "gap") continue;
      const thread = item.thread ?? null;
      const isWriting = item.kind === "sylo" && item.isStreaming;
      keys.set(item.key, !isWriting);
      if (item.seq !== undefined) numbered.set(`${thread ?? ""}\n${item.seq}`, item.key);
      // a message on its way (the person's, not yet with your Sylo) has no place in the thread yet
      const isPlaced = item.kind === "sylo" ? !isWriting : item.status === "sent";
      if (isPlaced) last.set(thread, item);
      if (isWriting && !writing.has(thread)) writing.set(thread, item.key);
      if (isPlaced || isWriting) messages.push(messageOf(item));
    }
    const erased = new Set(snapshot.erased);
    // A turn is over when the connection has caught up and nothing is being thought or written; and a device that has lost its Sylo for
    // more than a quick reconnect stops waiting for a reply that may never come.
    const isOver = (snapshot.isOpen && snapshot.isSynced && !snapshot.isReplying) || isOffline(snapshot);
    const rows = new Map<string | null, string>();
    this.#held = this.#held.filter((held) => {
      if (held.thread !== null && erased.has(held.thread)) return this.#letGo(held);
      const home = held.home;
      if (home.kind === "under") {
        const whole = keys.get(home.key);
        if (whole === undefined) {
          // a message seen whole that is no longer in the thread was erased, or the transcript began again: its receipts go with it, as
          // its steps do. One only being written went with a lost connection, and comes back whole: the receipt waits for it.
          if (home.landed) return this.#letGo(held);
          held.home = { kind: "waiting" };
        } else if (whole) home.landed = true;
      } else if (home.kind === "loose" && home.after !== null && !keys.has(home.after)) return this.#letGo(held);
      // a row of its own was all a turn's change had while the turn's reply was nowhere on this device (lost for a while, it stopped
      // waiting): when that reply turns up, in a replay or being written, the change goes under it, as it would have
      if (home.kind === "loose" && held.turn !== undefined) this.#rehome(held, held.turn, messages);
      if (held.home.kind !== "waiting") return true;
      // a change that names its turn goes by the name alone: under that turn's own reply, or by itself
      if (held.turn !== undefined) {
        return this.#placeByTurn(held, held.turn, messages, isOver, numbered) || this.#letGo(held);
      }
      const key = writing.get(held.thread);
      if (key !== undefined) {
        held.home = { kind: "under", key, landed: false };
      } else if (isOver) {
        const end = last.get(held.thread);
        // the turn's own reply: one of your Sylo's that came after the message the turn was answering
        const isReply = end?.kind === "sylo" && (held.seq === undefined || end.seq === undefined || end.seq > held.seq);
        if (end !== undefined && isReply) held.home = { kind: "under", key: end.key, landed: true };
        else {
          const row = rows.get(held.thread) ?? `noted:${++this.#rows}`;
          rows.set(held.thread, row);
          held.home = { kind: "loose", row, after: end?.key ?? null };
        }
      }
      return true;
    });
    this.#wake(now);
    const under = new Map<string, NotedReceipt[]>();
    const loose = new Map<string, LooseRow & { receipts: NotedReceipt[] }>();
    const says = this.saysRemembered;
    for (const held of this.#held) {
      const home = held.home;
      if (home.kind === "waiting") continue;
      // the person asked not to be told when your Sylo remembers something: that one line is not shown, and nothing else is hidden
      if (!says && isOnlyRemembered(held)) continue;
      const shown = this.#shown(held, snapshot.isOpen, now);
      if (home.kind === "under") under.set(home.key, [...(under.get(home.key) ?? []), shown]);
      else {
        const row = loose.get(home.row) ?? { id: home.row, thread: held.thread, after: home.after, at: held.at, receipts: [] };
        row.receipts.push(shown);
        loose.set(home.row, row);
      }
    }
    const placed = { under, loose: [...loose.values()] };
    this.#placed = { snapshot, placed };
    return placed;
  }

  /**
   * Places a receipt whose change named its turn (rule 173): under the message of that turn in its thread, the one being written or,
   * once the turn is over, its last; on a row of its own when the turn wrote nothing there; or nowhere yet. The row of a turn that
   * wrote nothing is one row, whenever its receipts come to it.
   */
  #placeByTurn(held: Held, turn: string, messages: readonly HeldMessage[], isOver: boolean, numbered: ReadonlyMap<string, string>): boolean {
    const change = held.thread === null ? { turn } : { turn, thread: held.thread };
    const where = replyOf(change, messages, this.#heardTurns, isOver);
    if (where.place === "under") {
      held.home = { kind: "under", key: where.id, landed: where.whole };
    } else if (where.place === "alone") {
      const sharing = this.#held.find((each) => each !== held && each.turn === turn && each.thread === held.thread && each.home.kind === "loose");
      let after = where.after ?? null;
      if (held.replayed && sharing?.home.kind !== "loose") {
        // a card told again for a turn this device did not hear: its place in the order of turns is not known, so it stands after the message the
        // turn answered, and where that message is not held (older than the replay) there is nothing to stand beside
        const answered = held.seq === undefined ? undefined : numbered.get(`${held.thread ?? ""}\n${held.seq}`);
        if (answered === undefined) return false;
        after = answered;
      }
      held.home = sharing?.home.kind === "loose" ? { ...sharing.home } : { kind: "loose", row: `noted:${++this.#rows}`, after };
    }
    return true;
  }

  /** A receipt on a row of its own goes under its turn's reply once this device holds that reply, being written or whole (rule 173). */
  #rehome(held: Held, turn: string, messages: readonly HeldMessage[]): void {
    const change = held.thread === null ? { turn } : { turn, thread: held.thread };
    const where = replyOf(change, messages, this.#heardTurns, true);
    if (where.place === "under") held.home = { kind: "under", key: where.id, landed: where.whole };
  }

  /** Hears the turns' names on the chat's messages, in the order it shows them: one heard for the first time goes after all heard before. */
  #hearTurns(items: PlaceSnapshot["items"]): void {
    for (const item of items) {
      if (item.kind === "sylo" && item.turn !== undefined) this.#hearTurn(item.turn);
    }
  }

  #hearTurn(turn: string): void {
    if (this.#knownTurns.has(turn)) return;
    this.#knownTurns.add(turn);
    this.#heardTurns.push(turn);
  }

  /** A receipt is let go: whatever words it held go with it. Always false, for the filter that drops it. */
  #letGo(held: Held): false {
    held.now = undefined;
    held.before = undefined;
    held.seen = undefined;
    if (held.doing !== undefined) this.#ops.delete(held.doing.opId);
    return false;
  }

  /** One receipt as the chat's row carries it now. */
  #shown(held: Held, isOpen: boolean, now: number): NotedReceipt {
    const out = isOut(held);
    const back = out && held.store !== undefined ? this.#putBacks.of(held.note, held.store) : undefined;
    const text = out ? back?.text : held.now?.text;
    // shown to the person themselves: while no name is held, a note of theirs reads "Your locker ...", never the notes' own "The person's locker ..."; the words held here stay the note's.
    // In either mode (the app holds none, and it is right for any account with no name). A frame carries the expanded words and no token, so this is `toOwner`'s narrow guess:
    // only code's own owner form at the start of the note; anything else is shown as the note reads
    const said = text === undefined ? text : toOwner(text, { person: this.#person?.() });
    // who or what it is about goes with its words and only with them: the shelf's for a note that is out, the note's own while kept
    const about = text === undefined ? undefined : this.#aboutShown(held, out ? back?.about : held.now?.about, out);
    let standing: NotedStanding = held.standing;
    let can: NotedAct | undefined;
    let waits: NotedHeld | undefined;
    if (back?.putting) {
      standing = "putting";
      if (!isOpen) waits = "offline";
    } else if (out) {
      if (back !== undefined) can = "put_back";
    } else if (held.doing !== undefined) {
      if (!isOpen) waits = "offline";
      else if (this.#chat?.notes.ops.get(held.doing.opId)?.waiting === "keys") waits = "locked";
      else if (now - held.doing.sentAt >= SLOW_MS) waits = "slow";
    } else if (held.standing === "made" && held.store !== undefined && held.now !== undefined) {
      if (held.what === "added") can = "remove";
      else if (held.what === "changed" && held.before !== undefined && held.before.until > now) can = "undo";
    }
    const sensitive = held.sensitive === true || held.now?.sensitive === true;
    return {
      id: held.id,
      what: held.what,
      standing,
      ...(said === undefined ? {} : { text: said }),
      ...(sensitive ? { sensitive: { note: String(held.note) } } : {}),
      ...(can === undefined ? {} : { can }),
      ...(waits === undefined ? {} : { held: waits }),
      ...(held.failed === undefined || standing === "putting" ? {} : { failed: held.failed }),
      ...(about === undefined || about.length === 0 ? {} : { about }),
      ...this.#filingShown(held, standing, out),
    };
  }

  /**
   * A receipt's subjects, each with whether its page stands: a kept note names them, so theirs do; a note that is out leaves a page only
   * where a note this device holds of the same store names that subject too (what the forgetting emptied is never linked to).
   */
  #aboutShown(held: Held, about: readonly NotedSubject[] | undefined, out: boolean): ReceiptSubject[] | undefined {
    if (about === undefined) return undefined;
    const view = this.#chat?.notes;
    const listed = out && view !== undefined && view.store !== undefined && view.store === held.store ? view.notes : [];
    return about.map((subject) => ({
      name: subject.name,
      kind: subject.kind,
      page: !out || isOwnName(subject.name, this.#person?.()) || pageStands(listed, held.note, subject.name),
    }));
  }

  /**
   * What a change of subjects alone did, while the receipt still says so (as your Sylo left it, or with Undo on its way) and the note
   * still reads as that change left it. The subjects it was taken off are named while the words before are held for Undo, and only
   * counted once they are let go.
   */
  #filingShown(held: Held, standing: NotedStanding, out: boolean): Pick<NotedReceipt, "filing"> {
    const filing = held.filing;
    const now = held.now?.about ?? [];
    if (filing === undefined || out || held.now === undefined || filing.version !== held.version) return {};
    if (standing !== "made" && standing !== "undoing") return {};
    if (held.before !== undefined) return { filing: filingOf(held.before.about, now) };
    return { filing: { added: filing.added.flatMap((at) => now[at] ?? []), taken: filing.taken } };
  }

  // ───────────────────────────────────────── what your Sylo says

  #heard(event: NoteEvent): void {
    if (event.kind === "note") this.#note(event);
    else if (event.kind === "note_result") this.#answered(event);
    else this.#storeMoved(event);
  }

  #note({ note: frame, store }: Extract<NoteEvent, { kind: "note" }>): void {
    const now = this.#now();
    const isGone = frame.gone !== undefined;
    // the note as it reads now, its subjects with it: a Remove from here hands them to the shelf, so its put-back brings them back
    const words =
      isGone || frame.text === undefined
        ? undefined
        : {
            ...wordsOf({ text: frame.text, ...(frame.topic === undefined ? {} : { topic: frame.topic }) }),
            ...(frame.about === undefined ? {} : { about: frame.about }),
            ...(frame.sensitive === true ? { sensitive: true as const } : {}),
          };
    const mark = `${store ?? ""}\n${frame.note}`;
    if (frame.sensitive === true) this.#sensitive.add(mark);
    else if (!isGone) this.#sensitive.delete(mark);
    let moved = false;
    let filed = false;
    // what the note did since each earlier receipt of it
    for (const held of this.#held) {
      if (held.note !== frame.note || held.store === undefined || held.store !== store || frame.version <= held.version) continue;
      const seen = { version: frame.version, gone: isGone, at: now, ...(words === undefined ? {} : { words }) };
      // while an op from this receipt is on its way, its answer says whose doing this was
      if (held.doing !== undefined) held.seen = seen;
      else if (words !== undefined && isSameSaying(held, frame, words)) {
        // a repeat that only cites another message, or a mark or filing that never touched the words: the note reads as this receipt showed it, so nothing changed
        held.version = frame.version;
        held.now = words;
        this.#made.add(`${store ?? ""}\n${frame.note}\n${frame.version}`);
        moved = true;
        continue;
      } else if (words !== undefined && isFiledInTurn(held, frame, words)) {
        // the same turn filed the note it remembered, as your Sylo does once a turn ends for a note it named no one for: the
        // "Remembered" shows who it is about now, with its Remove, and no second receipt says the same note was filed
        held.version = frame.version;
        held.now = words;
        filed = true;
        // told again (a reconnect), it is still this receipt's, never a new one
        this.#made.add(`${store ?? ""}\n${frame.note}\n${frame.version}`);
      } else this.#movedOn(held, seen);
      moved = true;
    }
    if (frame.cause === "turn" && !filed) {
      // the names on the messages this device already holds were heard before this turn's, whenever they are looked at: a turn that
      // writes nothing is heard of here first
      if (this.#chat !== undefined) this.#hearTurns(this.#chat.getSnapshot().items);
      if (frame.turn !== undefined) this.#hearTurn(frame.turn);
      moved = this.#make(frame, store, words, now) || moved;
    }
    if (moved) this.#changed();
  }

  /**
   * A receipt a sync told again (client protocol, rules 860 to 866): the "Remembered", "Changed" or "Forgot" that stood under a turn's reply when this
   * device was away or began, with how the note stands now. Not one this device made live (the same change, under the same store, is one receipt),
   * and none for a kind this build does not know. It offers a way back only as a live one does: Remove, for a note kept as the change left it;
   * Undo needs the words before and Put back the words of a forgotten note, which no sync carries (rule 142), so those are not offered.
   */
  #replayed({ receipt: told, store }: ReceiptEvent): void {
    if (told.kind !== "note" || told.version === undefined) return;
    const note = Number(told.target);
    const parsed = told.shown === undefined ? undefined : noteFrameSchema.safeParse({ type: "note", ...told.shown });
    const change = `${store ?? ""}\n${note}\n${told.version}`;
    if (!Number.isSafeInteger(note) || this.#made.has(change)) return;
    this.#made.add(change);
    const what: NotedWhat = told.change === "forgot" ? "forgot" : told.change === "changed" ? "changed" : "added";
    // a first save told at the version its note reads at now (it only gained a topic or a mark since) is the card this device made of that save, heard live: a turn keeps a note once
    if (what === "added" && this.#held.some((each) => each.what === "added" && each.note === note && each.store === store && each.turn === told.turn)) return;
    const standing: Held["standing"] =
      told.standing === "current" ? "made" : told.standing === "gone" ? "gone_since" : what === "forgot" ? "back" : "changed_since";
    const held: Held = {
      id: `noted-${++this.#count}`,
      what,
      note,
      store,
      version: told.version,
      thread: told.thread ?? null,
      turn: told.turn,
      ...(told.seq === undefined ? {} : { seq: told.seq }),
      at: told.at,
      standing,
      replayed: true,
      home: { kind: "waiting" },
    };
    if (standing === "made" && what !== "forgot" && parsed?.success === true && parsed.data.text !== undefined) {
      held.now = wordsOf({
        text: parsed.data.text,
        ...(parsed.data.topic === undefined ? {} : { topic: parsed.data.topic }),
        ...(parsed.data.about === undefined ? {} : { about: parsed.data.about }),
        ...(parsed.data.sensitive === true ? { sensitive: true as const } : {}),
      });
      if (parsed.data.batch !== undefined) held.batch = parsed.data.batch;
    }
    this.#held.push(held);
    this.#changed();
  }

  /** Whether the list this device holds marks `note` sensitive (a removal's frame carries no mark of its own). */
  #listedSensitive(note: number): boolean {
    return this.#chat?.notes.notes.some((each) => each.note === note && each.sensitive === true) ?? false;
  }

  /** A receipt for a change your Sylo made in a turn; false for one already made. */
  #make(frame: Extract<NoteEvent, { kind: "note" }>["note"], store: string | undefined, words: Words | undefined, now: number): boolean {
    const change = `${store ?? ""}\n${frame.note}\n${frame.version}`;
    if (this.#made.has(change)) return false;
    this.#made.add(change);
    const what: NotedWhat = frame.gone !== undefined ? "forgot" : frame.was === undefined ? "added" : "changed";
    // A note said again, or filed with nothing else, whose words are what they were is no change to tell: no "Changed" for words that did not.
    if (what === "changed" && frame.was !== undefined && words !== undefined && sameWords(frame.was, words)) return false;
    const held: Held = {
      id: `noted-${++this.#count}`,
      what,
      note: frame.note,
      store,
      version: frame.version,
      thread: frame.thread ?? null,
      ...(frame.sensitive === true || this.#sensitive.has(`${store ?? ""}\n${frame.note}`) || this.#listedSensitive(frame.note)
        ? { sensitive: true as const }
        : {}),
      ...(frame.turn === undefined ? {} : { turn: frame.turn }),
      ...(frame.batch === undefined ? {} : { batch: frame.batch }),
      ...(frame.seq === undefined ? {} : { seq: frame.seq }),
      at: now,
      standing: "made",
      home: { kind: "waiting" },
    };
    if (what !== "forgot" && words !== undefined) held.now = words;
    // a changed note's words before stay here, for Undo, and no longer than a put-back's would. Words that read as the note does now,
    // about the same subjects in the same order, are nothing to change back to: none are held, and no Undo is offered that would ask
    // your Sylo for nothing
    const was = frame.was;
    const same = words !== undefined && was !== undefined && sameWords(was, words);
    if (what === "changed" && was !== undefined && store !== undefined && !same) {
      held.before = { ...wordsOf(was), until: now + PUT_BACK_MS - PUT_BACK_MARGIN_MS };
    }
    // a change of who or what the note is about alone is said as that: what it was filed under, moved to or taken off
    if (what === "changed" && was !== undefined && words !== undefined && isFilingOnly(was, words)) {
      const { added, taken } = filingOf(was.about, words.about);
      const about = words.about ?? [];
      held.filing = { version: frame.version, added: added.map((subject) => about.indexOf(subject)), taken: taken.length };
    }
    this.#held.push(held);
    // a forgotten note's go straight to the one shelf that holds a put-back's. Its ten minutes are your Sylo's, from the removal: an
    // event heard late (a page that was asleep) leaves what is left of them, counted from the earlier of the two clocks, so the words
    // are never held, or offered back, past the time your Sylo would take them
    if (what === "forgot" && frame.was !== undefined && store !== undefined) {
      // with the subjects it was about, where your Sylo named them (client protocol, rule 180), so a put-back brings them back too
      const about = frame.was.about === undefined ? {} : { about: frame.was.about };
      this.#putBacks.hold({ note: frame.note, ...wordsOf(frame.was), ...about }, store, Math.min(now, frame.gone ?? now));
    }
    return true;
  }

  /** The note changed or went after `held` was made, by someone else: it says so, and lets go of the words and the way back it had. */
  #movedOn(held: Held, seen: NonNullable<Held["seen"]>): void {
    held.version = seen.version;
    held.seen = undefined;
    // the note as it is kept now is newer than the count your Sylo last gave
    if (!seen.gone) held.counted = undefined;
    if (held.standing === "reread" || held.standing === "unsure") return;
    const out = isOut(held);
    if (seen.gone) {
      // out already, as far as this receipt says: it was this removal, or one it has spoken of
      if (out || held.standing === "gone_since") return;
      held.standing = "gone_since";
    } else if (out) {
      // put back, from this receipt, from Mepedia's bar or from another device: the note reads as it was put back
      held.standing = "back";
      held.failed = undefined;
      held.now = seen.words;
      // and the shelf holds nothing more for it: Mepedia's bar doesn't go on offering back a note that is kept
      if (held.store !== undefined) this.#putBacks.letGo(held.note, held.store);
      return;
    } else if (held.standing !== "gone_since") {
      held.standing = "changed_since";
    }
    held.now = undefined;
    held.before = undefined;
    held.failed = undefined;
  }

  #answered(event: Extract<NoteEvent, { kind: "note_result" }>): void {
    const id = this.#ops.get(event.opId);
    if (id === undefined) return;
    this.#ops.delete(event.opId);
    const held = this.#held.find((each) => each.id === id);
    if (held === undefined || held.doing?.opId !== event.opId) return;
    const { sentAt } = held.doing;
    const act: NotedAct = held.standing === "removing" ? "remove" : "undo";
    const seen = held.seen;
    const why = whyOf(event);
    held.doing = undefined;
    held.seen = undefined;
    held.failed = undefined;
    held.standing = "made";
    if (why === undefined && act === "remove") {
      if (event.notes?.includes(held.note)) {
        // removed from here: its words go to the shelf, which holds them from when the removal was sent and no longer than it may
        held.standing = "removed";
        if (held.now !== undefined && held.store !== undefined) this.#putBacks.hold({ note: held.note, ...held.now }, held.store, sentAt);
      } else held.standing = "gone_since";
      // the note is out either way: only one this op removed is this receipt's to put back
      held.now = undefined;
      if (seen?.gone) held.version = seen.version;
    } else if (why === undefined) {
      held.standing = "undone";
      const back = held.before === undefined ? undefined : wordsOf(held.before);
      held.before = undefined;
      held.now = seen?.words ?? back;
      if (seen !== undefined) held.version = seen.version;
    } else if (why === "reread") {
      this.#reread(held);
    } else if (why === "unknown") {
      // never answered: this device can't say how the note reads now, so it shows no words for it and offers nothing
      held.standing = "unsure";
      held.failed = { act, why };
      held.now = undefined;
      held.before = undefined;
    } else if (why === "changed" || why === "gone") {
      // it isn't the note this receipt showed any more: the way back is over, and the note is shown as it is where your Sylo sent it
      held.failed = { act, why };
      if (act === "undo") held.before = undefined;
      const shown = why === "changed" && seen !== undefined && !seen.gone ? seen.words : undefined;
      held.now = shown;
      if (seen !== undefined) held.version = seen.version;
      if (shown === undefined) held.standing = why === "gone" || seen?.gone ? "gone_since" : "changed_since";
      // a changed note can still be removed, as it reads now; one changed again can't be changed back to words older than that
    } else {
      // not connected, busy, sealed, full or turned down: nothing changed, and it can be asked again
      held.failed = { act, why };
      if (seen !== undefined && seen.version > held.version) {
        const failed = held.failed;
        this.#movedOn(held, seen);
        // the note moved on while this was refused: said as that, in place of the refusal
        if (held.standing === "made") held.failed = failed;
      }
    }
    this.#changed();
  }

  /**
   * What the session holds of notes changed. Under another store's marker than a receipt's, that receipt's id may name another note
   * there: nothing of it stays but that it happened. And an op from here that your Sylo has put off (it holds no keys) says so now.
   */
  #storeMoved(event: Extract<NoteEvent, { kind: "notes" }>): void {
    const store = this.#chat?.notes.store;
    // an op on its way may have come to wait for keys, or stopped waiting: only the session's list of ops says, and this is when
    let moved = this.#held.some((held) => held.doing !== undefined);
    for (const held of this.#held) {
      if (store === undefined || held.store === undefined || held.store === store || held.standing === "reread") continue;
      this.#reread(held);
      moved = true;
    }
    if (event.removed !== undefined && event.store !== undefined && this.#tookForGood(event.removed, event.store)) moved = true;
    if (this.#forGood()) moved = true;
    // the notes this device holds tell which pages a forgotten note's subjects still have: more read, or one gone, may change that
    const leaving = this.#leftPages();
    if (leaving !== this.#leaving) moved = true;
    this.#leaving = leaving;
    if (moved) this.#changed();
  }

  /** For each receipt whose note is out, which of its subjects' pages stand as this device knows: a word to compare, with no name in it. */
  #leftPages(): string {
    const parts: string[] = [];
    for (const held of this.#held) {
      if (held.store === undefined || !isOut(held)) continue;
      const about = this.#aboutShown(held, this.#putBacks.of(held.note, held.store)?.about, true) ?? [];
      parts.push(`${held.id}:${about.map((subject) => (subject.page ? "o" : "-")).join("")}`);
    }
    return parts.join(",");
  }

  /**
   * Your Sylo said what a removal for good took (rules 145 and 175): an import's notes, or every note up to an id, of the store the
   * event names. Each receipt that still reads as if its note were kept, and whose note is one of those, says it was forgotten since
   * and lets go of the note's words, of the words before, and of its way back: at once, with no list held. It is applied to the
   * receipts held now and to no other: the id it goes up to is the removing device's own number, and a note kept later can be under
   * it. A receipt that stands for a removal by id is left as it is: that note was not among the ones this took.
   */
  #tookForGood(removed: NonNullable<Extract<NoteEvent, { kind: "notes" }>["removed"]>, store: string): boolean {
    const now = this.#now();
    let moved = false;
    for (const held of this.#held) {
      if (held.store !== store || !isKept(held)) continue;
      const took = "batch" in removed ? held.batch !== undefined && held.batch === removed.batch : held.note <= removed.through;
      if (!took) continue;
      this.#movedOn(held, { version: held.version, gone: true, at: now });
      moved = true;
    }
    return moved;
  }

  /**
   * Notes removed for good (everything forgotten, or an import taken out, here or on another device) are told with no `note` of their
   * own (rule 145): only what the session holds of the notes says they went. A receipt that still reads as if its note were kept says
   * it was forgotten since, and lets go of the note's words, of the words before, and of its way back. Two things say a note is no
   * longer kept: your Sylo keeping none at all, said after this receipt's change; and a list that is current and reaches down to the
   * note without holding it. A list still being read, or one that hasn't paged down to the note, says nothing.
   */
  #forGood(): boolean {
    // nothing to ask of the list while no receipt is held: a long import tells of every line it brings in
    if (this.#held.length === 0) return false;
    const view = this.#chat?.notes;
    if (view === undefined || view.store === undefined) return false;
    const listed = view.status === "ready" ? new Set(view.notes.map((note) => note.note)) : undefined;
    const lowest = view.notes.at(-1)?.note;
    const now = this.#now();
    let moved = false;
    for (const held of this.#held) {
      if (held.store !== view.store) continue;
      // the count is your Sylo's as it last said, and a change is told before the count that follows it: one above none says this
      // receipt's change has been counted, so a later none is news
      if (view.count !== undefined && view.count > 0) held.counted = true;
      // a receipt with an op on its way stands as removing or undoing: your Sylo's answer says what became of its note
      if (!isKept(held)) continue;
      const none = view.count === 0 && held.counted === true;
      const reached = !view.more || (lowest !== undefined && held.note > lowest);
      if (!none && !(listed !== undefined && reached && !listed.has(held.note))) continue;
      this.#movedOn(held, { version: held.version, gone: true, at: now });
      moved = true;
    }
    return moved;
  }

  #reread(held: Held): void {
    held.standing = "reread";
    held.now = undefined;
    held.before = undefined;
    held.seen = undefined;
    held.failed = undefined;
    if (held.doing !== undefined) this.#ops.delete(held.doing.opId);
    held.doing = undefined;
  }

  /** The notes' shelf changed, or answered a put-back: a receipt that offers one, or waits on one, may read otherwise now. */
  #putBackHeard(answered: PutBackAnswer | undefined): void {
    let moved = false;
    if (answered?.why !== undefined) {
      for (const held of this.#held) {
        if (held.note !== answered.note || held.store !== answered.store || !isOut(held)) continue;
        held.failed = { act: "put_back", why: answered.why };
        moved = true;
      }
    }
    const holding = this.#heldBack();
    if (holding !== this.#holding) moved = true;
    this.#holding = holding;
    if (moved) this.#changed();
  }

  /** What the shelf holds for the receipts that could put a note back, as a word to compare: no word of a note is in it. */
  #heldBack(): string {
    const parts: string[] = [];
    for (const held of this.#held) {
      if (held.store === undefined || !isOut(held)) continue;
      const back = this.#putBacks.of(held.note, held.store);
      parts.push(`${held.id}:${back === undefined ? "" : `${back.until}${back.putting ? "p" : ""}`}`);
    }
    return parts.join(",");
  }

  // ───────────────────────────────────────── what the person asks

  /** Carries out the way back pressed on receipt `id`. Each is checked against the receipt as it stands: one it doesn't offer does nothing. */
  readonly act = (id: string, key: NotedAct): void => {
    if (key === "remove") this.remove(id);
    else if (key === "undo") this.undo(id);
    else this.putBack(id);
  };

  /** Remove on a note your Sylo added: the note as this receipt shows it, at the version and under the marker it heard. */
  readonly remove = (id: string): void => {
    const held = this.#held.find((each) => each.id === id);
    if (held === undefined || held.doing !== undefined || held.what !== "added" || held.standing !== "made" || held.now === undefined) return;
    // heard under no marker: no Remove is offered, and none is carried out
    if (held.store === undefined) return;
    this.#send(held, "removing", (chat, opId, store) => chat.removeNotes(opId, store, { notes: [{ note: held.note, version: held.version }] }));
  };

  /** Undo on a note your Sylo changed: back to the words held here, from the version this receipt heard. */
  readonly undo = (id: string): void => {
    const held = this.#held.find((each) => each.id === id);
    if (held === undefined || held.doing !== undefined || held.what !== "changed" || held.standing !== "made" || held.store === undefined) return;
    const { before, now } = held;
    if (before === undefined || now === undefined || before.until <= this.#now()) {
      this.#sweep(this.#now());
      this.#changed();
      return;
    }
    const change = {
      ...(before.text === now.text ? {} : { text: before.text }),
      // an empty topic takes the topic away: the note had none before
      ...((before.topic ?? "") === (now.topic ?? "") ? {} : { topic: before.topic ?? "" }),
      // and its subjects go back to the ones it had, in their order: none, where it had none (rule 182)
      ...(sameSubjects(before.about, now.about) ? {} : { about: before.about ?? [] }),
    };
    // the op is given up when these words are let go, so the session holds them no longer than this does (rule 174)
    this.#send(held, "undoing", (chat, opId, store) => chat.editNote(opId, store, held.note, held.version, change, { giveUpAt: before.until }), before.until);
  };

  /** Put back on a note your Sylo forgot, or one removed from here: the notes' own put-back, for this one note. */
  readonly putBack = (id: string): void => {
    const held = this.#held.find((each) => each.id === id);
    if (held === undefined || held.store === undefined || !isOut(held)) return;
    held.failed = undefined;
    this.#putBacks.putBack(held.note, held.store);
    this.#changed();
  };

  /**
   * Sends the op a press asks for. `until` is the time the words it carries are let go, for an op that has one: one not taken because
   * that time came between the press and the asking was never asked of your Sylo, so nothing is said of your Sylo for it.
   */
  #send(held: Held, standing: "removing" | "undoing", ask: (chat: ReceiptsLink, opId: string, store: string) => boolean, until?: number): void {
    const chat = this.#chat;
    const act: NotedAct = standing === "removing" ? "remove" : "undo";
    held.failed = undefined;
    held.pressed = true;
    if (chat === undefined || held.store === undefined) {
      held.failed = { act, why: "offline" };
      this.#changed();
      return;
    }
    const opId = this.#newId();
    held.doing = { opId, sentAt: this.#now() };
    held.seen = undefined;
    held.standing = standing;
    this.#ops.set(opId, held.id);
    // an answer may come before this returns (not connected: at once), and is taken then. One the session wouldn't send at all (its
    // words or id can't go in a frame) ends here, in words, as if your Sylo had turned it down.
    if (!ask(chat, opId, held.store)) {
      if (until !== undefined && until <= this.#now()) {
        // the words' time came as it was pressed: there is nothing left to change back to, and no Undo
        this.#ops.delete(opId);
        held.doing = undefined;
        held.standing = "made";
        this.#sweep(this.#now());
      } else this.#answered({ kind: "note_result", opId, outcome: "refused", code: "refused" });
    }
    this.#changed();
  }

  // ───────────────────────────────────────── time

  /** Lets go of the words whose time has passed. */
  #sweep(now: number): boolean {
    let letGo = false;
    for (const held of this.#held) {
      if (held.before !== undefined && held.before.until <= now) {
        held.before = undefined;
        letGo = true;
      }
      // a note heard to be gone while an op from here goes unanswered: its words don't outstay the time a put-back has
      if (held.seen?.gone && held.now !== undefined && held.seen.at + PUT_BACK_MS - PUT_BACK_MARGIN_MS <= now) {
        held.now = undefined;
        letGo = true;
      }
    }
    // and what the shelf holds for a put-back may have run out with no timer run yet (an app just back from the background): rows
    // placed before that are not handed out again
    const holding = this.#heldBack();
    if (holding !== this.#holding) {
      this.#holding = holding;
      letGo = true;
    }
    return letGo;
  }

  /** Wakes when the next thing time changes is due: the words before a change running out, an op turning slow. */
  #wake(now: number): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const due: number[] = [];
    for (const held of this.#held) {
      if (held.before !== undefined) due.push(held.before.until);
      if (held.doing !== undefined && now - held.doing.sentAt < SLOW_MS) due.push(held.doing.sentAt + SLOW_MS);
      if (held.seen?.gone && held.now !== undefined) due.push(held.seen.at + PUT_BACK_MS - PUT_BACK_MARGIN_MS);
    }
    if (due.length === 0) return;
    this.#timer = setTimeout(
      () => {
        this.#sweep(this.#now());
        this.#changed();
      },
      Math.max(0, Math.min(...due) - now) + 20,
    );
  }

  #changed(): void {
    this.#placed = undefined;
    this.#wake(this.#now());
    for (const listener of [...this.#listeners]) listener();
  }
}
