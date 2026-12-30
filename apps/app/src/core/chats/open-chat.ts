// One chat while somebody looks at it, or the app works in it (the chats spec, rules 5 to 8, 11, 12 and 21 to 23): its socket and its pass, and what this
// device lacks of it read in order: the log first, then the key sets and the secrets that open them, so that each page of messages can be read as it comes, and
// what was taken back. What it is given is taken by ./held-chat.ts, which checks it. Everything here can come late, twice or in another order: a frame that
// leaves a hole asks for what is missing, and a stop costs a read.
//
// The core opens a message and the store keeps one by promise, so every change of what is held goes as one turn, after the turns before it (`#change`): a
// frame heard while a page is being taken is taken after it, in the order it came, and the chain of running hashes is only ever walked by one.
import type { KnownLine } from "@sylo/crypto";
import { CHAT_PAGE, CHAT_PING, CHAT_PONG, type ChatListRow } from "@sylo/protocol/chat";
import { type ChatFrameRead, type ChatNowRead, type ChatStateRead, readChatFrame } from "@sylo/protocol/chat-read";
import type { AppPresence } from "../app-presence.ts";
import type { FollowAnswer, LineReach } from "../people/pin-keeper.ts";
import type { TalkNumber } from "../people/talk-keys.ts";
import { sameBytes } from "./bytes.ts";
import type { ChatAnswer, ChatCalls, ChatRefusal } from "./chat-calls.ts";
import { type ChatLines, type ChatPair, type ChatsCore, isEarlier, type LoggedCard } from "./chat-log.ts";
import { ChatsShut } from "./chat-shelf.ts";
import type { ReportedChat } from "./face.ts";
import { Gaps, Later } from "./gaps.ts";
import { BadAnswer, ChatLost, HeldChat, type Lacking } from "./held-chat.ts";
import type { KeptChats, ReadPlace } from "./kept-chats.ts";
import { KeyRing } from "./key-ring.ts";
import { type KnownLines, ownLinesIn } from "./known-lines.ts";
import { LiveSocket, type OpenSocket, type Presence, unlessQuiet } from "./live-socket.ts";
import type { Shown } from "./messages.ts";
import type { ChatPasses } from "./passes.ts";
import { reportedOf } from "./reported.ts";
import { ChatSender, type OwnCard, type TheirCard, type WaitingLine } from "./sending.ts";
import type { TalkSecrets } from "./talk-secrets.ts";

/**
 * How a chat stands for the person, the first that applies: `shut`, this phone's store of chats doesn't open now; `broken`, something in it doesn't match;
 * `update`, it holds something only a newer app reads; `gone`, the other person's account is deleted; `closed`; `link_again`, this person can only go on with
 * the other once the two link again; `read_only`, this person may only read, since the two aren't contacts now or this person blocked the other; `elsewhere`, a
 * browser's chat that no phone or computer of the person's began, so it may only read there (rule 55.4); `paused`, the
 * person's own Sylo lives on their computer; `card_needed`, the person's own new card isn't in yet; `waiting`, the other person can't get messages now;
 * `checking`, something of it is still being read or checked; `offline`, nobody answers; or `whole`.
 */
export type ChatStand =
  | "shut"
  | "broken"
  | "update"
  | "gone"
  | "closed"
  | "link_again"
  | "read_only"
  | "elsewhere"
  | "paused"
  | "card_needed"
  | "waiting"
  | "checking"
  | "offline"
  | "whole";

/** A message in its place. */
export interface ChatLine {
  readonly seq: number;
  readonly id: Uint8Array;
  readonly mine: boolean;
  /** When the chat took it, by the chat's clock. */
  readonly at: number;
  readonly shown: Shown;
}

export interface ChatView {
  readonly stand: ChatStand;
  /** The first and the last message this device has, `low` being one more than `newest` for none. */
  readonly low: number;
  readonly newest: number;
  /** There are messages before these, and they are being read. */
  readonly hasOlder: boolean;
  readonly isReadingOlder: boolean;
  /** Its messages were read, now or before: with none here there are none. */
  readonly isRead: boolean;
  /** The last ask of it got no answer, whatever else it stands at. */
  readonly isOffline: boolean;
  /** What stands in the place of the message `seq`, one of those from `low` to `newest`. */
  line(seq: number): ChatLine | undefined;
  /** The person's own messages that the chain this device checked doesn't hold yet, the oldest first (./sending.ts). */
  readonly waiting: readonly WaitingLine[];
  /** The ids of the person's own messages being taken back, base64url: they stand as taken back at once. */
  readonly removing: ReadonlySet<string>;
}

