// What the thread shows, built from the session's events: the committed transcript in seq order, then the person's messages your Sylo hasn't
// committed yet, then your Sylo's messages still being written (rule 20: a reply is numbered once complete). Keys stay the same from a message's
// first appearance to its commit, so a bubble never jumps or flickers when it lands. What a turn did on the way (its steps) is shown with the
// reply being written, then kept with your Sylo's first message from that turn; steps live on this device only and aren't replayed. A side
// thread erased on any device takes its messages here with it (rule 64), and their reactions. Each message shows the person's reaction as your
// Sylo keeps it, or as this device set it and your Sylo hasn't shown back yet (rule 72); each of the person's also holds your Sylo's own
// reaction to it, kept apart from theirs (rules 121 to 124).
//
// A reply is streamed a word at a time into a history that may be thousands of messages long, so the thread keeps its committed messages in
// seq order as they come (each put in its place, never sorted again) and the items they make until one of them changes: a streamed word
// rebuilds only the tail (the messages waiting, refused or being written), and the same state gives the same items, the same array.
import { type ArtifactRef, MAX_MESSAGE_ARTIFACTS } from "@sylo/protocol/client/artifacts";
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { type AroundMessage, type ErrorCode, isProgressMessage, type MessageFrame, type StepFrame } from "@sylo/protocol/client/frames";
import { higherReceipt, type MessageReceipt } from "@sylo/protocol/client/message-states";
import type { ChatEvent, Pending } from "@sylo/protocol/client/session";

/** A message your Sylo deleted for good, as this device heard of it: its id (the person's `clientMessageId`, or your Sylo's `messageId`) and its words. */
export interface DeletedMessage {
  readonly id: string;
  readonly words: string;
}

export type PersonStatus = "sending" | "sent" | "not_sent";

/** One thing a turn did, as this device saw it start and end (client protocol, rules 57 to 60). */
export interface StepView {
  readonly stepId: string;
  readonly state: StepFrame["state"];
  readonly kind: StepFrame["kind"];
  readonly label: string;
  readonly site?: string;
  /** For a step done on the person's Mac (`device`), the app it was done in: `notes`, `mail` (client protocol, rule 87). */
  readonly app?: string;
  readonly thread?: string;
  readonly startedAt: number;
  readonly endedAt?: number;
}

export type ThreadItem =
  | {
      readonly kind: "person";
      readonly key: string;
      readonly text: string;
      readonly status: PersonStatus;
      readonly seq?: number;
      readonly at?: number;
      readonly runId?: string;
      readonly cardId?: string;
      /** The side thread it was written in; absent for the main thread (client protocol, rule 54). */
      readonly thread?: string;
      /** Your Sylo's own message about a paste, and the import source it made (rule 453): its text is fixed copy, the pasted words are in no message. */
      readonly importSource?: string;
      /** The message it answers, by id (client protocol, rules 640 and 641): the `clientMessageId` of one of the person's or the `messageId` of one of your Sylo's. */
      readonly replyToId?: string;
      /** The pictures and files it carries, as your Sylo keeps them (client protocol, rule 547): its words may be empty then. */
      readonly attachments?: readonly AttachmentRef[];
      /** The ids of the attachments a message not yet in your Sylo's record names: what this device holds of each is the sender's to say (rule 548). */
      readonly attachmentIds?: readonly string[];
      /** Why a message wasn't sent: your Sylo refused it. */
      readonly refusal?: ErrorCode;
      /** A message the person spoke (rule 535): how long it ran, and the clip a device plays it from while your Sylo keeps one. Its `text` is the transcript. */
      readonly voice?: { readonly ms: number; readonly clip?: string };
      /** The person's reaction, as your Sylo keeps it or as set here and not yet shown back (rules 69 to 73). */
      readonly reaction?: string;
      /** Your Sylo's own reaction to this message, as it keeps it: never the person's to set or take back (rules 121 to 124). */
      readonly syloReaction?: string;
      /** The highest state this connection knows of the message (rules 1012 and 1013): `sent` when it saw the `ack`, then what `message_state` told. Never goes down. */
      readonly receipt?: MessageReceipt;
    }
  | {
      readonly kind: "sylo";
      readonly key: string;
      readonly text: string;
      readonly isStreaming: boolean;
      readonly seq?: number;
      readonly at?: number;
      /** The side thread it answers in; absent for the main thread (client protocol, rule 55). */
      readonly thread?: string;
      /**
       * The turn that wrote it, by the name your Sylo gives the turn (client protocol, rule 172): content-free, and compared for equality
       * alone, to tell which of your Sylo's messages one turn wrote. Absent from an older Sylo, and on a message no turn wrote.
       */
      readonly turn?: string;
      /** The background run that wrote it (rule 172): a run's message is never a turn's reply. */
      readonly runId?: string;
      /**
       * On a run's message, the `messageId` of the message that opened the reply the run was started in (rule 172, capability `reply_opener`): the one row a task's
       * words join. Absent when the server named none, and the message is a row of its own.
       */
      readonly opener?: string;
      /** On Sylo's end message of an import (capability `import_status`): the import it ends, by its source id. Nothing else names an import; no id is read to find it. */
      readonly importSource?: string;
      /** What the turn did on its way to this message, on the first message it wrote. */
      readonly steps?: readonly StepView[];
      /** The person's reaction, as your Sylo keeps it or as set here and not yet shown back (rules 69 to 73). */
      readonly reaction?: string;
      /** The documents hanging under it (rule 432), each as it stands now: the latest version this device has heard of. Newest write first. */
      readonly artifacts?: readonly ArtifactRef[];
      /** The ids among `artifacts` that your Sylo has since said are gone (rule 433): deleted, their thread erased, or released. */
      readonly goneArtifacts?: readonly string[];
    }
  /** Earlier messages this device doesn't have: the replay starts after them. */
  | { readonly kind: "gap"; readonly key: string; readonly missing: number };

interface Acked {
  readonly seq: number;
  readonly pending: Pending;
}

/** A committed or acknowledged message's item, with what it was built from. */
interface Row {
  readonly from: MessageFrame | Acked;
  readonly steps: readonly StepView[];
  readonly reaction: string | undefined;
  readonly syloReaction: string | undefined;
  readonly receipt: MessageReceipt | undefined;
  readonly artifacts: readonly ArtifactRef[] | undefined;
  readonly gone: readonly string[] | undefined;
  readonly item: ThreadItem;
}

const NO_STEPS: readonly StepView[] = [];
const NO_PENDING: readonly Pending[] = [];
const NO_REACTIONS: ReadonlyMap<number, string | undefined> = new Map();
const NO_DELETING: ReadonlySet<number> = new Set();

