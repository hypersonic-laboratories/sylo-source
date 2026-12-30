// What this device sends in one chat (the chats spec, rules 9 to 11, 13, 14, 18, 19, 24 and 26): the person's messages, each kept sealed on this phone before
// it goes and sent as it was sealed until the chat answers; the card entries and the key set that have to be in first; the person's removals; and, while the
// account's newest card is owed to every chat of the list (rule 18), the person's own entry with it, whether or not anything is sent.
//
// Nothing is shown as sent on the chat's word. A message counts as sent once the chain of running hashes this device checked itself holds it, opened and
// signed by the person's own card (./held-chat.ts), and only then does it leave what waits here. An answer that names a place, true or not, only has the chain
// read. The words go nowhere but into the core, which seals them to the chat: they are never logged, and leave the phone only sealed.
//
// The core signs and seals by promise, and the store keeps by promise. What the person does here is taken at once, as the store reads back a write at once;
// whatever the run worked out before a seal is looked at again after it, as the person may have taken the message back meanwhile.
import type { ChatLogPlace, ChatRunPlace } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { AppPresence } from "../app-presence.ts";
import { isNewer, type TalkNumber, type TalkPublic } from "../people/talk-keys.ts";
import { randomBytes } from "../platform/random.ts";
import { nothing, sameBytes } from "./bytes.ts";
import type { ChatAnswer, ChatCalls, ChatSendBody } from "./chat-calls.ts";
import { type ChatPair, type ChatsCore, cardNumber, type LoggedCard, sameNumber } from "./chat-log.ts";
import { cutFor } from "./cut-for.ts";
import { MOST_WORDS, type OwnState } from "./face.ts";
import { Gaps, Later } from "./gaps.ts";
import type { HeldChat } from "./held-chat.ts";
import type { KeptChats, SealedMessage, WaitingMessage, WaitingRemoval } from "./kept-chats.ts";
import { type KeyRing, type OpenTalk, sameKeys } from "./key-ring.ts";
import type { KnownLines } from "./known-lines.ts";
import { maySeal } from "./may-seal.ts";
import type { ChatStand } from "./open-chat.ts";
import type { TalkSecrets } from "./talk-secrets.ts";

/** The account's newest talk card, as this device's own chain bears it out. */
export interface OwnCard {
  readonly card: Uint8Array;
  readonly keys: TalkPublic;
}

/** The talk card this device holds of the other person, which passed its check against the pin; `conflict`: two came under one number, and nothing is sealed to them. */
export interface TheirCard {
  readonly card?: Uint8Array;
  readonly conflict: boolean;
}

/** A message of the person's own that the chain doesn't hold yet, as it stands on the screen. */
export interface WaitingLine {
  readonly id: Uint8Array;
  readonly words: string;
  readonly reply?: Uint8Array;
  readonly at: number;
  readonly state: Exclude<OwnState, "sent">;
}

/** How the chat stands for this device now. */
export interface ChatNowSeen {
  readonly held: HeldChat | undefined;
  readonly stand: ChatStand;
  /** Its messages were read since it began, and nothing it lacks is being read. */
  readonly isSettled: boolean;
}

export interface SenderInput {
  readonly core: ChatsCore;
  readonly pair: ChatPair;
  readonly kept: Pick<KeptChats, "waiting" | "keepWaiting" | "removing" | "keepRemoving">;
  readonly calls: Pick<ChatCalls, "send" | "enter" | "remove">;
  /** Asks the chat with a pass, and a new one once where it was refused. */
  readonly ask: <T>(run: (pass: string) => Promise<ChatAnswer<T>>) => Promise<ChatAnswer<T>>;
  readonly ring: KeyRing;
  readonly secrets: TalkSecrets;
  readonly lines: KnownLines;
  /** The account's newest talk card, read anew with `fresh`; undefined while it can't be told. */
  readonly ownCard: (fresh?: boolean) => Promise<OwnCard | undefined>;
  readonly theirCard: () => Promise<TheirCard | undefined>;
  readonly now: () => ChatNowSeen;
  /** Has the chat read what it lacks of something: what this sends next is worked out from it. */
  readonly want: (what: "log" | "messages" | "sets" | "removals") => void;
  readonly presence: Pick<AppPresence, "isAway"> & Partial<Pick<AppPresence, "keep" | "recheck">>;
  readonly onChange: () => void;
  /**
   * The account's newest card as this device noted it, while every chat of the list may not have an own entry with it yet (rule 18): it then goes in here
   * by itself, with nothing to send. Undefined, or left out, when nothing is owed.
   */
  readonly cardOwed?: () => TalkNumber | undefined;
}

/** What one turn came to: nothing left, nothing to do until the chat changes, another turn now, or one later. */
type Step = "done" | "wait" | "again" | { readonly later: number | undefined };