export interface OpenChatInput {
  readonly core: ChatsCore;
  readonly pair: ChatPair;
  readonly kept: Pick<KeptChats, "place" | "forget" | "waiting" | "keepWaiting" | "removing" | "keepRemoving">;
  readonly calls: ChatCalls;
  readonly passes: ChatPasses;
  readonly lines: KnownLines;
  readonly secrets: TalkSecrets;
  readonly open: OpenSocket;
  /** `keep`, where there is one, asks the device for a little time while something of the person's is on its way and the app goes to the background. */
  readonly presence: Pick<AppPresence, "isAway" | "isHidden" | "subscribe"> & Partial<Pick<AppPresence, "keep" | "recheck">>;
  /**
   * Reads with no socket until `wake`, for the desktop app's alerts (the chats spec, rule 54): its object counts it open on no device then, so the person's
   * phone still rings, and it reads by `running` in place of `presence`, which goes on while the app runs behind its window.
   */
  readonly quiet?: boolean;
  readonly running?: Presence;
  /** The account's newest talk card as its own chain bears it out, read anew with `fresh`; undefined while it can't be told. */
  readonly ownCard: (fresh?: boolean) => Promise<OwnCard | undefined>;
  /** The talk card this device holds of the other person; undefined while it can't be read. */
  readonly theirCard: () => Promise<TheirCard | undefined>;
  /** The chat's row in the person's list, as it is now. */
  readonly row: () => ChatListRow | undefined;
  readonly onRead: (place: ReadPlace) => void;
  /** This account's pin keeper found that the other person's keys aren't the ones it knew. */
  readonly isMismatched: () => boolean;
  /** Has the other person's line walked until this account's pin of them is as far as `reach`, and says what becomes of it (core/people/pin-keeper.ts). */
  readonly follow: (reach: LineReach, says: (answer: FollowAnswer) => void) => () => void;
  /** Chats are closed where this device asks (rule 4). */
  readonly onClosed: () => void;
  /** The account's newest card while every chat of the list may not have an own entry with it yet (rule 18): it goes in here by itself (./sending.ts). */
  readonly cardOwed?: () => TalkNumber | undefined;
  /**
   * False on a device that starts no chat (a browser; the chats spec, rule 55.4): it sends only in a chat whose log this device read already has an own
   * entry of the person's, which a phone or a computer of theirs put in. Until then nothing is kept to send.
   */
  readonly startsChats?: false;
}

type Want = "log" | "sets" | "secrets" | "messages" | "removals";
/** What is read first of what is lacking: a set and a removal are checked by the log's cards, and a message needs its set. */
const ORDER: readonly Want[] = ["log", "sets", "secrets", "messages", "removals"];
/** The refusals that asking again may mend. */
const MENDS: readonly string[] = ["network", "no_device", "no_pass", "unauthenticated", "unavailable", "slow_down", "rate_limited"];
/** The gaps between two looks at the two people's records, while something in the log waits for them. */
const RECORD_GAPS_MS: readonly number[] = [10_000, 30_000, 60_000, 120_000, 300_000, 600_000];

/** What the pin keeper says of a contact that only a new link mends, and of one whose pin it doesn't keep up. */
const ENDED: readonly FollowAnswer[] = ["mismatch", "no_start"];
const NOT_KEPT_UP: readonly FollowAnswer[] = ["unpinned", "blocked"];

const DONE: ChatAnswer<undefined> = { ok: true, value: undefined };
const NOTHING_CAME: ChatRefusal = { ok: false, code: "network" };

export class OpenChat {
  readonly pair: ChatPair;
  readonly #input: OpenChatInput;
  readonly #ring: KeyRing;
  readonly #live: LiveSocket<ChatFrameRead>;
  /** The pass the last socket was opened with. */
  #livePass = "";
  readonly #listeners = new Set<() => void>();
  #held: HeldChat | undefined;
  #view: ChatView | undefined;
  /** What is to be read. A page of messages says how the chat stands too, and so what else there is to read. */
  readonly #wants = new Set<Want>(["messages"]);
  /** The newest set is to be read though this device has it: only the chat knows whether it was said not to open. */
  #isSetDue: boolean = true;
  /** The newest message the chat spoke of. A page that has it leaves nothing to ask for, though it was asked for before that was heard. */
  #toldSeq = 0;
  /** Something given or kept couldn't be used, since the last thing that was read. */
  #isUnread: boolean = false;
  /** A page of its messages came since this began. */
  #isRead: boolean = false;

  #state: ChatStateRead = null;
  /** How many times the socket said a state: a page that was asked for before is older. */
  #statesHeard = 0;
  #isClosed: boolean = false;
  #isShut: boolean = false;
  /** The other person's record begins another line than the one this account pins them on. */
  #isElse: boolean = false;
  /** Why the last round didn't get through. */
  #trouble: string | undefined;