/** The key of a person's message in the thread, from its `clientMessageId`: the id its row has on screen (features/chat/thread-map.ts). */
export const personKey = (clientMessageId: string): string => `p:${clientMessageId}`;
export const syloKey = (messageId: string): string => `s:${messageId}`;
/** Whether a thread key is a task's progress line (a `progress-` message, which the loop writes while a task works): a status, never a message the task wrote. */
export const isProgressKey = (key: string): boolean => key.startsWith(syloKey("")) && isProgressMessage(key.slice(syloKey("").length));

/** The run of one thread's messages read around an old one, `lo` to `hi` by seq, that the thread shows in place of its live end (rule 394). */
export interface HistoryWindow {
  readonly thread: string | undefined;
  readonly lo: number;
  readonly hi: number;
}

/** What `keepable` gives: messages in seq order, the reactions on them (seq, emoji), and the highest seq the thread has heard. */
export interface KeptMessages {
  readonly frames: readonly MessageFrame[];
  readonly reactions: readonly (readonly [number, string])[];
  readonly syloReactions: readonly (readonly [number, string])[];
  readonly lastSeq: number;
}

/** The most messages whose state a thread holds (rule 1014 keeps 64 at the server). */
const MAX_RECEIPTS = 128;

export class Thread {
  readonly #committed = new Map<number, MessageFrame>();
  // Acknowledged messages of this device's, until their committed `message` arrives (rule 21: right after the ack).
  readonly #acked = new Map<string, Acked>();
  // The state of each message of the person's this connection has been told, by seq (rule 1013): bounded, the one raised longest ago let go first.
  readonly #receipts = new Map<number, MessageReceipt>();
  // The person's messages that are not sent: refused by your Sylo (with its code), or taken back from the device too old to go by themselves (`unsent`).
  readonly #notSent: { readonly pending: Pending; readonly refusal?: ErrorCode; readonly unsent?: true; hidden: boolean }[] = [];
  // Gaps by the seq of the first message after them.
  readonly #gaps = new Map<number, number>();
  // What the thread shows of the history it holds (rules 40 and 394): the replay's messages and what was read before them without a hole in
  // between, as far down as `#floors` (by thread, "" the main thread) says, the replay's own first `seq` where it says nothing; and, when a
  // message older than all that was opened, the one run of its thread's messages read around it. Messages read beyond both are held, not shown.
  readonly #floors = new Map<string, number>();
  #syncFloor = 0;
  #window: HistoryWindow | undefined;
  // Your Sylo's messages being written, in the order they started, their text so far, their thread, and the turn or the run writing them.
  readonly #streams = new Map<string, { readonly text: string; readonly thread?: string; readonly turn?: string; readonly runId?: string }>();
  // The streams a lost connection cut off (rule 42): each stays on screen as it stood until the next sync says how it goes on. Its catch-up
  // `delta` holds the text so far and replaces it, its `message` ends it, and the sync's end lets go of any it said nothing of. So a reply
  // never leaves the screen while the connection comes back, and no word of it shows twice.
  readonly #cut = new Set<string>();
  // The running turn's steps, until its first message lands; then each message's steps by its messageId.
  readonly #steps = new Map<string, StepView>();
  readonly #stepsOf = new Map<string, readonly StepView[]>();
  readonly #now: () => number;
  #lastSeq = 0;
  // The side threads erased while this device was connected or since its replay, by the erasure's seq: one written in again after it is back.
  readonly #erased = new Map<string, number>();
  // Every side thread's latest erasure this device has heard of, by its seq, kept after the thread is written in again: what the backend
  // holds may still lack the erasure while the history lags (rule 68), and an export reads the backend (src/core/export).
  readonly #erasures = new Map<string, number>();
  // The person's reactions as your Sylo keeps them, by the message's seq (rule 70).
  readonly #reactions = new Map<number, string>();
  // Your Sylo's own reactions to the person's messages, by the message's seq (rule 122): a map of their own, so neither is shown as the other's.
  readonly #syloReactions = new Map<number, string>();
  // The documents this device knows, by id, each at its latest version (rule 433): from messages, `artifact` frames and library pages. Those your
  // Sylo said are gone are kept apart, so a message that still carries one shows it gone.
  readonly #documents = new Map<string, ArtifactRef>();
  readonly #gone = new Set<string>();
  // The documents in Trash (capability `doc_trash`): shown gone wherever a message carries one, until an `artifact` without `trashed` puts it back.
  readonly #trashed = new Set<string>();
  // The messages your Sylo deleted for good (client protocol, rule 644), by seq: one a sync, a late replay or a lagging history brings again is
  // never shown. Cleared with the rest when your Sylo's transcript starts over.
  readonly #deleted = new Set<number>();
  // The words and id of each message deleted while this device was connected, by seq: a reply that still quotes one shows "Deleted message".
  readonly #deletedWords = new Map<number, DeletedMessage>();
  #deletedView: readonly DeletedMessage[] | undefined;
  // Each message's row as items() last built it, by seq: one nothing changed on is the same object, so a sync's frames rebuild only what changed.
  #rows = new Map<number, Row>();
  // The committed and acknowledged messages in seq order, each put in its place as it comes: what items() walks, never sorted again.
  #order: (MessageFrame | Acked)[] = [];
  // What items() last built, kept until what it was built from changes: the committed part (with its gaps) and the reactions it read, the
  // tail after it and the queue it read, and the whole. Undefined once something it shows has changed.
  #body: readonly ThreadItem[] | undefined;
  #bodyReacting: ReadonlyMap<number, string | undefined> | undefined;
  #bodyDeleting: ReadonlySet<number> | undefined;
  #tail: readonly ThreadItem[] | undefined;
  #tailPending: readonly Pending[] = [];
  #items: readonly ThreadItem[] | undefined;
  // Each change of the committed part counted (`#bodyChanged`): what the device's saved copy is written again on (core/chat/use-chat.ts keepChat).
  #storedChanges = 0;
  // Each message waiting for its ack, as the tail last showed it: the same object while the message is the same.
  readonly #waiting = new WeakMap<Pending, ThreadItem>();
  // The getters' answers, kept until what they read changes, so a snapshot built again holds the same objects.
  #stepsView: readonly StepView[] | undefined;
  #documentsView: readonly ArtifactRef[] | undefined;
  #erasedView: readonly string[] | undefined;
  #erasuresView: ReadonlyMap<string, number> | undefined;

  constructor(now: () => number = () => Date.now()) {
    this.#now = now;
  }