/** What the chat says when it stored nothing, and the same words are signed again under the same id once what it lacks is read (rule 9). */
const SIGN_AGAIN: readonly string[] = ["out_of_step", "old_card", "old_set", "not_due", "log_moved", "behind"];
/** What is read before the words are signed again, by what the chat said: anything else, the messages. */
const READ_AFTER: Readonly<Record<string, "log" | "sets">> = { old_set: "sets", not_due: "sets", log_moved: "log", old_card: "log" };
/** What the chat answers a message with for good: it doesn't go by itself after it (rules 6, 7, 9, 26, 27 and 33). */
const FOR_GOOD: readonly string[] = [
  "gone",
  "closed",
  "read_only",
  "no_contact",
  "invalid_request",
  "too_large",
  "bad_set",
  "day_full",
  "chat_full",
  "not_found",
  "full_device_required",
];
/** What a removal is answered with when there is nothing to take back: no message here has its id, or it is the other person's (rule 24). */
const NOTHING_TO_REMOVE: readonly string[] = ["unknown_message", "wrong_account"];
/** Where nothing of the person's goes any more, and what waited is marked so (rules 23, 26 and 27). */
const ENDED: readonly ChatStand[] = ["gone", "closed", "broken"];
/** Where a message may be asked for: the chat says the rest itself (`read_only` among them). */
const SENDS: readonly ChatStand[] = ["whole", "offline", "read_only"];
/** Where what the person writes waits, and says so: it goes by itself once the chat stands otherwise. */
const HOLDS: readonly ChatStand[] = ["paused", "waiting", "card_needed", "link_again", "update", "shut", "offline"];
/** Where a request already sealed goes again as it is, while what the chat lacks is still read. */
const RESENDS: readonly ChatStand[] = [...SENDS, "checking"];
/** Where the chat takes no message until a newer card of one of the two is in (rule 16). */
const WAITS_FOR_CARD: readonly ChatStand[] = ["waiting", "card_needed"];
/** Where the card entries may go: never for a wait or a pause (rule 13). */
const ENTERS: readonly ChatStand[] = [...SENDS, "waiting", "paused", "card_needed", "checking"];
/** How many times in a row the same words are signed again before the next try waits. */
const MOST_SIGNED = 3;
/** The wait before an entry goes again after `wrong_line` or `unavailable` (rule 13). */
const ENTRY_AGAIN_MS = 10_000;
/** How many own entries with the card owed go in a row that the log then doesn't show, before each next one waits a growing gap. */
const MOST_ENTERED = 3;
const ID_BYTES = 16;

const keyOf = (id: Uint8Array): string => encodeBase64url(id);
const isLater = (step: Step): step is { readonly later: number | undefined } => typeof step === "object";
/** Whether what came is the thing asked for, and not a step. */
const isGot = <T extends object>(got: T | Step): got is T => typeof got === "object" && !("later" in got);

/** The newest entry of the log, or none. */
function logOf(held: HeldChat): ChatLogPlace {
  return held.log === null ? { n: 0, id: nothing() } : { n: held.log.n, id: held.log.id };
}

/** The newest card of the other person in the log on a line this device bears out up to it: the only one of theirs a set is sealed to (rule 20). */
function theirNewest(cards: readonly LoggedCard[]): LoggedCard | undefined {
  return cards
    .filter((card) => !card.mine && card.held !== null && card.statement.n <= card.held)
    .reduce<LoggedCard | undefined>((newest, card) => (newest === undefined || isNewer(card, newest) ? card : newest), undefined);
}

/** Whether a card is newer than the one the log has, or the log has none. */
function isNewerThan(core: ChatsCore, card: Uint8Array, logged: TalkNumber | undefined): boolean {
  const number = cardNumber(core, card);
  return number !== undefined && (logged === undefined || isNewer(number, logged));
}

/** The newest card of the other person the log has at all, past what this device bears out too: one it holds back for, never one it seals to. */
function theirNewestLogged(cards: readonly LoggedCard[]): LoggedCard | undefined {
  return cards
    .filter((card) => !card.mine)
    .reduce<LoggedCard | undefined>((newest, card) => (newest === undefined || isNewer(card, newest) ? card : newest), undefined);
}

/**
 * Whether this device has seen a newer card of theirs than `theirs`, the newest the log bears out: one the log holds past the pin, or the one it holds of
 * them. Nothing is sealed to an older one, which may be a locked-out phone's, whatever set the chat hands it (rules 11 and 20): the pin keeper follows, and
 * the chat looks again once it has, or once the newer card is in.
 */
function isNewerSeen(cards: readonly LoggedCard[], theirs: LoggedCard, record: TalkNumber | undefined): boolean {
  const logged = theirNewestLogged(cards);
  return (logged !== undefined && isNewer(logged, theirs)) || (record !== undefined && isNewer(record, theirs));
}

/** The statements of `account`'s line after the last one the log's entries carry: all of them for a line it hasn't begun (rule 13). */
function untold(held: HeldChat, account: Uint8Array, line: readonly Uint8Array[], core: ChatsCore): readonly Uint8Array[] {
  const person = held.log?.accounts.find((each) => sameBytes(each.account, account));
  const now = person?.lines.at(-1);
  const first = line[0] === undefined ? undefined : core.decodeObject("peer-line", line[0]);
  if (now === undefined || first?.ok !== true || !sameBytes(now.ids.slice(0, 32), first.id)) {
    return line;
  }
  return line.slice(now.ids.length / 32);
}

export class ChatSender {
  readonly #input: SenderInput;
  readonly #gaps = new Gaps();
  readonly #next = new Later();
  /**
   * While a message waits for a card of one of the two (rule 16), or for a pin that says whose card is the other person's: a look at growing gaps, which only
   * pokes. A card held or a pin followed here changes nothing in the chat, and a change of the chat still runs at once.
   */
  readonly #cardLook = new Later();
  readonly #cardGaps = new Gaps();
  #isStarted: boolean = false;
  #isRunning: boolean = false;
  #isAgain: boolean = false;
  /** Something is on its way: the app asks for a little time when it goes to the background meanwhile. */
  #isPosting: boolean = false;
  /** Why the last message didn't go, while it waits to go by itself. */
  #trouble: string | undefined;
  /** Where the chat said the person's newest message stands (`out_of_step`), for the next one signed. */
  #said: { readonly count: number; readonly hash: Uint8Array } | undefined;
  #signed = 0;
  /** The newest set was waited for once since it last opened: the next look waits a gap before it asks again. */
  #isSetAsked: boolean = false;
  /** Answers that named a place the chain then showed held another message: each puts the same request off for longer. */
  readonly #misled = new Gaps([1000, 4000, 15_000, 60_000]);
  #isMisled: boolean = false;
  /** The cut of an own entry that the chat answered `behind`: the same one again names the place the reading began at (rule 18). */
  #behind: string | undefined;
  /** Removals the chat took in this run: they stand at once, before the chat's own word of them comes. */
  readonly #removed = new Set<string>();
  /** Card entries went in this turn: the card owed isn't put in a second time in it. */
  #isEntryPosted: boolean = false;
  /**
   * The own entries with the card owed that went since the log last showed it: past a few, each next one waits a growing gap, so that a chat that says yes
   * and shows nothing, or says `behind` over and over, isn't asked again with every change.
   */
  #entryTries = 0;
  readonly #entryGaps = new Gaps();
  #unkeep: (() => void) | undefined;

