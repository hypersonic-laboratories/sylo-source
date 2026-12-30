// The account's newest card into every chat of the person's list (the chats spec, rule 18), over one device's chats (./chats.ts). After a lock-out, or a new
// identity's first card, this device notes the card as owed to its chats (core/people/talk-owed.ts). This walks every row of the list, hidden chats and removed
// contacts' among them, holding a few chats open at once with no screen needed, while each puts the person's own entry with that card in by itself
// (./sending.ts). Only once every chat of the list has it, or never can take it, is the card noted as owed no more.
//
// Bounded, since every chat it opens costs a pass of the account's (600 an hour, rule 6): `AT_ONCE` chats at a time; one is let go of after `HOLD_MS`
// and looked at again in a later round, at growing gaps; one that can't take an entry until something about it changes (`PARKED`) is opened again only
// when that may have, or a day later. What it got to is kept per card in the device's sealed store, so a start after a stop half way opens only what is left.
// All of it with the app in front.
import type { ChatListRow } from "@sylo/protocol/chat";
import { isNewer, type TalkNumber } from "../people/talk-keys.ts";
import type { OneChat } from "./face.ts";
import { Gaps, Later } from "./gaps.ts";
import type { KeptCardWalk, KeptChats } from "./kept-chats.ts";
import type { ChatStand, OpenChat } from "./open-chat.ts";

/** How many chats are held open at once. */
const AT_ONCE = 3;
/** How long one is held before it is let go of, and looked at again in a later round. */
const HOLD_MS = 120_000;
/** The gaps between two rounds, and the waits while the note can't be read or written. */
const ROUND_GAPS_MS: readonly number[] = [10_000, 30_000, 60_000, 120_000, 300_000, 600_000];
/** How long a chat that can't take an entry until something about it changes is left before it is opened again all the same. */
const PARK_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** How many chats it opens in an hour at most: half the passes the account's devices may ask for (rule 6), so the person's own screens always have room. */
const OPENS_AN_HOUR = 300;
/** How long the walk waits when the own object says the account asked for too many passes and doesn't say how long; and the most it waits on its word. */
const LIMITED_MS = 60_000;
/** What it got to is written at most this often, or once this many chats came to an end, and once more when it stops or comes to its end. */
const KEEP_MS = 5000;
const MOST_UNKEPT = 20;
/**
 * Where a chat takes nothing of the person's any more (rules 23 and 26): let go of as if the entry were in. Rule 27 says that a closed chat still takes
 * entries; no route of the chat's object closes one today, and until one does a closed chat is let go of too (a known gap).
 */
const NEVER: readonly ChatStand[] = ["gone", "closed", "broken"];
/** Where a chat can't take an entry until the two link again or the app is updated: the card stays owed, and the chat waits for that (`unpark`). */
const PARKED: readonly ChatStand[] = ["update", "link_again"];

const sameCard = (one: TalkNumber, two: TalkNumber): boolean => !isNewer(one, two) && !isNewer(two, one);

export interface CardWalkInput {
  /** The card owed to the chats, as noted; it throws when the note can't be read. */
  readonly cardOwed: () => Promise<TalkNumber | undefined>;
  /** Notes that every chat has an own entry with `number`, or a newer one. */
  readonly cardInChats: (number: TalkNumber) => Promise<void>;
  readonly isBehind: () => boolean;
  readonly list: { readonly view: { readonly isRead: boolean }; readonly all: readonly ChatListRow[] };
  /** Opens the chat with an account for as long as the handle isn't closed; undefined for one that has none. */
  readonly open: (account: string) => OneChat | undefined;
  /** The chat with an account as it is open now, a screen's too. */
  readonly openChat: (account: string) => OpenChat | undefined;
  readonly kept: Pick<KeptChats, "cardWalk" | "keepCardWalk">;
  /** The card each chat opened is to put in from here on; undefined once nothing is owed. */
  readonly onOwed: (number: TalkNumber | undefined) => void;
}