  /**
   * Takes a step's events. `pending` is the session's queue as the events leave it, which the acks are matched against. False when they
   * changed nothing it shows: each a reaction it already held, as a sync repeats them.
   */
  apply(events: readonly ChatEvent[], pendingBefore: readonly Pending[]): boolean {
    let changed = false;
    for (const event of events) {
      if (event.kind === "reaction") {
        changed = this.#reacted(keepReaction(this.#reactions, event.reaction.seq, event.reaction.emoji)) || changed;
      } else if (event.kind === "sylo_reaction") {
        changed = this.#reacted(keepReaction(this.#syloReactions, event.reaction.seq, event.reaction.emoji)) || changed;
      } else if (event.kind !== "thread" && event.kind !== "chat" && event.kind !== "chats_page") {
        // a side thread's title, pin and archive are the store's to keep, not the transcript's
        this.#take(event, pendingBefore);
        changed = true;
      }
    }
    return changed;
  }

  /**
   * The thread as it reads now, with the person's messages that wait for an ack, and `reacting`: this device's reactions your Sylo hasn't
   * shown back yet, shown over its own (undefined for one taken back); and `deleting`: the seqs this device asked to delete whose deletion your
   * Sylo hasn't shown back yet, hidden at once (rule 647).
   */
  items(
    pending: readonly Pending[],
    reacting: ReadonlyMap<number, string | undefined> = NO_REACTIONS,
    deleting: ReadonlySet<number> = NO_DELETING,
  ): readonly ThreadItem[] {
    let isNew = false;
    if (this.#body === undefined || reacting !== this.#bodyReacting || deleting !== this.#bodyDeleting) {
      this.#body = this.#committedItems(reacting, deleting);
      this.#bodyReacting = reacting;
      this.#bodyDeleting = deleting;
      isNew = true;
    }
    if (this.#tail === undefined || !sameList(pending, this.#tailPending)) {
      this.#tail = this.#tailItems(pending);
      this.#tailPending = pending;
      isNew = true;
    }
    if (isNew || this.#items === undefined) {
      const window = this.#window;
      const tail = window === undefined ? this.#tail : this.#tail.filter((item) => !("thread" in item) || item.thread !== window.thread);
      this.#items = tail.length === 0 ? this.#body : [...this.#body, ...tail];
    }
    return this.#items;
  }