  constructor(input: SenderInput) {
    this.#input = input;
  }

  start(): void {
    this.#isStarted = true;
    this.#unkeep = this.#input.presence.keep?.(() => this.#isPosting);
    this.poke();
  }

  stop(): void {
    this.#isStarted = false;
    this.#next.cancel();
    this.#cardLook.cancel();
    this.#unkeep?.();
    this.#unkeep = undefined;
  }

  /**
   * Keeps `words` to send; false where nothing was kept. They are sealed in the store before anything goes, and outlive the app. `reply` is the id of the
   * message they answer. `onLost` is called once where the shelf then refuses the write, and no later one holds them: they are gone from the store again.
   */
  send(words: string, reply?: Uint8Array, onLost?: () => void): boolean {
    if (words.trim() === "" || [...words].length > MOST_WORDS) {
      return false;
    }
    const { kept, pair } = this.#input;
    // the id is drawn here, so that the message is one from the moment it is kept: sealed later under that id, and under it alone
    const message: WaitingMessage = {
      id: randomBytes(ID_BYTES),
      words,
      ...(reply === undefined ? {} : { reply }),
      at: Date.now(),
      with: keyOf(pair.other),
    };
    let written: Promise<boolean>;
    try {
      written = kept.keepWaiting(pair.chat, [...kept.waiting(pair.chat), message]);
    } catch {
      return false;
    }
    if (!this.#isWaiting(message.id)) {
      // the store took nothing: it is closed
      return false;
    }
    // one the shelf then refuses is gone from the store again, and the screen follows: its words go back to the box, unless a later write kept them
    void written.then((isKept) => {
      if (isKept) {
        return;
      }
      this.#changed();
      if (!this.#isWaiting(message.id)) {
        onLost?.();
      }
    });
    this.#changed();
    return true;
  }