export class CardWalk {
  readonly #input: CardWalkInput;
  #number: TalkNumber | undefined;
  /** The chats that have the card, or never can take it. */
  readonly #done = new Set<string>();
  /** Those to look at again in the next round. */
  readonly #later = new Set<string>();
  /** Those that wait for something about them to change, with how they stood and since when. */
  readonly #parked = new Map<string, { readonly stand: ChatStand; readonly at: number }>();
  /** Those still to open in this round, in the list's order, and every one the walk knows of. */
  #queue: string[] = [];
  readonly #queued = new Set<string>();
  /** The list's view last taken in: a new one may hold new rows. */
  #seen: object | undefined;
  readonly #holding = new Map<string, { readonly chat: OneChat; readonly until: number }>();
  readonly #gaps = new Gaps(ROUND_GAPS_MS);
  readonly #round = new Later();
  readonly #hold = new Later();
  /** A round came due while the app was behind: it runs once the app is in front. */
  #isRoundDue: boolean = false;
  #isReading: boolean = false;
  #isReadAgain: boolean = false;
  #isStepping: boolean = false;
  #isStepAgain: boolean = false;
  #isNoting: boolean = false;
  #isStopped: boolean = false;
  /** The card last noted as in every chat: one read as owed again after that waits for the next round. */
  #noted: TalkNumber | undefined;
  /** When it opened each chat in the last hour, oldest first; and until when it opens none, as the own object said. */
  #opened: number[] = [];
  #pausedUntil = 0;
  readonly #room = new Later();
  /** Changes of what it got to that aren't written yet, and when it last wrote. */
  #unkept = 0;
  #keptAt = Number.NEGATIVE_INFINITY;
  readonly #keepNext = new Later();

  constructor(input: CardWalkInput) {
    this.#input = input;
  }

  /** Reads the note, and walks for what it owes. */
  look(): void {
    void this.#read();
  }

  /** The app is in front again: a round that came due meanwhile runs now, and otherwise the note is read again. */
  front(): void {
    if (this.#isRoundDue) {
      this.#isRoundDue = false;
      this.#nextRound();
    } else {
      void this.#read();
    }
  }

  /** Something of the list or of a chat changed: chats that are done are let go of, and the next are opened. */
  step(): void {
    if (this.#isStepping) {
      this.#isStepAgain = true;
      return;
    }
    this.#isStepping = true;
    try {
      do {
        this.#isStepAgain = false;
        this.#turn();
      } while (this.#isStepAgain);
    } finally {
      this.#isStepping = false;
    }
  }

  /** What chats of `stand` waited for may have changed: they are opened again. */
  unpark(stand: ChatStand): void {
    let isMoved = false;
    for (const [account, parked] of [...this.#parked]) {
      if (parked.stand === stand) {
        this.#parked.delete(account);
        this.#queue.push(account);
        isMoved = true;
      }
    }
    if (isMoved) {
      this.#keep();
      this.step();
    }
  }

  /**
   * The own object refused a pass of one of its chats with `rate_limited`: the account asked for too many. The whole walk lets its chats go and opens none
   * until the wait it was given is over, rather than each chat waiting out its own time.
   */
  limited(waitMs?: number): void {
    if (this.#isStopped || this.#number === undefined) {
      return;
    }
    const now = Date.now();
    this.#pausedUntil = Math.max(this.#pausedUntil, now + Math.min(Math.max(waitMs ?? LIMITED_MS, 0), HOUR_MS));
    const held = [...this.#holding];
    this.#holding.clear();
    // first again once the wait is over, in the order they were opened in
    this.#queue.unshift(...held.map(([account]) => account));
    for (const [, { chat }] of held) {
      chat.close();
    }
    this.#hold.cancel();
    this.#room.in(this.#pausedUntil - now, () => this.step());
  }

  stop(): void {
    this.#writeKept();
    this.#isStopped = true;
    this.#letGoOfAll();
    this.#room.cancel();
  }

  async #read(): Promise<void> {
    if (this.#isReading) {
      this.#isReadAgain = true;
      return;
    }
    this.#isReading = true;
    try {
      do {
        this.#isReadAgain = false;
        if (this.#isStopped || this.#input.isBehind()) {
          return;
        }
        const number = await this.#input.cardOwed().catch(() => "unread" as const);
        if (!this.#isStopped) {
          this.#owedIs(number);
        }
      } while (this.#isReadAgain);
    } finally {
      this.#isReading = false;
    }
  }

  #owedIs(number: TalkNumber | undefined | "unread"): void {
    if (number === "unread") {
      this.#roundLater();
    } else if (number === undefined) {
      this.#clear();
      this.#gaps.reset();
    } else if (this.#noted !== undefined && sameCard(this.#noted, number)) {
      // noted as in every chat, and read as owed all the same: the note didn't take, and the next round tries again, not this moment
      this.#roundLater();
    } else {
      this.#for(number);
    }
  }

  /** The walk is for `number` from here on: a newer card than the one walked for begins it anew, from what was kept of it. */
  #for(number: TalkNumber): void {
    if (this.#number === undefined || !sameCard(this.#number, number)) {
      this.#letGoOfAll();
      this.#number = number;
      this.#gaps.reset();
      const kept = this.#keptFor(number);
      for (const account of kept?.done ?? []) {
        this.#done.add(account);
      }
      for (const { with: account, stand, at } of kept?.parked ?? []) {
        const parked = PARKED.find((each) => each === stand);
        if (parked !== undefined) {
          // a time to come, from a clock that was set back since, would keep it parked for as long
          this.#parked.set(account, { stand: parked, at: Math.min(at, Date.now()) });
        }
      }
    }
    this.#input.onOwed(number);
    this.step();
  }

  /** Nothing is owed: every chat held for it is let go of. */
  #clear(): void {
    this.#letGoOfAll();
    this.#number = undefined;
    this.#input.onOwed(undefined);
  }