  /** The committed and acknowledged messages in seq order, with the gaps before them: each row the one built last while nothing it shows changed. */
  #committedItems(reacting: ReadonlyMap<number, string | undefined>, deleting: ReadonlySet<number>): readonly ThreadItem[] {
    const items: ThreadItem[] = [];
    const rows = new Map<number, Row>();
    for (const from of this.#order) {
      if (deleting.has(from.seq) || !this.#shown(from)) {
        continue;
      }
      const missing = this.#gaps.get(from.seq);
      if (missing !== undefined) {
        items.push({ kind: "gap", key: `gap:${from.seq}`, missing });
      }
      const row = this.#row(from, reacting.has(from.seq) ? reacting.get(from.seq) : this.#reactions.get(from.seq), this.#syloReactions.get(from.seq));
      rows.set(from.seq, row);
      items.push(row.item);
    }
    this.#rows = rows;
    return items;
  }

  /** What follows the committed messages: the person's waiting for an ack, those refused, and your Sylo's still being written. */
  #tailItems(pending: readonly Pending[]): readonly ThreadItem[] {
    const items: ThreadItem[] = [];
    for (const waiting of pending) {
      let item = this.#waiting.get(waiting);
      if (item === undefined) {
        item = { ...personFields(waiting), status: "sending" };
        this.#waiting.set(waiting, item);
      }
      items.push(item);
    }
    for (const { pending: refused, refusal, hidden } of this.#notSent) {
      if (!hidden) {
        items.push({ ...personFields(refused), status: "not_sent", ...(refusal === undefined ? {} : { refusal }) });
      }
    }
    // The turn's steps go with the first message being written in its thread: one in another thread is a task's.
    const pendingSteps = this.pendingSteps;
    const stepsThread = pendingSteps.at(-1)?.thread;
    let stepsShown = false;
    for (const [messageId, stream] of this.#streams) {
      const shows: boolean = !stepsShown && stream.thread === stepsThread;
      stepsShown ||= shows;
      items.push({
        kind: "sylo",
        key: syloKey(messageId),
        text: stream.text,
        isStreaming: true,
        ...threadOf(stream),
        ...whoseOf(stream),
        ...stepsOf(shows ? pendingSteps : []),
      });
    }
    return items;
  }

  /** What the running turn has done so far, before its first message lands. */
  get pendingSteps(): readonly StepView[] {
    this.#stepsView ??= [...this.#steps.values()];
    return this.#stepsView;
  }

  /** Whether your Sylo is writing a message now. */
  get isStreaming(): boolean {
    return this.#streams.size > 0;
  }

  get lastSeq(): number {
    return this.#lastSeq;
  }

  /** The run of messages shown in place of a thread's live end, or undefined while every thread shows its own end. */
  get window(): HistoryWindow | undefined {
    return this.#window;
  }

  /** Whether the transcript shows `entry`: the window's run for the window's thread, otherwise what lies at or above its thread's floor. */
  #shown(entry: MessageFrame | Acked): boolean {
    if ("pending" in entry) {
      return true;
    }
    const window = this.#window;
    if (window !== undefined && entry.thread === window.thread) {
      return entry.seq >= window.lo && entry.seq <= window.hi;
    }
    return entry.seq >= this.#floorOf(entry.thread);
  }

  #floorOf(thread: string | undefined): number {
    return this.#floors.get(thread ?? "") ?? this.#syncFloor;
  }

  /**
   * Holds messages read around one (rules 387 to 395) beside the ones the sync brought, in their places by seq; a message already held stays as it
   * is. They show only once `reach` or `openWindow` says so. Nothing here moves what the connection's sync counts as held. Returns how many were new.
   * The history may lag (rule 68): a message deleted for good, or older than its side thread's latest erasure, is never held again.
   */
  hold(messages: readonly AroundMessage[], thread: string | undefined): number {
    const erasedBelow = thread === undefined ? 0 : (this.#erasures.get(thread) ?? 0);
    let added = 0;
    for (const message of messages) {
      if (this.#committed.has(message.seq) || this.#deleted.has(message.seq) || message.seq < erasedBelow) {
        continue;
      }
      const frame = { type: "message", ...message, ...(thread === undefined ? {} : { thread }) } as MessageFrame;
      this.#committed.set(frame.seq, frame);
      this.#place(frame);
      if (frame.from === "sylo" && frame.artifacts !== undefined) {
        for (const ref of frame.artifacts) {
          this.#hold(ref);
        }
        this.#documentsChanged();
      }
      added += 1;
    }
    return added;
  }

  /** The seq of the oldest or newest message of `thread` the transcript shows, or undefined when it shows none of its own. */
  edge(thread: string | undefined, end: "oldest" | "newest"): number | undefined {
    const order = this.#order;
    for (let n = 0; n < order.length; n += 1) {
      const entry = order[end === "oldest" ? n : order.length - 1 - n] as MessageFrame | Acked;
      if (!("pending" in entry) && entry.thread === thread && this.#shown(entry)) {
        return entry.seq;
      }
    }
    return undefined;
  }

  /**
   * The newest messages of the live view (whatever the window is) to keep on the device for the next launch (core/chat/kept-chat.ts): up to
   * `main` of the main thread's and `side` of each side thread's, in seq order, with the reactions on them. Every side thread keeps its own:
   * the next launch's sync brings only what is newer than all of them, so a thread left out would open empty.
   */
  keepable(main: number, side: number): KeptMessages {
    const counts = new Map<string, number>();
    const frames: MessageFrame[] = [];
    for (let n = this.#order.length - 1; n >= 0; n -= 1) {
      const entry = this.#order[n] as MessageFrame | Acked;
      if ("pending" in entry || this.#deleted.has(entry.seq) || entry.seq < this.#floorOf(entry.thread)) {
        continue;
      }
      const key = entry.thread ?? "";
      const count = counts.get(key) ?? 0;
      if (count >= (key === "" ? main : side)) {
        continue;
      }
      counts.set(key, count + 1);
      frames.push(entry);
    }
    frames.reverse();
    const seqs = new Set(frames.map((frame) => frame.seq));
    const pick = (map: ReadonlyMap<number, string>) => [...map].filter(([seq]) => seqs.has(seq));
    return { frames, reactions: pick(this.#reactions), syloReactions: pick(this.#syloReactions), lastSeq: this.#lastSeq };
  }

  /** The seq of the oldest message of `thread` in the live view, whatever the window is: where a run read forward from the past meets it. */
  liveOldest(thread: string | undefined): number | undefined {
    const floor = this.#floorOf(thread);
    for (const entry of this.#order) {
      if (!("pending" in entry) && entry.thread === thread && entry.seq >= floor) {
        return entry.seq;
      }
    }
    return undefined;
  }

  /** What was read before the live view without a hole in between is part of it now: its thread shows down to `seq`. */
  reach(thread: string | undefined, seq: number): void {
    const key = thread ?? "";
    this.#floors.set(key, Math.min(this.#floors.get(key) ?? this.#syncFloor, seq));
    this.#bodyChanged();
  }

  /** The thread shows the run `lo` to `hi` of its own messages in place of its live end. */
  openWindow(thread: string | undefined, lo: number, hi: number): void {
    this.#window = { thread, lo, hi };
    this.#bodyChanged();
    this.#tailChanged();
  }

  /** The window grows to take `lo` and `hi`. */
  growWindow(lo: number, hi: number): void {
    if (this.#window !== undefined) {
      this.#window = { ...this.#window, lo: Math.min(this.#window.lo, lo), hi: Math.max(this.#window.hi, hi) };
      this.#bodyChanged();
    }
  }

  /**
   * Lets go of the messages of `thread` farthest from the reader once more than `max` are shown: the newest ones when the reader came up (`keep` the
   * oldest), the oldest ones when the reader went down (`keep` the newest). What is let go is still held, not shown: reading toward it shows it again.
   * Reading up the live view, the part let go is the live end itself: the thread then shows a window from its oldest row, and the live view is
   * what the sync replayed, where the window meets it again on the way down. Returns whether anything was let go.
   */
  trim(thread: string | undefined, max: number, keep: "oldest" | "newest"): boolean {
    const seqs: number[] = [];
    for (const entry of this.#order) {
      if (!("pending" in entry) && entry.thread === thread && this.#shown(entry)) {
        seqs.push(entry.seq);
      }
    }
    if (seqs.length <= max) {
      return false;
    }
    const window = this.#window;
    if (window !== undefined && window.thread === thread) {
      this.#window = keep === "oldest" ? { ...window, hi: seqs[max - 1] as number } : { ...window, lo: seqs[seqs.length - max] as number };
    } else if (window === undefined && keep === "oldest") {
      this.#floors.delete(thread ?? "");
      this.#window = { thread, lo: seqs[0] as number, hi: seqs[max - 1] as number };
    } else {
      return false;
    }
    this.#bodyChanged();
    this.#tailChanged();
    return true;
  }

  /** The thread goes back to its live end; with `join`, what the window showed stays above it, nothing lying between the two. */
  closeWindow(join = false): void {
    const window = this.#window;
    if (window === undefined) {
      return;
    }
    this.#window = undefined;
    if (join) {
      this.reach(window.thread, window.lo);
    }
    this.#bodyChanged();
    this.#tailChanged();
  }

  /** The side threads erased, here or on another device, and not written in since. */
  get erased(): readonly string[] {
    this.#erasedView ??= [...this.#erased.keys()];
    return this.#erasedView;
  }

  /** The messages deleted while this device was connected, with their words: what a reply's quote of one is told from (rule 646). */
  get deletedMessages(): readonly DeletedMessage[] {
    this.#deletedView ??= [...this.#deletedWords.values()];
    return this.#deletedView;
  }

  /** Each side thread's latest erasure heard of, by seq, written in since or not: every message of it below that seq is gone. */
  get erasures(): ReadonlyMap<string, number> {
    this.#erasuresView ??= new Map(this.#erasures);
    return this.#erasuresView;
  }

  #take(event: ChatEvent, pendingBefore: readonly Pending[]): void {
    switch (event.kind) {
      case "welcome":
        this.#welcome(event.isReset);
        break;
      case "disconnected":
        this.#cutStreams();
        this.#steps.clear();
        this.#stepsChanged();
        break;
      case "step":
        this.#step(event.step);
        this.#stepsChanged();
        break;
      case "gap":
        this.#gaps.set(event.before, event.missing);
        this.#syncFloor = Math.max(this.#syncFloor, event.before);
        this.#bodyChanged();
        break;
      case "erased":
        this.#erase(event.thread, event.seq);
        break;
      case "message_deleted":
        this.#delete(event.message, event.seq);
        break;
      case "acked":
        this.#ack(event.clientMessageId, event.seq, pendingBefore);
        this.#receipt([event.seq], "sent");
        break;
      case "message_state":
        this.#receipt(event.seqs, event.state);
        break;
      case "message":
        this.#message(event.message);
        break;
      case "artifact":
        if (event.artifact.trashed !== undefined) {
          this.#documents.delete(event.artifact.id);
          this.#trashed.add(event.artifact.id);
        } else {
          this.#trashed.delete(event.artifact.id);
          this.#hold(event.artifact);
          this.#hang(event.artifact);
        }
        this.#documentsChanged();
        break;
      case "artifact_gone":
        this.#documents.delete(event.id);
        this.#gone.add(event.id);
        this.#documentsChanged();
        break;
      case "artifacts_page":
        if (event.outcome === "answered") {
          for (const ref of event.artifacts) {
            this.#hold(ref);
          }
          this.#documentsChanged();
        }
        break;
      case "delta":
        this.#delta(event);
        break;
      case "synced":
        this.#synced();
        break;
      case "refused":
        if (event.pending !== undefined) {
          this.#notSent.push({ pending: event.pending, refusal: event.code, hidden: false });
          this.#tailChanged();
        }
        break;
      default:
        break;
    }
  }

  /** A connection's welcome: what was being written is gone, and after a reset on your Sylo's side all this device held (rule 41). */
  #welcome(isReset: boolean): void {
    if (isReset) {
      this.#committed.clear();
      this.#gaps.clear();
      this.#floors.clear();
      this.#syncFloor = 0;
      this.#window = undefined;
      this.#stepsOf.clear();
      this.#reactions.clear();
      this.#syloReactions.clear();
      this.#receipts.clear();
      this.#deleted.clear();
      this.#deletedWords.clear();
      this.#deletedView = undefined;
      this.#documents.clear();
      this.#gone.clear();
      this.#trashed.clear();
      this.#lastSeq = 0;
      this.#keepOrder();
      this.#documentsChanged();
      this.#streams.clear();
      this.#cut.clear();
    }
    this.#cutStreams();
    this.#steps.clear();
    this.#stepsChanged();
  }

  /**
   * A reply's words: a stream the connection cut off takes the sync's catch-up as its text so far, and so does a delta that replaces (rule 22,
   * capability `delta_replace`); an empty one takes the reply back, and nothing of it shows until its next delta. Any other delta appends.
   */
  #delta(event: Extract<ChatEvent, { kind: "delta" }>): void {
    const cut = this.#cut.delete(event.messageId);
    if (event.replace === true && event.text === "") {
      if (this.#streams.delete(event.messageId)) {
        this.#tailChanged();
      }
      return;
    }
    const before = cut || event.replace === true ? "" : (this.#streams.get(event.messageId)?.text ?? "");
    this.#streams.set(event.messageId, { text: `${before}${event.text}`, ...threadOf(event), ...whoseOf(event) });
    this.#tailChanged();
  }

  /** The sync said everything your Sylo is still writing: a cut stream it said nothing of has ended, and its message was in the replay. */
  #synced(): void {
    if (this.#cut.size === 0) {
      return;
    }
    for (const messageId of this.#cut) {
      this.#streams.delete(messageId);
    }
    this.#cut.clear();
    this.#tailChanged();
  }

  /** What was being written is cut off (rule 42): it stays on screen, as it stood, until the sync says how it goes on. */
  #cutStreams(): void {
    for (const messageId of this.#streams.keys()) {
      this.#cut.add(messageId);
    }
  }

  /** This device's message `clientMessageId` acknowledged as `seq`: shown sent, in its place, until its committed message comes. */
  #ack(clientMessageId: string, seq: number, pendingBefore: readonly Pending[]): void {
    const pending = pendingBefore.find((item) => item.frame.clientMessageId === clientMessageId);
    if (pending === undefined || this.#committed.has(seq) || this.#deleted.has(seq)) {
      return;
    }
    const acked = { seq, pending };
    const was = this.#acked.get(clientMessageId);
    this.#acked.set(clientMessageId, acked);
    if (was !== undefined) {
      this.#unplace(was);
    }
    this.#place(acked);
    this.#bodyChanged();
  }

  /** The messages `seqs` reached `state`: a message keeps the highest it was told, so a late or repeated frame changes nothing (rule 1013). */
  #receipt(seqs: readonly number[], state: MessageReceipt): void {
    let changed = false;
    for (const seq of seqs) {
      const held = this.#receipts.get(seq);
      const raised = higherReceipt(held, state);
      if (raised !== held && raised !== undefined) {
        this.#receipts.delete(seq);
        this.#receipts.set(seq, raised);
        changed = true;
      }
    }
    // a thread shows words only under its newest messages, so the latest few are all it ever needs
    while (this.#receipts.size > MAX_RECEIPTS) {
      const oldest = this.#receipts.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.#receipts.delete(oldest);
    }
    if (changed) {
      this.#bodyChanged();
    }
  }

  #message(arrived: MessageFrame): void {
    const { frame, elsewhere } = withoutOthers(arrived);
    if (this.#deleted.has(frame.seq)) {
      // deleted for good: a replay or a lagging history never brings it back (rule 644)
      this.#lastSeq = Math.max(this.#lastSeq, frame.seq);
      return;
    }
    if (frame.thread !== undefined && frame.seq > (this.#erased.get(frame.thread) ?? Number.POSITIVE_INFINITY)) {
      this.#erased.delete(frame.thread);
      this.#erasedChanged();
    }
    const was = this.#committed.get(frame.seq);
    this.#committed.set(frame.seq, frame);
    if (was === undefined) {
      this.#place(frame);
    } else {
      this.#replace(was, frame);
    }
    this.#bodyChanged();
    this.#lastSeq = Math.max(this.#lastSeq, frame.seq);
    this.#holdCarried(frame, elsewhere);
    if (frame.from === "person") {
      const acked = this.#acked.get(frame.clientMessageId);
      if (acked !== undefined) {
        this.#acked.delete(frame.clientMessageId);
        this.#unplace(acked);
      }
      // a message taken back as not sent that your Sylo had stored after all (its ack lost with the app) is no longer one
      const unsent = this.#notSent.findIndex(({ pending }) => pending.frame.clientMessageId === frame.clientMessageId);
      if (unsent >= 0) {
        this.#notSent.splice(unsent, 1);
        this.#tailChanged();
      }
      return;
    }
    this.#streams.delete(frame.messageId);
    this.#cut.delete(frame.messageId);
    this.#tailChanged();
    // A run's messages report on its own work; a turn's first message takes the steps that led to it.
    if (frame.runId === undefined && this.#steps.size > 0) {
      this.#stepsOf.set(frame.messageId, this.pendingSteps);
      this.#steps.clear();
      this.#stepsChanged();
    }
  }

  /** Puts a committed or acknowledged message in its place by seq: after every one numbered as low, a committed one before an ack of its seq. */
  #place(entry: MessageFrame | Acked): void {
    const order = this.#order;
    let at = order.length;
    // nearly always the newest: the end
    if (at > 0 && (order[at - 1] as MessageFrame | Acked).seq > entry.seq) {
      let low = 0;
      let high = at;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if ((order[middle] as MessageFrame | Acked).seq <= entry.seq) {
          low = middle + 1;
        } else {
          high = middle;
        }
      }
      at = low;
    }
    if (!("pending" in entry)) {
      while (at > 0 && (order[at - 1] as MessageFrame | Acked).seq === entry.seq && "pending" in (order[at - 1] as MessageFrame | Acked)) {
        at -= 1;
      }
    }
    order.splice(at, 0, entry);
  }

  /** Where `entry` is in the order, or -1. */
  #placeOf(entry: MessageFrame | Acked): number {
    const order = this.#order;
    let low = 0;
    let high = order.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((order[middle] as MessageFrame | Acked).seq < entry.seq) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    for (let at = low; at < order.length && (order[at] as MessageFrame | Acked).seq === entry.seq; at += 1) {
      if (order[at] === entry) {
        return at;
      }
    }
    return -1;
  }

  #unplace(entry: MessageFrame | Acked): void {
    const at = this.#placeOf(entry);
    if (at >= 0) {
      this.#order.splice(at, 1);
    }
  }

  #replace(was: MessageFrame, now: MessageFrame): void {
    const at = this.#placeOf(was);
    if (at >= 0) {
      this.#order[at] = now;
    } else {
      this.#place(now);
    }
  }

  /** Keeps in the order only what the thread still holds, after an erasure or a reset let messages go. */
  #keepOrder(): void {
    this.#order = this.#order.filter((entry) =>
      "pending" in entry ? this.#acked.get(entry.pending.frame.clientMessageId) === entry : this.#committed.get(entry.seq) === entry,
    );
    this.#bodyChanged();
  }

  /** Whether a reaction changed what a row shows; the rows are built again if it did. */
  #reacted(changed: boolean): boolean {
    if (changed) {
      this.#bodyChanged();
    }
    return changed;
  }

  #bodyChanged(): void {
    this.#body = undefined;
    this.#storedChanges += 1;
  }

  /** Raised whenever the stored part of the thread (its messages, their reactions, what is shown of them) may have changed, a reply being written aside. */
  get storedChanges(): number {
    return this.#storedChanges;
  }

  #tailChanged(): void {
    this.#tail = undefined;
  }

  /**
   * Takes the refused message of row `key` to send again, and hides its row while that send is made (its new send is a row of its own): its words,
   * side thread, attachments and the message it answers come back. The row is not gone until `settleRefused` says the new send was taken, so words
   * that could not be sent again are never lost. Undefined when no such refused message is held, or it was a card's answer, which has no words to
   * send again.
   */
  takeRefused(key: string): Pending | undefined {
    const held = this.#notSent.find(({ pending }) => personKey(pending.frame.clientMessageId) === key && pending.frame.type !== "card_answer");
    if (held === undefined) {
      return undefined;
    }
    held.hidden = true;
    this.#tailChanged();
    return held.pending;
  }

  /**
   * Shows messages a previous launch kept unsent, too old to go by themselves, as not sent: each waits for the person's Retry (under its own id) or Delete.
   * One already shown is not shown twice.
   */
  showUnsent(messages: readonly Pending[]): void {
    for (const pending of messages) {
      if (!this.#notSent.some((held) => held.pending.frame.clientMessageId === pending.frame.clientMessageId)) {
        this.#notSent.push({ pending, unsent: true, hidden: false });
        this.#tailChanged();
      }
    }
  }

  /** The messages shown not sent because they were taken back too old to go by themselves, as the device keeps them until Retry or Delete. */
  get unsent(): readonly Pending[] {
    // asked on every step the chat takes (./store.ts `#tellOutbox`): nearly always none
    return this.#notSent.length === 0 ? NO_PENDING : this.#notSent.flatMap(({ pending, unsent }) => (unsent === true ? [pending] : []));
  }

  /** Whether the thread holds a message of the person's under `clientMessageId`: committed, or acknowledged and on its way to being. */
  holdsPerson(clientMessageId: string): boolean {
    if (this.#acked.has(clientMessageId)) {
      return true;
    }
    for (const frame of this.#committed.values()) {
      if (frame.from === "person" && frame.clientMessageId === clientMessageId) {
        return true;
      }
    }
    return false;
  }

  /** Whether row `key` is a message taken back too old to go by itself (`showUnsent`), not one your Sylo refused. */
  isUnsent(key: string): boolean {
    return this.#notSent.some(({ pending, unsent }) => unsent === true && personKey(pending.frame.clientMessageId) === key);
  }

  /** Takes the refused message of row `key` out of the thread for good (the person's Delete under "Not sent"). False when no such refused message is held. */
  discardRefused(key: string): boolean {
    const at = this.#notSent.findIndex(({ pending }) => personKey(pending.frame.clientMessageId) === key);
    if (at < 0) {
      return false;
    }
    this.#notSent.splice(at, 1);
    this.#tailChanged();
    return true;
  }

  /** The new send of a message `takeRefused` took was taken (`sent`): the refused row is done with. Otherwise it is back in the thread as it was. */
  settleRefused(key: string, sent: boolean): void {
    const at = this.#notSent.findIndex(({ pending, hidden }) => hidden && personKey(pending.frame.clientMessageId) === key);
    const held = this.#notSent[at];
    if (held === undefined) {
      return;
    }
    if (sent) {
      this.#notSent.splice(at, 1);
    } else {
      held.hidden = false;
    }
    this.#tailChanged();
  }

  /** The running turn's steps changed: they show with the reply being written, in the tail. */
  #stepsChanged(): void {
    this.#stepsView = undefined;
    this.#tail = undefined;
  }

  /** A document changed: the library's list, and the rows of the messages that carry it. */
  #documentsChanged(): void {
    this.#documentsView = undefined;
    this.#body = undefined;
  }

  #erasedChanged(): void {
    this.#erasedView = undefined;
    this.#erasuresView = undefined;
  }

  /** Holds the documents a message of your Sylo carries, and hangs on the messages they name the ones it carried for another. */
  #holdCarried(frame: MessageFrame, elsewhere: readonly ArtifactRef[]): void {
    if (frame.from !== "sylo" || (frame.artifacts === undefined && elsewhere.length === 0)) {
      return;
    }
    for (const ref of [...(frame.artifacts ?? []), ...elsewhere]) {
      this.#hold(ref);
    }
    for (const ref of elsewhere) {
      this.#hang(ref);
    }
    this.#documentsChanged();
  }

  /**
   * Hangs `ref` on the held message of your Sylo its `seq` names, when that message does not carry the document yet (rule 444). A reference that
   * names a message already carrying it changes nothing: the same frame stays in its place and no row is rebuilt.
   */
  #hang(ref: ArtifactRef): void {
    if (ref.seq === undefined || this.#gone.has(ref.id)) {
      return;
    }
    const frame = this.#committed.get(ref.seq);
    if (frame === undefined || frame.from !== "sylo" || frame.artifacts?.some((carried) => carried.id === ref.id)) {
      return;
    }
    const hung: MessageFrame = { ...frame, artifacts: [ref, ...(frame.artifacts ?? [])].slice(0, MAX_MESSAGE_ARTIFACTS) };
    this.#committed.set(ref.seq, hung);
    this.#replace(frame, hung);
    this.#bodyChanged();
  }

  /** Keeps `ref` if it is newer than the one held; a document your Sylo said is gone stays gone. */
  #hold(ref: ArtifactRef): void {
    if (this.#gone.has(ref.id)) {
      return;
    }
    const held = this.#documents.get(ref.id);
    if (held === undefined || ref.version >= held.version) {
      this.#documents.set(ref.id, ref);
    }
  }

  /** The documents this device knows that are not gone, the latest change first (the library as far as it has been read, and every card). */
  get documents(): readonly ArtifactRef[] {
    // ISO times in one shape order as text does
    this.#documentsView ??= [...this.#documents.values()].sort((a, b) => b.changedAt.localeCompare(a.changedAt));
    return this.#documentsView;
  }

  /** Every message of `thread` before its erasure goes, the person's not yet sent there too, with what was being written or done there. */
  #erase(thread: string, seq: number): void {
    this.#erased.set(thread, Math.max(seq, this.#erased.get(thread) ?? 0));
    this.#erasures.set(thread, Math.max(seq, this.#erasures.get(thread) ?? 0));
    for (const [at, frame] of this.#committed) {
      if (frame.thread === thread && at < seq) {
        this.#committed.delete(at);
        this.#gaps.delete(at);
        this.#reactions.delete(at);
        this.#syloReactions.delete(at);
        if (frame.from === "sylo") {
          this.#stepsOf.delete(frame.messageId);
        }
      }
    }
    deleteWhere(this.#acked, (acked) => frameThread(acked.pending) === thread && acked.seq < seq);
    this.#notSent.splice(0, this.#notSent.length, ...this.#notSent.filter((refused) => frameThread(refused.pending) !== thread));
    deleteWhere(this.#streams, (stream) => stream.thread === thread);
    deleteWhere(this.#steps, (step) => step.thread === thread);
    this.#lastSeq = Math.max(this.#lastSeq, seq);
    this.#keepOrder();
    this.#stepsChanged();
    this.#erasedChanged();
  }

  /**
   * Message `message` deleted for good (rules 643 to 648), on this device or another: out of the transcript, its reaction and steps with it, and
   * remembered so that nothing replays it. The gap marker that stood before it moves to the message after it.
   */
  #delete(message: number, seq: number): void {
    this.#deleted.add(message);
    const frame = this.#committed.get(message);
    if (frame !== undefined) {
      this.#deletedWords.set(message, { id: frame.from === "sylo" ? frame.messageId : frame.clientMessageId, words: frame.text });
      this.#deletedView = undefined;
    }
    this.#committed.delete(message);
    this.#reactions.delete(message);
    this.#syloReactions.delete(message);
    if (frame?.from === "sylo") {
      this.#stepsOf.delete(frame.messageId);
    }
    for (const [clientMessageId, acked] of this.#acked) {
      if (acked.seq === message) {
        this.#acked.delete(clientMessageId);
      }
    }
    const missing = this.#gaps.get(message);
    if (missing !== undefined) {
      this.#gaps.delete(message);
      const next = this.#order.find((entry) => entry.seq > message);
      if (next !== undefined) {
        this.#gaps.set(next.seq, (this.#gaps.get(next.seq) ?? 0) + missing);
      }
    }
    this.#lastSeq = Math.max(this.#lastSeq, seq);
    this.#keepOrder();
    this.#stepsChanged();
  }

  #step(frame: StepFrame): void {
    const now = this.#now();
    const seen = this.#steps.get(frame.stepId);
    const { stepId, state, kind, label } = frame;
    this.#steps.set(stepId, {
      stepId,
      state,
      kind,
      label,
      ...(frame.site === undefined ? {} : { site: frame.site }),
      ...(frame.app === undefined ? {} : { app: frame.app }),
      ...threadOf(frame),
      startedAt: seen?.startedAt ?? now,
      ...(state === "running" ? {} : { endedAt: now }),
    });
  }

  /** The steps kept with your Sylo's message `messageId`, if any. */
  stepsFor(messageId: string): readonly StepView[] {
    return this.#stepsOf.get(messageId) ?? NO_STEPS;
  }

  /** The message's row: the one items() last built while nothing it shows has changed, so React sees the same object. */
  #row(from: MessageFrame | Acked, reaction: string | undefined, syloReaction: string | undefined): Row {
    const isOnlyAcked = "pending" in from;
    const steps = !isOnlyAcked && from.from === "sylo" ? this.stepsFor(from.messageId) : NO_STEPS;
    const carried = !isOnlyAcked && from.from === "sylo" ? from.artifacts : undefined;
    const artifacts = carried?.map((ref) => this.#documents.get(ref.id) ?? ref);
    const gone = carried?.filter((ref) => this.#gone.has(ref.id) || this.#trashed.has(ref.id)).map((ref) => ref.id);
    const receipt = isOnlyAcked || from.from === "person" ? this.#receipts.get(from.seq) : undefined;
    const was = this.#rows.get(from.seq);
    if (
      was !== undefined &&
      was.from === from &&
      was.receipt === receipt &&
      was.steps === steps &&
      was.reaction === reaction &&
      was.syloReaction === syloReaction &&
      sameRefs(was.artifacts, artifacts) &&
      sameIds(was.gone, gone)
    ) {
      return was;
    }
    return {
      from,
      steps,
      reaction,
      syloReaction,
      receipt,
      artifacts,
      gone,
      item: withIds(
        itemOf(isOnlyAcked ? ackedFrame(from) : from, isOnlyAcked, steps, reaction, syloReaction, artifacts, gone, receipt),
        isOnlyAcked ? from : undefined,
      ),
    };
  }
}