  #isRunning: boolean = false;
  #isAgain: boolean = false;
  #isStarted: boolean = false;
  /** The changes of what is held, one after another; it never fails. */
  #changes: Promise<unknown> = Promise.resolve();
  /** How many changes are on their way: what is sent waits for them, as it waits for what is being read. */
  #changing = 0;
  readonly #gaps = new Gaps();
  readonly #next = new Later();
  readonly #renewal = new Later();
  readonly #recordGaps = new Gaps(RECORD_GAPS_MS);
  readonly #recordNext = new Later();
  #isRecordDue: boolean = true;
  #unfollow: (() => void) | undefined;
  /** What the pin keeper said last of the pin asked for. */
  #pinIs: FollowAnswer = "waiting";
  #isOlder: boolean = false;
  #unsubscribe: (() => void) | undefined;
  readonly #sender: ChatSender;
  /** No socket is opened, and reading goes by `running`, until a screen wakes it. */
  #quiet: boolean;
  /** What reading goes by. */
  readonly #reads: Presence;

  constructor(input: OpenChatInput) {
    this.#input = input;
    this.pair = input.pair;
    this.#quiet = input.quiet === true;
    const running = input.running ?? input.presence;
    this.#reads = {
      isAway: () => (this.#quiet ? running : input.presence).isAway(),
      isHidden: () => (this.#quiet ? running : input.presence).isHidden(),
      subscribe: (listener) => input.presence.subscribe(listener),
    };
    this.#ring = new KeyRing(input.core, input.pair);
    this.#sender = new ChatSender({
      ...{ core: input.core, pair: input.pair, kept: input.kept, calls: input.calls, ring: this.#ring, secrets: input.secrets, lines: input.lines },
      ask: (run) => this.#ask(run),
      ownCard: input.ownCard,
      theirCard: input.theirCard,
      now: () => ({
        held: this.#held,
        stand: this.#standNow(),
        isSettled: this.#isRead && this.#wants.size === 0 && !this.#isRunning && this.#changing === 0,
      }),
      want: (what) => this.#want(what),
      presence: input.presence,
      onChange: () => this.#told(),
      ...(input.cardOwed === undefined ? {} : { cardOwed: input.cardOwed }),
    });
    this.#live = new LiveSocket({
      ask: async () => {
        const held = await input.passes.get();
        if (!held.ok) {
          return held;
        }
        this.#livePass = held.value.pass;
        return { ok: true, value: input.calls.live(held.value.pass) };
      },
      open: input.open,
      presence: unlessQuiet(input.presence, () => this.#quiet),
      ping: CHAT_PING,
      pong: CHAT_PONG,
      read: readChatFrame,
      onOpen: () => this.#renewLater(),
      onFrame: (frame) => this.#hear(frame),
      onDown: (why, code) => this.#downed(why, code),
    });
  }

  get view(): ChatView {
    this.#view ??= this.#look();
    return this.#view;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  start(): void {
    this.#isStarted = true;
    this.#unsubscribe = this.#input.presence.subscribe(() => {
      this.#poke();
      this.#sender.poke();
    });
    this.#live.start();
    this.#poke();
    this.#sender.start();
  }

  /** A screen shows it now: its socket opens, and it reads while the app is in front, as any chat on the screen does. */
  wake(): void {
    if (!this.#quiet) {
      return;
    }
    this.#quiet = false;
    this.#live.renew();
    this.#poke();
  }

  stop(): void {
    this.#isStarted = false;
    this.#sender.stop();
    this.#unsubscribe?.();
    this.#unfollowPin();
    this.#live.stop();
    for (const each of [this.#next, this.#renewal, this.#recordNext]) {
      each.cancel();
    }
    this.#listeners.clear();
  }

  /** The chat's row in the list changed, or what is known of the other person's keys. */
  look(): void {
    this.#tell();
  }

  /** Reads the messages before the first one held. */
  async older(): Promise<void> {
    const low = this.#held?.low ?? 1;
    if (this.#isOlder || low === 1 || !this.#isStarted) {
      return;
    }
    this.#isOlder = true;
    this.#tell();
    const page = await this.#ask((pass) => this.#input.calls.messages(pass, { before: low }));
    const isTaking = this.#isStarted && page.ok;
    if (isTaking) {
      const { messages, now } = page.value;
      // still reading older ones until the page is taken: another read of the same page meanwhile would ask before the same first message
      await this.#change(async (held) => {
        await held.takeOlder(messages, this.#ring);
        await this.#lacks(held, now);
      });
    }
    this.#isOlder = false;
    if (isTaking) {
      this.#poke();
    }
    this.#tell();
  }

  /** The person saw the messages up to `seq`: said with the count of the other person's newest one there (rule 30). */
  read(seq: number): void {
    const count = this.#use((held) => {
      for (let at = Math.min(seq, held.newest.seq); at >= held.low; at -= 1) {
        const message = held.at(at);
        if (!message.mine) {
          return message.count;
        }
      }
      return held.low === 1 ? 0 : undefined;
    });
    if (count !== undefined && seq > 0) {
      this.#input.onRead({ seq: Math.min(seq, this.#held?.newest.seq ?? 0), count });
    }
  }

  /** What a report of the other person's message at `seq`, or of the person, may carry (./reported.ts); undefined while nothing is held, or it doesn't read. */
  reported(seq?: number): ReportedChat | undefined {
    return this.#use((held) => reportedOf(held, this.#input.row()?.spans ?? [], seq));
  }

  /** What this device holds, for what is sealed here next. */
  get held(): HeldChat | undefined {
    return this.#held;
  }

  /** Keeps the person's words to send, in answer to the message `reply` where one is given (./sending.ts); false where nothing was kept. */
  send(words: string, reply?: Uint8Array, onLost?: () => void): boolean {
    if (!this.#beganHere()) {
      // the chat would begin with this message, and a browser makes no chat's first entries: it is started on the person's phone or computer
      return false;
    }
    return this.#sender.send(words, reply, onLost);
  }

  /** Whether this device may write in the chat as its log stands: anywhere but in a browser, and there once the log holds an own entry of the person's. */
  #beganHere(): boolean {
    return this.#input.startsChats !== false || this.#held?.entries.some(({ mine, step }) => mine && step === "own") === true;
  }

  /** Sends one of the person's own that failed or waits, again now. */
  retry(id: Uint8Array): void {
    this.#sender.retry(id);
  }

  /** Takes back a message of the person's own: one this device still holds to send, or one of theirs that the chain holds. */
  remove(id: Uint8Array): void {
    const held = this.#held;
    let isMine = false;
    try {
      for (let seq = held?.newest.seq ?? 0; held !== undefined && seq >= held.low && seq > 0 && !isMine; seq -= 1) {
        const message = held.at(seq);
        isMine = message.mine && sameBytes(message.id, id) && message.body.kind !== "removed";
      }
    } catch {
      // the store went from under it: a message it holds to send can still be let go of
    }
    this.#sender.remove(id, isMine);
  }

  /** Whether something of the person's is still to go by itself. */
  get owes(): boolean {
    return this.#sender.owes;
  }

  /** Whether the log this device checked holds the person's own entry with the card `number`, or a newer one (rule 18). */
  isCardIn(number: TalkNumber): boolean {
    return this.#sender.isCardIn(number);
  }

  /** The account's newest card may be owed here now: what is held is looked at again for it. */
  lookForCard(): void {
    this.#sender.poke();
  }

  #look(): ChatView {
    const held = this.#held;
    const spans = this.#input.row()?.spans ?? [];
    const [low, newest] = held === undefined ? [1, 0] : [held.low, held.newest.seq];
    const line = (seq: number): ChatLine | undefined => {
      try {
        const message = held?.at(seq);
        return message === undefined || held === undefined
          ? undefined
          : { seq, id: message.id, mine: message.mine, at: message.at, shown: held.shown(seq, spans) };
      } catch {
        // the store went from under it: whoever reads next finds that out, and the chat is loaded again
        this.#poke();
        return;
      }
    };
    const isOffline = !this.#isShut && this.#trouble !== undefined && MENDS.includes(this.#trouble);
    const { waiting, removing } = this.#sender;
    return {
      ...{ stand: this.#standNow(), low, newest, hasOlder: low > 1, isReadingOlder: this.#isOlder, isRead: this.#isRead || newest > 0, isOffline, line },
      ...{ waiting, removing },
    };
  }

  #standNow(): ChatStand {
    const held = this.#held;
    if (this.#isShut) {
      return "shut";
    }
    if (held?.stand === "broken") {
      return "broken";
    }
    if (held?.stand === "update" || this.#state === "unknown") {
      return "update";
    }
    if (held?.gone === true || this.#input.row()?.gone === true) {
      return "gone";
    }
    return this.#mayGoOn(held);
  }

  #mayGoOn(held: HeldChat | undefined): ChatStand {
    if (this.#isClosed) {
      return "closed";
    }
    if (this.#isElse || this.#input.isMismatched() || ENDED.includes(this.#pinIs)) {
      return "link_again";
    }
    // while their Sylo lives on their computer a person gets no other pass, whomever the chat is with (home rule 79)
    const isReadOnly = this.#input.passes.can === "read" && this.#state !== "paused";
    if (isReadOnly || this.#trouble === "no_contact" || NOT_KEPT_UP.includes(this.#pinIs)) {
      return "read_only";
    }
    if (this.#isRead && !this.#beganHere()) {
      // a browser's chat that its log shows no phone or computer of the person's began: it is begun there (the chats spec, rule 55.4)
      return "elsewhere";
    }
    if (this.#state !== null && this.#state !== "unknown") {
      return this.#state;
    }
    if (held?.stand === "waits") {
      return "waiting";
    }
    if (this.#trouble !== undefined) {
      return "offline";
    }
    const isChecking = held === undefined || held.stand === "stale" || this.#wants.size > 0;
    return isChecking ? "checking" : "whole";
  }

  #tell(): void {
    this.#told();
    this.#sender.poke();
  }

  /** What is shown changed. */
  #told(): void {
    this.#view = undefined;
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }

  /** Something of the chat is to be read, for what is sent next. */
  #want(what: "log" | "messages" | "sets" | "removals"): void {
    this.#wants.add(what);
    this.#isSetDue ||= what === "sets";
    this.#poke();
  }

  /** Reads the chat as held. One whose store lost a part is read again from its object; one whose store is shut is loaded again when it opens. */
  #use<T>(run: (held: HeldChat) => T): T | undefined {
    if (this.#held === undefined) {
      return;
    }
    try {
      return run(this.#held);
    } catch (error) {
      this.#failed(error);
      return;
    }
  }

  /**
   * Changes the chat as held, once every change before it ended: what is opened and kept on the way answers by promise, and no two changes ever go over each
   * other. A change that throws does as `#use` does with the chat it ran on, unless another took its place meanwhile.
   */
  #change(run: (held: HeldChat) => Promise<void>): Promise<void> {
    this.#changing += 1;
    const next = this.#changes.then(async () => {
      const held = this.#held;
      if (held === undefined) {
        return;
      }
      try {
        await run(held);
      } catch (error) {
        if (this.#held === held) {
          this.#failed(error);
        }
      }
    });
    const ended = next.finally(() => {
      this.#changing -= 1;
    });
    this.#changes = ended.catch(() => undefined);
    return ended;
  }

  #failed(error: unknown): void {
    if (error instanceof ChatLost) {
      void this.#input.kept.forget(this.pair.chat);
      this.#held = undefined;
    } else if (error instanceof ChatsShut) {
      this.#held = undefined;
      this.#isShut = true;
    } else if (!(error instanceof BadAnswer)) {
      throw error;
    }
    this.#isUnread = true;
    this.#wants.add("messages");
    this.#trouble = "network";
    this.#later();
  }

  // The socket.

  #downed(why: "refused" | "ended" | "closed", code: string | undefined): void {
    if (why === "ended") {
      this.#input.passes.drop(this.#livePass);
    }
    if (code === "not_available") {
      this.#input.onClosed();
    }
    if (why === "refused") {
      // a phone's socket doesn't say why it didn't open: a request with the same pass does
      this.#trouble = code ?? this.#trouble;
      this.#wants.add("messages");
      this.#poke();
    }
    this.#tell();
  }

  /** A new pass, and a socket opened with it, before the pass this one was opened with ends. */
  #renewLater(): void {
    this.#renewal.in(this.#input.passes.freshMs, () => this.#live.renew());
  }

  #hear(frame: ChatFrameRead): void {
    const taken = this.#take(frame);
    const after = (): void => {
      if (this.#wants.size > 0 || this.#isRecordDue) {
        this.#poke();
      }
      this.#tell();
    };
    if (taken === undefined) {
      after();
    } else {
      void taken.then(after);
    }
  }

  /** Takes a frame: what it says of the chat at once, and what it changes of what is held after the changes before it. */
  #take(frame: ChatFrameRead): Promise<void> | undefined {
    switch (frame.type) {
      case "now":
        this.#statesHeard += 1;
        this.#state = frame.state;
        this.#isClosed = frame.closed;
        this.#isSetDue = true;
        this.#toldSeq = frame.newest.seq;
        this.#wantIf("messages", this.#held === undefined);
        return this.#change((held) => this.#lacks(held, frame));
      case "state":
        this.#statesHeard += 1;
        this.#state = frame.state;
        return;
      case "closed":
        this.#isClosed = true;
        return;
      case "gone":
        return this.#change((held) => held.takeGone());
      case "unopened":
        this.#ring.said(frame.epoch);
        return;
      case "set":
        this.#ring.take([frame]);
        return this.#change(async (held) => {
          await this.#settle(held);
          this.#wantSecrets();
        });
      default:
        return this.#takeStored(frame);
    }
  }

  #takeStored(frame: Extract<ChatFrameRead, { type: "message" | "entries" | "removal" }>): Promise<void> | undefined {
    if (this.#held === undefined) {
      this.#wants.add("messages");
      return;
    }
    return this.#change(async (held) => {
      if (frame.type === "entries") {
        const isNext = frame.n <= held.raw.length + 1;
        await held.takeEntries(frame.n, frame.entries, this.#ring);
        this.#isRecordDue = true;
        this.#wantIf("log", !isNext || held.stand !== "whole");
        await this.#settle(held);
        this.#wantSecrets();
      } else if (frame.type === "removal") {
        this.#wantIf("removals", (await held.takeRemovals([frame])) === "hole");
      } else {
        // the first messages this device gets of a chat are a page, which says where its removals stood
        const isHole = held.newest.seq === 0 && frame.seq > 1 ? true : (await held.takeNewer([frame], this.#ring)) === "hole";
        this.#toldSeq = Math.max(this.#toldSeq, frame.seq);
        this.#wantIf("messages", isHole);
        this.#wantIf("sets", this.#lackingSets(held).length > 0);
      }
    });
  }

  #wantIf(want: Want, isWanted: boolean): void {
    if (isWanted) {
      this.#wants.add(want);
    }
  }

  /** The epochs of messages here whose set isn't. */
  #lackingSets(held: HeldChat): readonly number[] {
    return held.waitingEpochs.filter((epoch) => !this.#ring.has(epoch));
  }

  /** The account's secrets are read for a set that waits for them, and the chat is told of one that they don't open. */
  #wantSecrets(): void {
    this.#wantIf("secrets", this.#ring.isWaiting || this.#ring.unopened !== undefined);
  }

  /** Takes where the chat stands, and wants what this device lacks by that. */
  async #lacks(held: HeldChat, now: ChatNowRead): Promise<void> {
    const lacking = await held.takeNow(now);
    if (lacking === "broken") {
      return;
    }
    for (const want of ["log", "messages", "removals"] as const satisfies readonly (keyof Lacking)[]) {
      this.#wantIf(want, lacking[want]);
    }
    this.#wantIf("sets", (this.#isSetDue && now.epoch > 0) || now.epoch > this.#ring.newest || this.#lackingSets(held).length > 0);
  }

  // Reading what is lacking, one round at a time.

  #isAway(): boolean {
    return this.#reads.isAway() || this.#reads.isHidden();
  }

  #poke(): void {
    if (!this.#isStarted || this.#isAway()) {
      this.#next.cancel();
      return;
    }
    if (this.#isRunning) {
      this.#isAgain = true;
      return;
    }
    this.#isRunning = true;
    this.#next.cancel();
    void this.#rounds();
  }

  async #rounds(): Promise<void> {
    let answer: ChatAnswer<undefined>;
    do {
      this.#isAgain = false;
      answer = await this.#round();
    } while (this.#isAgain && answer.ok && this.#isStarted);
    this.#isRunning = false;
    if (!this.#isStarted) {
      return;
    }
    this.#trouble = answer.ok ? undefined : answer.code;
    if (answer.ok) {
      this.#gaps.reset();
    } else {
      if (answer.code === "not_available") {
        this.#input.onClosed();
      }
      this.#later(answer.waitMs);
    }
    this.#tell();
  }

  #later(waitMs?: number): void {
    if (this.#isStarted && !this.#isAway() && !this.#next.isSet) {
      this.#next.in(this.#gaps.next(waitMs), () => this.#poke());
    }
  }

  async #round(): Promise<ChatAnswer<undefined>> {
    const loaded = await this.#load();
    if (!loaded.ok) {
      return loaded;
    }
    let idle = 0;
    for (;;) {
      const want = ORDER.find((each) => this.#wants.has(each));
      if (want === undefined || this.#held?.stand === "broken" || !this.#isStarted) {
        break;
      }
      const before = this.#reach();
      // what is heard while it is on its way asks for it once more
      this.#wants.delete(want);
      const answer = await this.#pull(want);
      if (!answer.ok) {
        this.#wants.add(want);
        return answer;
      }
      if (this.#isUnread) {
        this.#isUnread = false;
        return NOTHING_CAME;
      }
      this.#tell();
      idle = this.#reach() === before ? idle + 1 : 0;
      if (idle > ORDER.length) {
        // it says that there is more and gives none
        return NOTHING_CAME;
      }
    }
    return this.#held === undefined ? NOTHING_CAME : await this.#bearOut();
  }

  /** How far this device has got in the chat. */
  #reach(): string {
    const held = this.#held;
    return held === undefined ? "" : [held.raw.length, held.low, held.newest.seq, held.removals, this.#ring.size].join(".");
  }

  /** The chat as the store has it, shown before anybody is asked. What opened neither then nor at an earlier start is tried again once (rule 23). */
  async #load(): Promise<ChatAnswer<undefined>> {
    if (this.#held !== undefined) {
      return DONE;
    }
    const { core, kept, lines } = this.#input;
    try {
      const place = kept.place(this.pair.chat);
      const known = await lines.of(this.pair, ownLinesIn(core, this.pair, place.entries()));
      if (known === undefined) {
        return NOTHING_CAME;
      }
      this.#held = await HeldChat.open(core, this.pair, place, known);
      this.#isShut = false;
    } catch (error) {
      this.#failed(error);
      return NOTHING_CAME;
    }
    this.#tell();
    await this.#change(async (held) => {
      await held.openAgain(this.#ring);
      this.#wantIf("sets", this.#lackingSets(held).length > 0);
    });
    return DONE;
  }

  async #ask<T>(run: (pass: string) => Promise<ChatAnswer<T>>): Promise<ChatAnswer<T>> {
    const { passes } = this.#input;
    for (let tries = 1; ; tries += 1) {
      const held = await passes.get();
      if (!held.ok) {
        return held;
      }
      const answer = await run(held.value.pass);
      if (answer.ok || answer.code !== "no_pass") {
        return answer;
      }
      passes.drop(held.value.pass);
      if (tries > 1) {
        return answer;
      }
    }
  }

  #pull(want: Want): Promise<ChatAnswer<undefined>> {
    const pulls: Readonly<Record<Want, () => Promise<ChatAnswer<undefined>>>> = {
      log: () => this.#pullLog(),
      sets: () => this.#pullSets(),
      secrets: () => this.#pullSecrets(),
      messages: () => this.#pullMessages(),
      removals: () => this.#pullRemovals(),
    };
    return pulls[want]();
  }

  async #pullLog(): Promise<ChatAnswer<undefined>> {
    const from = this.#held?.raw.length ?? 0;
    const page = await this.#ask((pass) => this.#input.calls.log(pass, from));
    if (!page.ok) {
      return page;
    }
    const { entries, newest } = page.value;
    await this.#change(async (held) => {
      await held.takeEntries(from + 1, entries, this.#ring);
      this.#isRecordDue ||= held.stand !== "whole";
      // one that wasn't taken is asked for again once the lines known moved
      this.#wantIf("log", held.raw.length > from && held.raw.length < newest.n);
      await this.#settle(held);
      this.#wantIf("sets", this.#lackingSets(held).length > 0);
    });
    this.#wantSecrets();
    return DONE;
  }

  async #pullMessages(): Promise<ChatAnswer<undefined>> {
    const from = this.#held?.newest.seq ?? 0;
    const heard = this.#statesHeard;
    const page = await this.#ask((pass) => this.#input.calls.messages(pass, from === 0 ? {} : { after: from }));
    if (!page.ok) {
      return page;
    }
    const { messages, now } = page.value;
    this.#isRead = true;
    if (this.#statesHeard === heard) {
      this.#state = now.state;
      this.#isClosed = now.closed;
    }
    await this.#change(async (held) => {
      await held.takeNewer(messages, this.#ring, now.removals);
      await this.#lacks(held, now);
      if (held.newest.seq >= Math.max(this.#toldSeq, now.newest.seq)) {
        this.#wants.delete("messages");
      }
    });
    return DONE;
  }

  async #pullRemovals(): Promise<ChatAnswer<undefined>> {
    const asked = this.#held?.asksRemovals ?? { after: 0 };
    const page = await this.#ask((pass) => this.#input.calls.removals(pass, asked.after));
    if (!page.ok) {
      return page;
    }
    const { removals } = page.value;
    await this.#change(async (held) => {
      this.#wantIf("removals", (await held.takeRemovals(removals, asked)) === "hole" || removals.length >= CHAT_PAGE);
    });
    return DONE;
  }

  async #pullSets(): Promise<ChatAnswer<undefined>> {
    const lacking = this.#held === undefined ? [] : this.#lackingSets(this.#held);
    const isNewest = this.#isSetDue || lacking.length === 0;
    const sets = await this.#ask((pass) => this.#input.calls.keys(pass, isNewest ? { limit: 1 } : { after: Math.min(...lacking) - 1 }));
    if (!sets.ok) {
      return sets;
    }
    this.#isSetDue &&= !isNewest;
    const had = this.#ring.size;
    this.#ring.take(sets.value.sets);
    await this.#change((held) => this.#settle(held));
    // an epoch that has no set in the answer has none at all, and is asked for again with the next word of the chat's
    this.#wantIf("sets", (isNewest || this.#ring.size > had) && this.#held !== undefined && this.#lackingSets(this.#held).length > 0);
    this.#wantSecrets();
    return DONE;
  }

  async #pullSecrets(): Promise<ChatAnswer<undefined>> {
    if (this.#ring.isWaiting && !(await this.#input.secrets.read())) {
      return NOTHING_CAME;
    }
    await this.#change((held) => this.#settle(held));
    return await this.#sayUnopened();
  }

  /** Opens the sets that can be opened by now, and what waited for them. */
  async #settle(held: HeldChat): Promise<void> {
    await held.takeEpoch(await this.#ring.settle(held.cards, this.#input.secrets.open));
    if (held.waitingEpochs.length > 0) {
      await held.openAgain(this.#ring);
    }
  }

  /** Tells the chat that its newest set, the other person's, didn't open here, so that the next message brings another (rule 11). */
  async #sayUnopened(): Promise<ChatAnswer<undefined>> {
    const epoch = this.#ring.unopened;
    if (epoch === undefined) {
      return DONE;
    }
    const answer = await this.#ask((pass) => this.#input.calls.unopened(pass, epoch));
    if (!answer.ok && MENDS.includes(answer.code)) {
      return answer;
    }
    // any other refusal is for good: a newer set came, or it was said already
    this.#ring.said(epoch);
    return DONE;
  }

  // What this device can bear out of the two people's lines.

  /** Holds the log against the lines known now, and has them read where the log goes past them (rules 21 and 23). */
  async #bearOut(): Promise<ChatAnswer<undefined>> {
    // a chat closed while lines were read asks nothing more of anybody: a pin it asked to follow then would be followed for the rest of the run
    await this.#refreshLines();
    const held = this.#held;
    if (!this.#isStarted || held === undefined || held.stand === "broken" || held.stand === "update") {
      return DONE;
    }
    this.#followPin(held);
    if ((this.#isRecordDue || !this.#input.lines.isOwnRead) && !(await this.#readRecords(held))) {
      return DONE;
    }
    if (this.#held !== undefined && this.#lacksLine(this.#held)) {
      this.#recordNext.in(this.#recordGaps.next(), () => {
        this.#isRecordDue = true;
        this.#poke();
      });
    } else {
      this.#recordNext.cancel();
      this.#recordGaps.reset();
      this.#isElse = false;
    }
    return DONE;
  }

  /** Reads the two people's records where the log waits for their lines, and the lines anew after. False when the chat was closed meanwhile. */
  async #readRecords(held: HeldChat): Promise<boolean> {
    this.#isRecordDue = false;
    if (this.#lacksLine(held) || !this.#input.lines.isOwnRead) {
      await this.#input.lines.readOwn();
    }
    if (this.#isStarted && this.#lacksLine(held)) {
      const says = await this.#input.lines.readOther(this.pair);
      this.#isElse = says === undefined ? this.#isElse : says === "another";
    }
    if (!this.#isStarted) {
      return false;
    }
    await this.#refreshLines();
    return this.#isStarted;
  }

  /** Whether the log waits for a line this device doesn't know, or for the statements that lead to one it does. */
  #lacksLine(held: HeldChat): boolean {
    return held.stand === "stale" || held.stand === "waits" || isPast(newestOn(held.cards, true));
  }

  async #refreshLines(): Promise<void> {
    const { core, lines } = this.#input;
    const known = this.#held === undefined ? undefined : await lines.of(this.pair, ownLinesIn(core, this.pair, this.#held.raw));
    if (known === undefined) {
      return;
    }
    await this.#change(async (held) => {
      if (!isSameLines(held.lines, known)) {
        this.#isElse &&= known.pins.length === held.lines.pins.length;
        await held.takeLines(known);
        // what the log had to leave out is given again
        this.#wants.add("log");
        this.#isAgain = true;
      }
    });
  }

  /**
   * The other person's newest card in the log stands past this account's pin of them, or this device has met no pin of theirs yet: the pin is what vouches for
   * the card, so it is asked to follow.
   */
  #followPin(held: HeldChat): void {
    const card = newestOn(held.cards, false);
    const isUnmet = held.lines.pins.length === 0 && held.cards.some((each) => !each.mine && each.held === null);
    if (isUnmet || isPast(card)) {
      const reach = isUnmet || card === undefined ? { rotations: 0, n: 0 } : { rotations: card.rotations, n: card.statement.n };
      this.#unfollow ??= this.#input.follow(reach, (answer) => this.#pinned(answer));
    } else {
      this.#unfollowPin();
    }
  }

  #pinned(answer: FollowAnswer): void {
    this.#pinIs = answer;
    if (answer === "kept") {
      this.#unfollow = undefined;
      this.#poke();
    }
    this.#tell();
  }

  #unfollowPin(): void {
    this.#unfollow?.();
    this.#unfollow = undefined;
    this.#pinIs = "waiting";
  }
}

/** The newest card of one of the two on a line this device knows. */
function newestOn(cards: readonly LoggedCard[], mine: boolean): LoggedCard | undefined {
  return cards
    .filter((card) => card.mine === mine && card.held !== null)
    .reduce<LoggedCard | undefined>((newest, card) => (newest === undefined || isEarlier(newest, card) ? card : newest), undefined);
}

/** Whether a card stands further along its line than this device bears that line out. */
const isPast = (card: LoggedCard | undefined): card is LoggedCard => card !== undefined && card.held !== null && card.statement.n > card.held;

/** Whether two looks at the lines know the same: each line by its first id, how far it is known, and how many of its statements are here. */
function isSameLines(one: ChatLines, two: ChatLines): boolean {
  const isSame = (lines: readonly KnownLine[], others: readonly KnownLine[]): boolean =>
    lines.length === others.length &&
    lines.every(({ id, statement, line }, at) => {
      const other = others[at];
      return other !== undefined && sameBytes(id, other.id) && statement?.n === other.statement?.n && line?.length === other.line?.length;
    });
  return one.rotations === two.rotations && isSame(one.own, two.own) && isSame(one.pins, two.pins);
}