  #letGoOfAll(): void {
    this.#round.cancel();
    this.#hold.cancel();
    this.#keepNext.cancel();
    this.#unkept = 0;
    this.#isRoundDue = false;
    for (const [account, { chat }] of [...this.#holding]) {
      this.#holding.delete(account);
      chat.close();
    }
    for (const each of [this.#done, this.#later, this.#parked, this.#queued]) {
      each.clear();
    }
    this.#queue = [];
    this.#seen = undefined;
  }

  /** The next round, at the next gap: none while one is set, so that what changes meanwhile doesn't put it off. */
  #roundLater(): void {
    if (!this.#isStopped && !this.#round.isSet) {
      this.#round.in(this.#gaps.next(), () => this.#nextRound());
    }
  }

  #nextRound(): void {
    if (this.#isStopped) {
      return;
    }
    if (this.#input.isBehind()) {
      this.#isRoundDue = true;
      return;
    }
    this.#noted = undefined;
    this.#queue.push(...this.#later);
    this.#later.clear();
    void this.#read();
  }

  #turn(): void {
    const number = this.#number;
    if (this.#isStopped || number === undefined || this.#input.isBehind()) {
      return;
    }
    const now = Date.now();
    this.#letGo(number, now);
    if (now < this.#pausedUntil) {
      // the own object said to wait: `#room` steps again once it is over
      return;
    }
    if (!this.#input.list.view.isRead) {
      // which chats the list holds is known once it was read since the start: it says so when it is
      return;
    }
    this.#takeRows();
    this.#openNext(now);
    if (this.#holding.size > 0) {
      const until = Math.min(...Array.from(this.#holding.values(), (held) => held.until));
      this.#hold.in(Math.max(0, until - now), () => this.step());
      return;
    }
    if (this.#queue.length > 0) {
      // the hour's opens are used up: `#room` steps again once there is room
      return;
    }
    if (this.#later.size > 0) {
      this.#hold.cancel();
      this.#roundLater();
      return;
    }
    if (this.#parked.size > 0) {
      const at = Math.min(...Array.from(this.#parked.values(), (parked) => parked.at));
      // never past a day: a longer timer than 2^31 ms fires at once
      this.#hold.in(Math.min(Math.max(0, at + PARK_MS - now), PARK_MS), () => this.step());
      return;
    }
    this.#hold.cancel();
    this.#writeKept();
    void this.#note(number);
  }

  /** Lets go of each chat held that has the card now, never can take it, waits for something to change, or was held long enough. */
  #letGo(number: TalkNumber, now: number): void {
    let isChanged = false;
    for (const [account, held] of [...this.#holding]) {
      const open = this.#input.openChat(account);
      const stand = open?.view.stand;
      if (open !== undefined && (open.isCardIn(number) || (stand !== undefined && NEVER.includes(stand)))) {
        this.#done.add(account);
      } else if (open !== undefined && stand !== undefined && PARKED.includes(stand)) {
        this.#parked.set(account, { stand, at: now });
      } else if (now >= held.until) {
        // with no chat open behind it, as while another device takes this one's place, it goes to the next round too
        this.#later.add(account);
      } else {
        continue;
      }
      this.#holding.delete(account);
      held.chat.close();
      isChanged = true;
    }
    if (this.#lookAtParked(number, now) || isChanged) {
      this.#keep();
    }
  }

  /** A parked chat that has the card by now, put in from a screen, is done; one parked for a day is opened again. Whether any changed. */
  #lookAtParked(number: TalkNumber, now: number): boolean {
    let isChanged = false;
    for (const [account, parked] of [...this.#parked]) {
      if (parked.at > now) {
        // the clock was set back since it was parked: its day counts from now
        this.#parked.set(account, { ...parked, at: now });
        isChanged = true;
      }
      if (this.#input.openChat(account)?.isCardIn(number) === true) {
        this.#parked.delete(account);
        this.#done.add(account);
        isChanged = true;
      } else if (now >= parked.at + PARK_MS) {
        this.#parked.delete(account);
        this.#queue.push(account);
        isChanged = true;
      }
    }
    return isChanged;
  }

  /** Takes in the list's rows it doesn't know yet, once for each view of it: a gone one is done, and the rest wait their turn. */
  #takeRows(): void {
    const { list } = this.#input;
    if (list.view === this.#seen) {
      return;
    }
    this.#seen = list.view;
    let isChanged = false;
    for (const row of list.all) {
      if (this.#queued.has(row.with)) {
        continue;
      }
      this.#queued.add(row.with);
      if (row.gone) {
        isChanged ||= !this.#done.has(row.with);
        this.#done.add(row.with);
      } else if (!this.#done.has(row.with) && !this.#parked.has(row.with)) {
        this.#queue.push(row.with);
      }
    }
    if (isChanged) {
      this.#keep();
    }
  }

  #openNext(now: number): void {
    this.#opened = this.#opened.filter((at) => at > now - HOUR_MS && at <= now);
    while (this.#holding.size < AT_ONCE) {
      const account = this.#queue.shift();
      if (account === undefined) {
        return;
      }
      if (this.#done.has(account) || this.#later.has(account) || this.#parked.has(account) || this.#holding.has(account)) {
        continue;
      }
      if (this.#opened.length >= OPENS_AN_HOUR) {
        this.#queue.unshift(account);
        this.#room.in(Math.max(0, (this.#opened[0] ?? now) + HOUR_MS - now), () => this.step());
        return;
      }
      this.#opened.push(now);
      const chat = this.#input.open(account);
      if (chat === undefined) {
        this.#done.add(account);
        continue;
      }
      this.#holding.set(account, { chat, until: now + HOLD_MS });
      this.#input.openChat(account)?.lookForCard();
    }
  }

  /** Every chat of the list has the card, or never can take it: it is owed no more. */
  async #note(number: TalkNumber): Promise<void> {
    if (this.#isNoting) {
      return;
    }
    this.#isNoting = true;
    const isNoted = await this.#input.cardInChats(number).then(
      () => true,
      () => false,
    );
    this.#isNoting = false;
    if (this.#isStopped || this.#number === undefined || !sameCard(this.#number, number)) {
      return;
    }
    if (this.#holding.size > 0 || this.#queue.length > 0 || this.#later.size > 0 || this.#parked.size > 0) {
      // the list grew meanwhile, or a chat was opened again: the walk goes on
      this.step();
      return;
    }
    if (!isNoted) {
      this.#roundLater();
      return;
    }
    this.#noted = number;
    this.#clear();
    // whether a newer card was noted meanwhile; the gaps begin again only once nothing is owed
    void this.#read();
  }

  #keptFor(number: TalkNumber): KeptCardWalk | undefined {
    try {
      const kept = this.#input.kept.cardWalk();
      return kept !== undefined && sameCard(kept.number, number) ? kept : undefined;
    } catch {
      // the store doesn't open just now: the walk opens the chats again, and those that have the card take nothing
      return;
    }
  }

  /** Something it got to changed: written now where the last write is a while ago, or enough changed, and otherwise a little later. */
  #keep(): void {
    this.#unkept += 1;
    const since = Date.now() - this.#keptAt;
    if (since >= KEEP_MS || since < 0 || this.#unkept >= MOST_UNKEPT) {
      this.#writeKept();
    } else if (!this.#keepNext.isSet) {
      this.#keepNext.in(KEEP_MS - since, () => this.#writeKept());
    }
  }

  /** Writes what it got to, where anything of it isn't written yet. */
  #writeKept(): void {
    const number = this.#number;
    this.#keepNext.cancel();
    if (number === undefined || this.#unkept === 0) {
      return;
    }
    this.#unkept = 0;
    this.#keptAt = Date.now();
    try {
      void this.#input.kept.keepCardWalk({
        number: { rotations: number.rotations, n: number.n },
        done: [...this.#done],
        parked: Array.from(this.#parked, ([account, { stand, at }]) => ({ with: account, stand, at })),
      });
    } catch {
      // not kept: the next start opens those chats again
    }
  }
}