/** Keeps in `kept` the reaction your Sylo holds on message `seq`, or that it was taken back; whether that changed the one held. */
function keepReaction(kept: Map<number, string>, seq: number, emoji: string | undefined): boolean {
  if (kept.get(seq) === emoji) {
    return false;
  }
  if (emoji === undefined) {
    kept.delete(seq);
  } else {
    kept.set(seq, emoji);
  }
  return true;
}

// A message only acknowledged so far has no references yet: it shows the ids it named.
function withIds(item: ThreadItem, acked: Acked | undefined): ThreadItem {
  return acked === undefined || item.kind !== "person" ? item : { ...item, ...idsOf(acked.pending), ...replyOf(acked.pending) };
}

function ackedFrame(acked: Acked): MessageFrame {
  const { frame, text } = acked.pending;
  return {
    type: "message",
    seq: acked.seq,
    at: 0,
    from: "person",
    text,
    clientMessageId: frame.clientMessageId,
    ...(frame.type === "steer" ? { runId: frame.runId } : {}),
    ...(frame.type === "card_answer" ? { cardId: frame.cardId } : {}),
    ...threadOf(acked.pending),
  };
}

function itemOf(
  frame: MessageFrame,
  isOnlyAcked: boolean,
  steps: readonly StepView[],
  reaction: string | undefined,
  syloReaction: string | undefined,
  artifacts: readonly ArtifactRef[] | undefined,
  gone: readonly string[] | undefined,
  receipt: MessageReceipt | undefined,
): ThreadItem {
  const reacted = reaction === undefined ? {} : { reaction };
  if (frame.from === "sylo") {
    return {
      kind: "sylo",
      key: syloKey(frame.messageId),
      text: frame.text,
      isStreaming: false,
      seq: frame.seq,
      at: frame.at,
      ...threadOf(frame),
      ...whoseOf(frame),
      ...stepsOf(steps),
      ...reacted,
      ...(artifacts === undefined ? {} : { artifacts }),
      ...(gone === undefined || gone.length === 0 ? {} : { goneArtifacts: gone }),
    };
  }
  return {
    kind: "person",
    key: personKey(frame.clientMessageId),
    text: frame.text,
    status: "sent",
    seq: frame.seq,
    ...(isOnlyAcked ? {} : { at: frame.at }),
    ...(frame.runId === undefined ? {} : { runId: frame.runId }),
    ...(frame.cardId === undefined ? {} : { cardId: frame.cardId }),
    ...(frame.source === undefined ? {} : { importSource: frame.source }),
    ...(frame.replyTo === undefined ? {} : { replyToId: frame.replyTo.messageId }),
    ...(frame.attachments === undefined ? {} : { attachments: frame.attachments }),
    ...(frame.voice === undefined ? {} : { voice: frame.voice }),
    ...threadOf(frame),
    ...reacted,
    ...onlyPersons(syloReaction, receipt),
  };
}