  /** Whether the store holds a message of the person's own with `id` that waits to go. */
  #isWaiting(id: Uint8Array): boolean {
    return this.#read((kept) => kept.waiting(this.#input.pair.chat).some((each) => sameBytes(each.id, id)), false);
  }

  /** Sends one that failed, or waits, again now: the same request, as it was sealed. */
  retry(id: Uint8Array): void {
    void this.#replace(id, (message) => {
      const { failed: _, ...again } = message;
      return again;
    });
    this.#trouble = undefined;
    this.#gaps.reset();
    this.#changed();
  }

  /**
   * Takes back a message of the person's own. One that was never asked for is only let go of. One that may be in the chat, as it was asked for, or that the
   * chain holds, is taken back for everyone with a signed removal.
   */
  remove(id: Uint8Array, isMine: boolean): void {
    const { kept, pair } = this.#input;
    try {
      const waiting = kept.waiting(pair.chat);
      const message = waiting.find((each) => sameBytes(each.id, id));
      if (message === undefined) {
        if (isMine) {
          this.#takeBack(id);
        }
        this.#changed();
        return;
      }
      const written = kept.keepWaiting(
        pair.chat,
        waiting.filter((each) => each !== message),
      );
      if (this.#isWaiting(id)) {
        // the store took nothing: it is closed
        return;
      }
      this.#changed();
      // one asked for may be in the chat as it was sealed: it is taken back for everyone once the store let go of it here. One the shelf refused to let go of
      // is back in the store, and the screen follows
      void written.then((isKept) => {
        if (isKept && message.sealed !== undefined) {
          this.#takeBack(id);
        }
        this.#changed();
      });
    } catch {
      // the store doesn't open just now: nothing was taken
      this.#changed();
    }
  }

  /** Keeps a removal of the person's own message `id` to go, once. */
  #takeBack(id: Uint8Array): void {
    const { kept, pair } = this.#input;
    try {
      const removing = kept.removing(pair.chat);
      if (!removing.some((each) => sameBytes(each.id, id))) {
        void kept.keepRemoving(pair.chat, [...removing, { id, with: keyOf(pair.other) }]);
      }
    } catch {
      // the store doesn't open just now: nothing was taken
    }
  }

  /** The person's messages the chain doesn't hold yet, the oldest first; and the ids of those being taken back. */
  get waiting(): readonly WaitingLine[] {
    const stand = this.#input.now().stand;
    const isHeld = this.#trouble !== undefined || HOLDS.includes(stand);
    return this.#read((kept) => kept.waiting(this.#input.pair.chat), []).map(({ id, words, reply, at, taken, failed }) => {
      let state: WaitingLine["state"] = isHeld ? "waiting" : "sending";
      if (failed !== undefined) {
        state = "failed";
      } else if (taken !== undefined) {
        state = "sending";
      }
      return { id, words, ...(reply === undefined ? {} : { reply }), at, state };
    });
  }

  get removing(): ReadonlySet<string> {
    const kept = this.#read((store) => store.removing(this.#input.pair.chat), []);
    return new Set([...this.#removed, ...kept.map(({ id }) => keyOf(id))]);
  }

  /** Whether anything is still to go by itself, or to be read back from the chat once it took it: not what failed. */
  get owes(): boolean {
    const { chat } = this.#input.pair;
    const isOwed = ({ failed }: WaitingMessage): boolean => failed === undefined;
    return this.#read((kept) => kept.waiting(chat).some(isOwed) || kept.removing(chat).length > 0, false);
  }

  /**
   * The chat changed: what its chain now holds leaves what waits, and what was waited for may go. A try put off for a gap stays put off: the chat changes
   * as it reads what a refusal made it read, and a change is no reason to ask again sooner.
   */
  poke(): void {
    this.#settle();
    if (!this.#isStarted || this.#input.presence.isAway()) {
      this.#next.cancel();
      this.#cardLook.cancel();
      return;
    }
    if (this.#next.isSet) {
      return;
    }
    if (this.#isRunning) {
      this.#isAgain = true;
      return;
    }
    this.#isRunning = true;
    this.#next.cancel();
    void this.#run();
  }

  /** The person did something here: what waits is looked at now, whatever gap it was put off for. */
  #changed(): void {
    this.#next.cancel();
    this.#input.onChange();
    this.poke();
  }

  #read<T>(read: (kept: SenderInput["kept"]) => T, otherwise: T): T {
    try {
      return read(this.#input.kept);
    } catch {
      return otherwise;
    }
  }

  /** The messages still to go, in order. */
  #queue(): readonly WaitingMessage[] {
    return this.#read((kept) => kept.waiting(this.#input.pair.chat), []).filter(({ failed, taken }) => failed === undefined && taken === undefined);
  }

  /** Changes one message that waits, read and written at once, so nothing taken meanwhile is lost; the promise says whether the shelf kept it. */
  #replace(id: Uint8Array, change: (message: WaitingMessage) => WaitingMessage | undefined): Promise<boolean> {
    const { kept, pair } = this.#input;
    try {
      const waiting = kept.waiting(pair.chat);
      const next = waiting.flatMap((each) => (sameBytes(each.id, id) ? (change(each) ?? []) : [each]));
      return kept.keepWaiting(pair.chat, next).catch(() => false);
    } catch {
      return Promise.resolve(false);
    }
  }

  /**
   * Lets go of every message that the chain this device checked holds as the person's own, opened, or taken back since. One the chat said it took at a place
   * the chain now holds another message at goes again, as it was sealed.
   */
  #settle(): void {
    const held = this.#input.now().held;
    const waiting = this.#read((kept) => kept.waiting(this.#input.pair.chat), []);
    if (held === undefined || !waiting.some(({ sealed }) => sealed !== undefined)) {
      return;
    }
    const misled = waiting.filter(({ id, taken }) => taken !== undefined && this.#isOther(held, taken, id));
    for (const { id } of misled) {
      void this.#replace(id, ({ taken: _, ...each }) => each);
      this.#isMisled = true;
    }
    const isHeld = ({ id, sealed }: WaitingMessage): boolean => sealed !== undefined && this.#isInChain(held, id, sealed.after);
    if (waiting.some(isHeld)) {
      this.#misled.reset();
      const left = waiting.filter((each) => !isHeld(each));
      const written = this.#read((kept) => kept.keepWaiting(this.#input.pair.chat, left), Promise.resolve(false));
      void written.then((isKept) => isKept && this.#input.onChange());
    }
  }

  /** Whether the chain holds, at `seq`, another message than the one with `id`. */
  #isOther(held: HeldChat, seq: number, id: Uint8Array): boolean {
    try {
      return seq >= held.low && seq <= held.newest.seq && !sameBytes(held.at(seq).id, id);
    } catch {
      return false;
    }
  }

  #isInChain(held: HeldChat, id: Uint8Array, after: number): boolean {
    try {
      for (let seq = held.newest.seq; seq > Math.max(after, held.low - 1); seq -= 1) {
        const message = held.at(seq);
        if (message.mine && sameBytes(message.id, id)) {
          return message.body.kind === "opened" || message.body.kind === "removed";
        }
      }
    } catch {
      // the store went from under it: it is looked at again with the next change
    }
    return false;
  }

  async #run(): Promise<void> {
    let laters: number[] = [];
    let isLate = false;
    try {
      for (let turns = 0; turns < 64; turns += 1) {
        this.#isAgain = false;
        this.#isEntryPosted = false;
        const steps = [await this.#removing(), await this.#sending(), await this.#entering()];
        if (!this.#isStarted) {
          break;
        }
        if (steps.includes("again")) {
          continue;
        }
        laters = steps.filter(isLater).map(({ later }) => later ?? 0);
        isLate = steps.some(isLater);
        // a change heard meanwhile is looked at now, but never over a gap a step asked for
        if (!this.#isAgain || isLate) {
          break;
        }
      }
    } catch {
      // the store lost a part under it, or a read threw: nothing is lost by that, and it is tried again later
      isLate = true;
    } finally {
      this.#ended();
    }
    if (!isLate) {
      this.#gaps.reset();
    } else if (this.#isStarted && !this.#input.presence.isAway()) {
      this.#next.in(this.#gaps.next(Math.max(0, ...laters)), () => this.poke());
    }
    this.#input.onChange();
  }

  /** A run is over: nothing is on its way, so the background's grace held for it ends with it. */
  #ended(): void {
    const wasPosting = this.#isPosting;
    this.#isRunning = false;
    this.#isPosting = false;
    if (wasPosting) {
      this.#input.presence.recheck?.();
    }
  }

  /**
   * The newest talk card of the account's and the secrets of it, open here; or why there are none yet. One older than `atLeast`, which this device noted
   * already, is read once more: the record may not have served the new card yet, and nothing goes under the one before it.
   */
  async #own(atLeast?: TalkNumber): Promise<{ readonly card: OwnCard; readonly talk: OpenTalk } | Step> {
    const isOld = (read: OwnCard | undefined): boolean => atLeast !== undefined && read !== undefined && isNewer(atLeast, read.keys);
    let card = await this.#input.ownCard();
    if (atLeast !== undefined && (card === undefined || isOld(card))) {
      card = await this.#input.ownCard(true);
    }
    if (isOld(card)) {
      return { later: undefined };
    }
    if (card === undefined) {
      this.#trouble = "no_card";
      return { later: undefined };
    }
    const { secrets } = this.#input;
    const find = (): OpenTalk | undefined => secrets.open.find((each) => sameKeys(each.keys, card.keys));
    if (find() === undefined) {
      await secrets.read();
    }
    const talk = find();
    return talk === undefined ? { later: undefined } : { card, talk };
  }

  /** Whether the log this device checked holds an own entry of the person's with the card `number`, or a newer one (rule 18). */
  isCardIn(number: TalkNumber): boolean {
    const held = this.#input.now().held;
    return held?.entries.some(({ mine, step, card }) => mine && step === "own" && card !== undefined && !isNewer(number, card)) === true;
  }

  // Putting the card in, with nothing to send (rule 18).

  /**
   * While the account's newest card is owed to every chat of the list, the person's own entry with it goes in here as `#enterOwn` makes it: the cut worked
   * out from this device's own chain, `other` the first id it bore out for the other person. Only where the chat can take an entry (`ENTERS`, a removed or
   * blocked contact's too); nothing is sealed to anyone by it. Done once the log shows the entry.
   */
  async #entering(): Promise<Step> {
    const owed = this.#input.cardOwed?.();
    const { held, stand, isSettled } = this.#input.now();
    if (owed === undefined || this.isCardIn(owed)) {
      this.#entryTries = 0;
      this.#entryGaps.reset();
      return "done";
    }
    if (held === undefined || !ENTERS.includes(stand)) {
      // nothing goes in here now: the walk over the list (./chats.ts) looks at it again later
      return "done";
    }
    if (held.stand !== "whole" || !isSettled || this.#isEntryPosted) {
      return "wait";
    }
    if (this.#entryTries >= MOST_ENTERED) {
      this.#entryTries = MOST_ENTERED - 1;
      return { later: this.#entryGaps.next() };
    }
    const own = await this.#own(owed);
    if (!isGot(own)) {
      return own;
    }
    this.#entryTries += 1;
    return await this.#enterOwn(held, own.card, own.talk);
  }

  // Taking back.

  async #removing(): Promise<Step> {
    const { pair, calls, ask } = this.#input;
    const removal = this.#read((store) => store.removing(pair.chat), [] as readonly WaitingRemoval[])[0];
    if (removal === undefined) {
      return "done";
    }
    const signed = removal.removal ?? (await this.#signRemoval(removal));
    if (!(signed instanceof Uint8Array)) {
      return signed;
    }
    this.#isPosting = true;
    const answer = await ask((pass) => calls.remove(pass, signed));
    if (answer.ok) {
      this.#removed.add(keyOf(removal.id));
      this.#input.want("removals");
    }
    if (answer.ok || answer.code === "invalid_request" || (answer.code === "bad_removal" && NOTHING_TO_REMOVE.includes(answer.detail ?? ""))) {
      return (await this.#keepRemoval(removal, undefined)) ? "again" : { later: undefined };
    }
    if (answer.code === "bad_removal") {
      // it is held against the person's newest card in the log: signed anew once that is the card this device has, after its entry went in
      await this.#keepRemoval(removal, { id: removal.id, with: removal.with });
      await this.#ownEntry();
    }
    return { later: answer.waitMs };
  }

  /** Signs a removal once, and keeps it so: from then on it is sent as it is. */
  async #signRemoval(removal: WaitingRemoval): Promise<Uint8Array | Step> {
    const own = await this.#own();
    if (!isGot(own)) {
      return own;
    }
    const made = await own.talk.makeRemoval({ newest: own.card.card, chat: this.#input.pair.chat, id: removal.id, at: Date.now() });
    if (!made.ok) {
      return { later: undefined };
    }
    if (!this.#read((store) => store.removing(this.#input.pair.chat).some((each) => sameBytes(each.id, removal.id)), false)) {
      // let go of while it was signed: what is there now is looked at again
      return "again";
    }
    return (await this.#keepRemoval(removal, { ...removal, removal: made.removal })) ? made.removal : { later: undefined };
  }

  /** Puts the person's own entry with their newest card in, where it isn't yet and the chat can take it. */
  async #ownEntry(): Promise<void> {
    const { held, stand } = this.#input.now();
    if (held === undefined || held.stand !== "whole" || !ENTERS.includes(stand)) {
      return;
    }
    const own = await this.#own();
    if (isGot(own)) {
      await this.#enter(held, own.card, own.talk, true);
    }
  }

  #keepRemoval(was: WaitingRemoval, now: WaitingRemoval | undefined): Promise<boolean> {
    const { pair } = this.#input;
    return this.#read(
      (store) =>
        store.keepRemoving(
          pair.chat,
          store.removing(pair.chat).flatMap((each) => (sameBytes(each.id, was.id) ? (now ?? []) : [each])),
        ),
      Promise.resolve(false),
    );
  }

  // Sending.

  async #sending(): Promise<Step> {
    const next = this.#queue()[0];
    if (next === undefined) {
      this.#trouble = undefined;
      this.#cardWaitEnds();
      return "done";
    }
    const { held, stand, isSettled } = this.#input.now();
    if (ENDED.includes(stand)) {
      // nothing goes here any more: what waited is kept, and says it wasn't sent (rule 26)
      this.#failAll(stand);
      return "again";
    }
    if (this.#isMisled) {
      // the chat named a place that holds another message: the same request goes again, after a gap that grows each time
      this.#isMisled = false;
      return { later: this.#misled.next() };
    }
    if (next.sealed !== undefined && RESENDS.includes(stand)) {
      // a request kept as it was sealed goes again as it is: nothing is decided anew, so nothing has to be read first
      return await this.#post(next, next.sealed);
    }
    if (held === undefined || held.stand !== "whole" || !isSettled || !ENTERS.includes(stand)) {
      return "wait";
    }
    const own = await this.#own();
    if (!isGot(own)) {
      return own;
    }
    const entered = await this.#enter(held, own.card, own.talk, false);
    if (entered !== "none") {
      return entered;
    }
    if (!SENDS.includes(stand)) {
      // the chat takes no message now: it says when it does. A card this phone may bring or put in to end it (rules 16, 17 and 19) comes with no change of it
      return WAITS_FOR_CARD.includes(stand) ? this.#waitForCard() : "wait";
    }
    const sealed = next.sealed ?? (await this.#seal(next, held, own.card, own.talk));
    if (!isGot(sealed)) {
      return sealed;
    }
    this.#cardWaitEnds();
    return await this.#post(next, sealed);
  }

  #failAll(why: string): void {
    const { pair } = this.#input;
    const written = this.#read((store) => {
      const waiting = store.waiting(pair.chat);
      return store.keepWaiting(
        pair.chat,
        waiting.map((each) => (each.failed === undefined && each.taken === undefined ? { ...each, failed: why } : each)),
      );
    }, Promise.resolve(false));
    void written.then((isKept) => isKept || this.#input.onChange());
    this.#input.onChange();
  }

  /**
   * The card entries that have to be in before a message (rules 14, 18 and 19): the person's own entry with their newest card, and the other person's card
   * where the log has none of theirs, or an older one than this device holds. `none` when they are all in. Only `own` with `ownOnly`.
   */
  async #enter(held: HeldChat, own: OwnCard, talk: OpenTalk, ownOnly: boolean): Promise<Step | "none"> {
    const isIn = held.entries.some(({ mine, step, card }) => mine && step === "own" && card !== undefined && sameNumber(card, own.keys));
    if (!isIn) {
      return await this.#enterOwn(held, own, talk);
    }
    return ownOnly ? "none" : await this.#bring(held, own, talk);
  }

  /** The person's own entry with their newest card (rules 14 and 18). */
  async #enterOwn(held: HeldChat, own: OwnCard, talk: OpenTalk): Promise<Step> {
    const { core, pair, lines } = this.#input;
    const cut = this.#cutOf(held, own.keys);
    if (typeof cut === "string") {
      if (cut === "more") {
        this.#input.want("messages");
      }
      return { later: undefined };
    }
    // the other person's line as this device bore it out, its first id: what its own entry names, with the pin it holds of them (rule 14)
    const other = held.lines.pins.at(-1)?.id;
    const made = await talk.makeCardEntries({
      ...{ newest: own.card, chat: pair.chat, log: logOf(held), brings: null },
      ...{ line: untold(held, pair.me, lines.ownLine, core), cut, at: Date.now() },
      ...(other === undefined ? {} : { other }),
    });
    return made.ok ? await this.#postEntries(made.entries, cut) : { later: undefined };
  }

  /** The other person's card, where the log has none of theirs or an older one than this device holds (rules 14 and 19). */
  async #bring(held: HeldChat, own: OwnCard, talk: OpenTalk): Promise<Step | "none"> {
    const { core, pair, lines } = this.#input;
    const theirs = theirNewest(held.cards);
    // a card of theirs the log has past what this device bears out is in all the same: it is brought no more, and sealed to once the pin follows
    const logged = theirNewestLogged(held.cards);
    const card = await this.#input.theirCard();
    if (card === undefined && theirs !== undefined) {
      // what this device holds of them can't be read just now: it seals to the newest card of theirs it checked in the log, and has seen none newer
      return "none";
    }
    if (card === undefined || card.conflict) {
      // nothing is sealed to them while two cards came under one number (rule 23)
      this.#trouble = "for_them";
      return card === undefined ? { later: undefined } : "wait";
    }
    if (card.card === undefined || !isNewerThan(core, card.card, logged)) {
      // with a card of theirs in the log that is the newest this device knows, the set goes to that one; with none, they can't get messages yet
      this.#trouble = theirs === undefined ? "for_them" : this.#trouble;
      return theirs === undefined ? "wait" : "none";
    }
    const line = await lines.otherLine(pair);
    if (line === undefined) {
      return { later: undefined };
    }
    const made = await talk.makeCardEntries({
      ...{ newest: own.card, chat: pair.chat, log: logOf(held), brings: card.card },
      ...{ line: untold(held, pair.other, line, core), cut: held.newest, at: Date.now() },
    });
    return made.ok ? await this.#postEntries(made.entries, held.newest) : { later: undefined };
  }

  /** The cut of the person's own entry with their newest card (rule 18), the place the reading began at where the same one was answered `behind`. */
  #cutOf(held: HeldChat, card: TalkNumber): ChatRunPlace | "more" | "stale" {
    const { core } = this.#input;
    const cut = cutFor(core, held, card);
    return typeof cut !== "string" && this.#behind === placeKey(cut) ? cutFor(core, held, card, true) : cut;
  }

  async #postEntries(entries: readonly Uint8Array[], cut: ChatRunPlace): Promise<Step> {
    const { calls, ask } = this.#input;
    this.#isPosting = true;
    this.#isEntryPosted = true;
    const answer = await ask((pass) => calls.enter(pass, entries));
    if (answer.ok) {
      this.#behind = undefined;
      this.#input.want("log");
      return "wait";
    }
    if (answer.code === "behind") {
      this.#behind = placeKey(cut);
      this.#input.want("messages");
      return "wait";
    }
    if (answer.code === "log_moved") {
      this.#input.want("log");
      return "wait";
    }
    const isLine = answer.code === "unavailable" || (answer.code === "bad_entry" && answer.detail === "wrong_line");
    return { later: isLine ? Math.max(ENTRY_AGAIN_MS, answer.waitMs ?? 0) : answer.waitMs };
  }

  /** The set a message is sealed under (rules 11 and 20): the newest one, where it is for both people's newest cards, or the next one, made here. */
  async #setFor(held: HeldChat, own: OwnCard, talk: OpenTalk): Promise<{ readonly epoch: number; readonly set?: Uint8Array; readonly to: Uint8Array } | Step> {
    const { core, pair, ring } = this.#input;
    const newest = ring.newestSet;
    if (newest === "waits") {
      // read once; while it still can't be told, asked again at growing gaps and not with every change the reading itself makes
      if (this.#isSetAsked) {
        return { later: undefined };
      }
      this.#isSetAsked = true;
      this.#input.want("sets");
      return "wait";
    }
    this.#isSetAsked = false;
    const card = await this.#input.theirCard();
    const record = card?.card === undefined ? undefined : cardNumber(core, card.card);
    const theirs = await this.#theirsFor(held, record);
    if (!isGot(theirs)) {
      return theirs;
    }
    const epoch = Math.max(ring.newest, held.epoch);
    const act = maySeal(pair, {
      cards: held.cards,
      records: { mine: own.keys, ...(record === undefined ? {} : { other: record }) },
      epoch,
      ...(newest === undefined ? {} : { set: newest.set }),
      opens: newest?.opens === true,
    });
    if (act === "seal" && newest !== undefined) {
      const to = newest.set.to.find((name) => sameBytes(name.account, pair.other));
      const sealedTo = to === undefined ? undefined : held.cards.find((each) => !each.mine && sameNumber(each, to));
      return sealedTo === undefined ? "wait" : { epoch: newest.set.epoch, to: sealedTo.card };
    }
    const made = await talk.makeKeySet({ newest: own.card, chat: pair.chat, epoch: epoch + 1, others: [theirs.card], log: logOf(held), at: Date.now() });
    return made.ok ? { epoch: epoch + 1, set: made.set, to: theirs.card } : { later: undefined };
  }

  /** The other person's card a set goes to: the newest the log bears out, past none this device has seen, and of the identity they have now. */
  async #theirsFor(held: HeldChat, record: TalkNumber | undefined): Promise<LoggedCard | Step> {
    const theirs = theirNewest(held.cards);
    if (theirs === undefined || isNewerSeen(held.cards, theirs, record)) {
      this.#trouble = "for_them";
      return "wait";
    }
    if ((await this.#isLeft(theirs)) !== false) {
      // their new card, or a pin that can be read, comes with no change of the chat
      this.#trouble = "for_them";
      return this.#waitForCard();
    }
    return theirs;
  }

  /** Waits for the chat to change, and looks again at the next gap if it doesn't: one look is held at a time, at most a minute away. */
  #waitForCard(): Step {
    if (!this.#cardLook.isSet) {
      this.#cardLook.in(this.#cardGaps.next(), () => this.poke());
    }
    return "wait";
  }

  #cardWaitEnds(): void {
    this.#cardLook.cancel();
    this.#cardGaps.reset();
  }

  /**
   * Whether the other person's line, at this account's newest pin of them, states more lock-outs than `card` is of: they are under an identity no card here is
   * of, and that card may be a locked-out phone's, whatever the chat takes (rules 16 and 23). A build that makes no card leaves it so until one of theirs does.
   * The count the pin states, as this device noted it, comes first; then the pinned statement, from what the pin keeps or from the line served, which leads to
   * it. Undefined when none of them says: nothing is sealed to them then, as the server could have held the line back.
   */
  async #isLeft(card: TalkNumber): Promise<boolean | undefined> {
    const { core, pair, lines } = this.#input;
    const pin = await lines.newestPin(pair);
    if (pin === undefined || pin.statement === null) {
      // a card the log bears out stands on a pin: with none, nothing is sealed to them before this is asked
      return false;
    }
    if (pin.rotations !== undefined) {
      return pin.rotations > card.rotations;
    }
    const { statement } = pin;
    const rotationsIn = (bytes: Uint8Array | undefined): number | undefined => {
      const read = bytes === undefined ? undefined : core.decodeObject("peer-line", bytes);
      const rotations = read?.ok === true && sameBytes(read.id, statement.id) ? read.object.rotations : undefined;
      return typeof rotations === "number" ? rotations : undefined;
    };
    // the statements a pin keeps end at its own; one that doesn't is read from the line served instead
    const rotations = rotationsIn(pin.line?.at(-1)) ?? rotationsIn((await lines.otherLine(pair))?.[statement.n]);
    return rotations === undefined ? undefined : rotations > card.rotations;
  }

  /** The person's newest message's count and hash, which the next one goes on from (rule 9). */
  #lastOwn(held: HeldChat, withSaid = true): { readonly count: number; readonly hash: Uint8Array } {
    let last = { count: 0, hash: nothing() };
    const take = (count: number, hash: Uint8Array): void => {
      if (count > last.count) {
        last = { count, hash };
      }
    };
    try {
      for (let seq = held.newest.seq; seq >= held.low && seq > 0; seq -= 1) {
        const message = held.at(seq);
        if (message.mine) {
          take(message.count, message.hash);
          break;
        }
      }
    } catch {
      // what isn't here is told by the chat (`out_of_step`)
    }
    for (const { sealed, taken } of this.#read((kept) => kept.waiting(this.#input.pair.chat), [])) {
      if (sealed !== undefined && taken !== undefined) {
        take(sealed.count, sealed.hash);
      }
    }
    if (withSaid && this.#said !== undefined) {
      take(this.#said.count, this.#said.hash);
    }
    return last;
  }

  /** Signs and seals the message, and keeps it so before anything of it goes. */
  async #seal(message: WaitingMessage, held: HeldChat, own: OwnCard, talk: OpenTalk): Promise<SealedMessage | Step> {
    const { pair } = this.#input;
    const set = await this.#setFor(held, own, talk);
    if (!isGot(set)) {
      return set;
    }
    const { count, hash } = this.#lastOwn(held);
    const [log, at, newest] = [logOf(held), Date.now(), own.card];
    const { id, words, reply } = message;
    const seen = held.newest;
    const signed = await talk.sealMessage({
      ...{ newest, chat: pair.chat, epoch: set.epoch, id, count: count + 1, prev: hash, words },
      ...(reply === undefined ? {} : { reply }),
      ...{ seen, log, at },
    });
    if (!signed.ok) {
      // words the rule refuses never go; anything else is tried again
      return signed.code === "invalid_object" ? this.#fail(message, "invalid_request") : { later: undefined };
    }
    const alert = await talk.makeAlert({ newest, chat: pair.chat, id, words, to: set.to, at });
    if (!alert.ok) {
      return { later: undefined };
    }
    if (!this.#isStill(message)) {
      // the person took it back while it was sealed, or it failed meanwhile: it never goes, and what waits now is looked at again
      return "again";
    }
    const sealed: SealedMessage = {
      ...{ card: { rotations: own.keys.rotations, n: own.keys.n }, count: count + 1, epoch: set.epoch, log: log.n },
      ...{ envelope: signed.envelope, hash: signed.hash, alert: alert.alert, after: seen.seq },
      ...(set.set === undefined ? {} : { set: set.set }),
    };
    return (await this.#replace(id, (each) => ({ ...each, sealed }))) ? sealed : { later: undefined };
  }

  /** Whether `message` still waits to be sealed as it was when its seal began: there, not sealed by another turn, and not failed. */
  #isStill(message: WaitingMessage): boolean {
    const now = this.#read((kept) => kept.waiting(this.#input.pair.chat), []).find((each) => sameBytes(each.id, message.id));
    return now !== undefined && now.sealed === undefined && now.failed === undefined && now.taken === undefined;
  }

  #fail(message: WaitingMessage, why: string): Step {
    void this.#replace(message.id, (each) => ({ ...each, failed: why }));
    this.#input.onChange();
    return "again";
  }

  async #post(message: WaitingMessage, sealed: SealedMessage): Promise<Step> {
    const { calls, ask } = this.#input;
    const { card, count, epoch, log, envelope, alert, set } = sealed;
    const body: ChatSendBody = { id: message.id, card, count, epoch, log, envelope, alert, ...(set === undefined ? {} : { set }) };
    this.#isPosting = true;
    const answer = await ask((pass) => calls.send(pass, body));
    if (answer.ok) {
      this.#trouble = undefined;
      this.#signed = 0;
      this.#said = undefined;
      // the chain is read for it: it shows as sent once this device checked it there, and on no answer's word
      void this.#replace(message.id, (each) => ({ ...each, taken: answer.value.seq }));
      this.#input.want("messages");
      return "again";
    }
    if (SIGN_AGAIN.includes(answer.code)) {
      return await this.#signAgain(message, answer);
    }
    if (FOR_GOOD.includes(answer.code)) {
      if (answer.code === "gone" || answer.code === "closed") {
        this.#failAll(answer.code);
        return "again";
      }
      return this.#fail(message, answer.code);
    }
    this.#trouble = answer.code;
    return { later: answer.waitMs };
  }

  /**
   * Where `out_of_step` says the person's newest message stands: a count no lower than the one this device knows, and the hash of a message, 32 bytes. Any
   * other is no answer.
   */
  #saidOf(answer: Extract<ChatAnswer<unknown>, { ok: false }>): { readonly count: number; readonly hash: Uint8Array } | undefined {
    const { count, hash } = answer.said ?? {};
    const bytes = hash === undefined ? undefined : decodeBase64url(hash);
    const held = this.#input.now().held;
    const known = held === undefined ? 0 : this.#lastOwn(held, false).count;
    const isSane = count !== undefined && Number.isSafeInteger(count) && count >= known;
    return isSane && bytes?.length === 32 ? { count, hash: bytes } : undefined;
  }

  /** The chat stored nothing: the same words go again under the same id, signed anew once what the chat said it lacks is read. */
  async #signAgain(message: WaitingMessage, answer: Extract<ChatAnswer<unknown>, { ok: false }>): Promise<Step> {
    if (answer.code === "out_of_step") {
      const said = this.#saidOf(answer);
      if (said === undefined) {
        // where the person's messages stand isn't said in a form that can be gone on from: the same request goes again later, and nothing is signed anew
        this.#trouble = "out_of_step";
        return { later: answer.waitMs };
      }
      this.#said = said;
    }
    this.#signed += 1;
    if (answer.code === "old_card") {
      await this.#input.ownCard(true);
    }
    void this.#replace(message.id, ({ sealed: _, ...each }) => each);
    this.#input.want(READ_AFTER[answer.code] ?? "messages");
    return this.#signed > MOST_SIGNED ? { later: answer.waitMs } : "wait";
  }
}

const placeKey = ({ seq, run }: ChatRunPlace): string => `${seq}.${encodeBase64url(run)}`;