/** What only the person's own messages carry: your Sylo's reaction to them (rule 121) and what became of them (rules 1012 and 1013). */
function onlyPersons(
  syloReaction: string | undefined,
  receipt: MessageReceipt | undefined,
): { readonly syloReaction?: string; readonly receipt?: MessageReceipt } {
  return { ...(syloReaction === undefined ? {} : { syloReaction }), ...(receipt === undefined ? {} : { receipt }) };
}

function personFields(pending: Pending): {
  readonly kind: "person";
  readonly key: string;
  readonly text: string;
  readonly runId?: string;
  readonly cardId?: string;
  readonly thread?: string;
  readonly attachmentIds?: readonly string[];
  readonly replyToId?: string;
} {
  const { frame } = pending;
  return {
    kind: "person",
    key: personKey(frame.clientMessageId),
    text: pending.text,
    ...idsOf(pending),
    ...replyOf(pending),
    ...(frame.type === "steer" ? { runId: frame.runId } : {}),
    ...(frame.type === "card_answer" ? { cardId: frame.cardId } : {}),
    ...threadOf(pending),
  };
}

/** The message a message on its way answers, by id (client protocol, rule 640). */
function replyOf(pending: Pending): { readonly replyToId?: string } {
  const { frame } = pending;
  return frame.type === "send" && frame.replyTo !== undefined ? { replyToId: frame.replyTo.messageId } : {};
}

/** The attachments a message on its way names, by id. */
function idsOf(pending: Pending): { readonly attachmentIds?: readonly string[] } {
  const { frame } = pending;
  return frame.type === "send" && frame.attachments !== undefined ? { attachmentIds: frame.attachments } : {};
}

/** Whether two lists hold the same objects in the same order. */
function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a === b || (a.length === b.length && a.every((each, at) => each === b[at]));
}

/** Whether two lists of references are the same objects in the same order: a row built from them need not be built again. */
/**
 * The message without the references whose `seq` names another message (rule 444), and those references: a message draws only the cards that name it.
 * A message whose references all name it, or name none, comes back as it is.
 */
function withoutOthers(frame: MessageFrame): { readonly frame: MessageFrame; readonly elsewhere: readonly ArtifactRef[] } {
  if (frame.from !== "sylo" || frame.artifacts === undefined) {
    return { frame, elsewhere: [] };
  }
  const elsewhere = frame.artifacts.filter((ref) => ref.seq !== undefined && ref.seq !== frame.seq);
  if (elsewhere.length === 0) {
    return { frame, elsewhere };
  }
  const here = frame.artifacts.filter((ref) => !elsewhere.includes(ref));
  const { artifacts: _carried, ...rest } = frame;
  return { frame: here.length === 0 ? rest : { ...rest, artifacts: here }, elsewhere };
}

function sameRefs(a: readonly ArtifactRef[] | undefined, b: readonly ArtifactRef[] | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.length === b.length && a.every((ref, at) => ref === b[at]));
}

function sameIds(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  return (
    a === b ||
    ((a?.length ?? 0) === 0 && (b?.length ?? 0) === 0) ||
    (a !== undefined && b !== undefined && a.length === b.length && a.every((id, at) => id === b[at]))
  );
}

function deleteWhere<K, V>(map: Map<K, V>, matches: (value: V) => boolean): void {
  for (const [key, value] of map) {
    if (matches(value)) {
      map.delete(key);
    }
  }
}

function frameThread(pending: Pending): string | undefined {
  return pending.thread;
}

function threadOf(value: { readonly thread?: string }): { readonly thread?: string } {
  return value.thread === undefined ? {} : { thread: value.thread };
}

/** The turn or the run that wrote one of your Sylo's messages, where your Sylo says (client protocol, rule 172), and the import it ends (capability `import_status`). */
function whoseOf(value: { readonly turn?: string; readonly runId?: string; readonly opener?: string; readonly source?: string }): {
  readonly turn?: string;
  readonly runId?: string;
  readonly opener?: string;
  readonly importSource?: string;
} {
  return {
    ...(value.turn === undefined ? {} : { turn: value.turn }),
    ...(value.runId === undefined ? {} : { runId: value.runId }),
    ...(value.opener === undefined ? {} : { opener: value.opener }),
    // the import a message of Sylo's ends (capability `import_status`), by its source id
    ...(value.source === undefined ? {} : { importSource: value.source }),
  };
}

function stepsOf(steps: readonly StepView[]): { readonly steps?: readonly StepView[] } {
  return steps.length === 0 ? {} : { steps };
}
