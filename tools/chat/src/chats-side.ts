// One of two people in their chat, on a scripted phone (docs/specs/chats/v1.md, rules 5 to 24): it asks for a pass, reads the log, the key sets, the messages and
// the removals, checks each as rule 21 has it, sends as rule 9 has it, and puts its person's card in. It is the harness's own small phone and not the app's client
// (apps/app/src/core/chats): it reads a chat whole, keeps it in memory, and a thing that doesn't check is a finding it names by its code. Every key operation is the
// crypto core's. What a refusal says in a line of the run is a code, a number or a count: never a word, an account or a pass.
import { createHash } from "node:crypto";
import type { ChatCard, ChatKeySet, ChatLog, ChatLogPlace, ChatRunPlace, KnownLine, Talk, TalkCardName } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ChatListRow, ChatNow, ChatPassGiven, ChatRow, ChatSetAsk, ChatTaken } from "@sylo/protocol/chat";
import { type ChatPhone, given, type OwnTurn, stored } from "./chats-phone.ts";
import type { ChatAnswer, ChatSendWire, ChatServer } from "./chats-server.ts";
import { PeopleError, type ScriptedPerson } from "./people.ts";
import type { Prove } from "./people-backend.ts";

const NOTHING = new Uint8Array(32);
/** A device asks for a new pass this long before the one it has ends. */
const PASS_EARLY_MS = 30_000;
/** The tries of one message, all under its one id: each after reading what the server said was missing. */
const TRIES = 6;
/** How long a device waits before it tries an entry again that the chat's object couldn't have borne out (rules 13 and 18). */
const ENTRY_AGAIN_MS = 10_500;
/** After one of these a device reads what it lacks and signs the same words again (rule 9). */
const READ_AGAIN: ReadonlySet<string> = new Set(["out_of_step", "old_card", "old_set", "not_due", "log_moved", "behind"]);

const bytes = (text: string): Uint8Array => decodeBase64url(text) ?? new Uint8Array();
const same = (one: Uint8Array, two: Uint8Array): boolean => one.length === two.length && one.every((byte, at) => byte === two[at]);
/** The hash of an envelope as it came, which holds the server to the one in the row. */
const sha256 = (data: Uint8Array): Uint8Array => new Uint8Array(createHash("sha256").update(data).digest());

interface CardNumber {
  readonly rotations: number;
  readonly n: number;
}

const older = (one: CardNumber, two: CardNumber): boolean => one.rotations < two.rotations || (one.rotations === two.rotations && one.n < two.n);

/** What stands in a message's place: its words, that it was taken back, or why its words aren't shown. */
export type Shown =
  | { readonly as: "words"; readonly words: string }
  | { readonly as: "taken_back" }
  | { readonly as: "refused"; readonly code: string }
  | { readonly as: "hidden" };

interface Held {
  readonly row: ChatRow;
  readonly run: Uint8Array;
  readonly hash: Uint8Array;
  shown: Shown;
}

/** A request of a chat's that was refused, by its code. */
export class ChatRefusedError extends PeopleError {
  readonly code: string;
  readonly retryMs: number | undefined;

  constructor(doing: string, refused: Refused) {
    const detail = refused.said.detail === undefined ? "" : `, ${refused.said.detail}`;
    super(`the edge refused ${doing}: ${refused.status === 0 ? refused.code : `HTTP ${refused.status} (${refused.code}${detail})`}`);
    this.code = refused.code;
    this.retryMs = refused.retryMs;
  }
}

type Refused = Extract<ChatAnswer<unknown>, { readonly ok: false }>;

/** Whether the object can take the same entry later: its person's own object hadn't told it the line yet. */
const isLate = ({ code, said }: Refused): boolean => code === "unavailable" || (code === "bad_entry" && said.detail === "wrong_line");

function taken<T>(answer: ChatAnswer<T>, doing: string): T {
  if (!answer.ok) {
    throw new ChatRefusedError(doing, answer);
  }
  return answer.value;
}

export interface SideInput {
  readonly phone: ChatPhone;
  readonly person: ScriptedPerson;
  readonly server: ChatServer;
  /** The other person's account. */
  readonly other: string;
  readonly pause?: (ms: number) => Promise<void>;
}

/** The other person as this phone knows them: their line from the first id its contact pin has, and their newest talk card that passed. */
interface Them {
  readonly line: KnownLine;
  readonly identity: Uint8Array;
  readonly talk?: Uint8Array;
}

/** A key set that opened: with which talk keys, and for whose cards. */
interface OpenSet {
  readonly talk: Talk;
  readonly to: ChatKeySet["to"];
}

/** A message that went in, and what the server answered to the tries before. */
export interface Sent extends ChatTaken {
  readonly id: string;
  readonly refused: readonly string[];
}

export class ChatSide {
  readonly phone: ChatPhone;
  readonly person: ScriptedPerson;
  readonly server: ChatServer;
  readonly other: string;
  readonly chat: string;
  readonly #pause: (ms: number) => Promise<void>;
  /** The newest send's body, as it went. */
  #body: ChatSendWire | undefined;
  #pass: ChatPassGiven | undefined;
  readonly #given: string[] = [];
  #log: ChatLog | null = null;
  readonly #rows: Held[] = [];
  readonly #sets = new Map<number, Uint8Array>();
  /** For each epoch whose set opened, the talk keys it opened with and the cards it is for; for one that didn't, the core's code. */
  readonly #opened = new Map<number, OpenSet | string>();
  readonly #unopened = new Set<number>();
  readonly #talks = new Map<string, Talk>();
  #own: KnownLine | undefined;
  #them: Them | undefined;
  /** The newest removal this phone went up to, by its number (rule 24). */
  #removed = 0;
  /** What stands in the chat as the last page said. */
  now: ChatNow | undefined;

  constructor(input: SideInput) {
    this.phone = input.phone;
    this.person = input.person;
    this.server = input.server;
    this.other = input.other;
    this.#pause = input.pause ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.chat = given(this.phone.crypto.directChat(bytes(this.me), bytes(this.other)), "the chat's name").chat;
  }

  get me(): string {
    return this.phone.device.accountId();
  }

  get user(): string {
    return this.person.user;
  }

  get prove(): Prove {
    return (request) => this.phone.device.prove(request, this.phone.now());
  }

  /** What stands in each message's place, first to last. */
  get shown(): readonly Shown[] {
    return this.#rows.map(({ shown }) => shown);
  }

  /** The words shown, first to last, each with whether this person wrote it. */
  get words(): readonly string[] {
    return this.#rows.flatMap(({ shown }) => (shown.as === "words" ? [shown.words] : []));
  }

  get rows(): readonly ChatRow[] {
    return this.#rows.map(({ row }) => row);
  }

  get newest(): ChatRunPlace {
    const last = this.#rows.at(-1);
    return last === undefined ? { seq: 0, run: NOTHING } : { seq: last.row.seq, run: last.run };
  }

  get log(): ChatLogPlace {
    return this.#log === null ? { n: 0, id: NOTHING } : { n: this.#log.n, id: this.#log.id };
  }

  /** The newest key set's epoch, 0 for none. */
  get epoch(): number {
    return Math.max(0, ...this.#sets.keys());
  }

  setOf(epoch: number): Uint8Array | undefined {
    return this.#sets.get(epoch);
  }

  /** The newest removal's number that this phone knows. */
  get removed(): number {
    return this.#removed;
  }

  // Passes.

  /** Asks its own object for a pass, whatever it has: the answer as it came. */
  async asksPass(): Promise<ChatAnswer<ChatPassGiven>> {
    const answer = await this.server.pass(this.prove, this.me, this.other);
    this.#pass = answer.ok ? answer.value : undefined;
    if (answer.ok) {
      this.#given.push(answer.value.pass);
    }
    return answer;
  }

  /** Every pass this phone was given, which no log or stored row may hold. */
  get given(): readonly string[] {
    return this.#given;
  }

  async pass(): Promise<ChatPassGiven> {
    if (this.#pass === undefined || this.#pass.until - PASS_EARLY_MS < this.phone.now()) {
      return taken(await this.asksPass(), `${this.user} a pass`);
    }
    return this.#pass;
  }

  /** The pass it has now, and none asked for. */
  get heldPass(): ChatPassGiven | undefined {
    return this.#pass;
  }

  /** One request under a pass, and once more under a new one when the server ended that. */
  async #under<T>(ask: (pass: string) => Promise<ChatAnswer<T>>): Promise<ChatAnswer<T>> {
    const answer = await ask((await this.pass()).pass);
    if (answer.ok || answer.code !== "no_pass") {
      return answer;
    }
    this.#pass = undefined;
    return await ask((await this.pass()).pass);
  }

  // The person's own list.

  /** The chat's row in this person's list, the newest page of it; undefined when there is none. */
  async row(): Promise<ChatListRow | undefined> {
    const { chats } = taken(await this.server.list(this.prove, this.me), `${this.user}'s list`);
    return chats.find(({ chat }) => chat === this.chat);
  }

  async set(change: ChatSetAsk): Promise<ChatListRow> {
    return taken(await this.server.set(this.prove, this.me, change), `a change of ${this.user}'s list`).row;
  }

  /** Tells its own object that the backend took a block, an unblock or a removal (rule 25), as the app does where the Sylo lives on a computer. */
  async nudges(): Promise<void> {
    taken(await this.server.fresh(this.prove, this.me), `${this.user}'s nudge`);
  }

  // What is known of the two lines (rule 21).

  /** The two people's lines and the other's newest talk card, read from the backend and checked. */
  async looksUp(): Promise<void> {
    const { device, crypto } = this.phone;
    const line = await this.phone.ownLine();
    this.#own = this.#known(this.me, line);
    const pin = this.person.state.contacts[this.other]?.pin;
    const pinned = pin === undefined ? undefined : given(crypto.decodeObject("contact-pin", bytes(pin)), "a contact's pin").object;
    const firstId = pinned?.first instanceof Uint8Array ? pinned.first : this.#them?.line.id;
    if (firstId === undefined) {
      throw new PeopleError(`${this.user} holds no pin of the other person`);
    }
    const record = await this.phone.backend.person(this.other);
    if (!record.ok && this.#them !== undefined) {
      // They aren't linked now: what was checked before still stands.
      return;
    }
    const served = stored(record, "the other person's record");
    const { identity } = given(device.checkPerson(bytes(this.other), served, firstId), "the other person's line");
    const [first, ...rest] = served.line;
    const contact = { contact: bytes(this.other), first: first ?? null, line: rest, pin: null, firstId };
    const held = this.#them?.talk ?? null;
    const talk = served.talk;
    if (talk !== undefined) {
      const checked = crypto.verifyTalkCard({ ...contact, held, card: talk });
      if (!checked.ok) {
        throw new PeopleError(`the other person's talk card doesn't pass: ${checked.code}`);
      }
    }
    this.#them = { line: this.#known(this.other, served.line), identity, ...(talk === undefined ? {} : { talk }) };
  }

  #known(account: string, line: readonly Uint8Array[]): KnownLine {
    const idOf = (statement: Uint8Array | undefined): Uint8Array => given(this.phone.device.statementId(statement ?? new Uint8Array()), "a line statement").id;
    return { account: bytes(account), id: idOf(line[0]), statement: { n: line.length - 1, id: idOf(line.at(-1)) }, line: [...line] };
  }

  get #lines(): readonly KnownLine[] {
    return [this.#own, this.#them?.line].filter((line) => line !== undefined);
  }

  /** The other person's newest talk card that passed, or undefined when they have none under the identity they have now. */
  get theirCard(): Uint8Array | undefined {
    return this.#them?.talk;
  }

  // The log.

  #cards(log: ChatLog | null, account: string): readonly ChatCard[] {
    const line = log?.accounts.find((each) => same(each.account, bytes(account)))?.lines.at(-1);
    return line === undefined || line.held === null ? [] : line.cards;
  }

  /** How many statements of the account's line the log has. */
  #carried(log: ChatLog | null, account: string): number {
    const line = log?.accounts.find((each) => same(each.account, bytes(account)))?.lines.at(-1);
    return (line?.ids.length ?? 0) / 32;
  }

  cardNumber(card: Uint8Array): CardNumber {
    const { rotations, n } = given(this.phone.crypto.decodeObject("talk-card", card), "a talk card").object;
    return { rotations: Number(rotations), n: Number(n) };
  }

  #cardOf(account: string, { rotations, n }: CardNumber): ChatCard | undefined {
    return this.#cards(this.#log, account).find(({ card }) => {
      const number = this.cardNumber(card);
      return number.rotations === rotations && number.n === n;
    });
  }

  /** The card of an account's that the checked log has last, by its number. */
  newestCard(account: string): (CardNumber & { readonly step: "own" | "brought" }) | undefined {
    const last = this.#cards(this.#log, account).at(-1);
    return last === undefined ? undefined : { ...this.cardNumber(last.card), step: last.step };
  }

  #checked(entries: readonly Uint8Array[], from: ChatLog | null): ChatLog {
    const checked = this.phone.crypto.verifyChatEntries({ chat: this.chat, entries, from, first: this.#lines });
    if (!checked.ok) {
      throw new PeopleError(`${this.user}'s phone doesn't take the chat's log: ${checked.code}`);
    }
    return checked.log;
  }

  /** The entries the chat lacks (rules 14, 18 and 19), each on the one before, and the log as it is with them. */
  #entriesDue(): { readonly entries: readonly Uint8Array[]; readonly log: ChatLog | null } {
    const { phone } = this;
    const { talk, card } = phone.talk;
    const entries: Uint8Array[] = [];
    let log = this.#log;
    const add = (brings: Uint8Array | null, about: string, cut: ChatRunPlace): void => {
      const line = (about === this.me ? this.#own : this.#them?.line)?.line ?? [];
      const other = brings === null ? this.#them?.line.id : undefined;
      const place = log === null ? { n: 0, id: NOTHING } : { n: log.n, id: log.id };
      const made = talk.makeCardEntries({
        ...{ chain: phone.device.chain, newest: card, chat: this.chat, log: place, brings, cut, at: phone.now() },
        line: line.slice(this.#carried(log, about)),
        ...(other === undefined ? {} : { other }),
      });
      const added = given(made, "a card entry").entries;
      log = this.#checked(added, log);
      entries.push(...added);
    };
    const mine = this.#cards(log, this.me).at(-1);
    if (mine === undefined || mine.step !== "own" || !same(mine.card, card)) {
      add(null, this.me, this.#ownCut(mine !== undefined && same(mine.card, card) ? mine.cut.seq : Number.POSITIVE_INFINITY));
    }
    const theirs = this.#cards(log, this.other).at(-1);
    const newest = this.#them?.talk;
    if (newest !== undefined && (theirs === undefined || older(this.cardNumber(theirs.card), this.cardNumber(newest)))) {
      add(newest, this.other, this.newest);
    }
    return { entries, log };
  }

  /** Where what this person signed under their earlier cards ends (rule 18), and never above a cut that the other side brought for this card. */
  #ownCut(cap: number): ChatRunPlace {
    const card = this.cardNumber(this.phone.talk.card);
    const last = this.#rows.findLast(({ row, shown }) => row.from === this.me && row.seq <= cap && older(row.card, card) && shown.as === "words");
    return last === undefined ? { seq: 0, run: NOTHING } : { seq: last.row.seq, run: last.run };
  }

  /** Puts in the entries the chat lacks, by themselves (rule 13): how many. After a lock-out this is how its person's new card gets in. */
  async putCards(): Promise<number> {
    await this.looksUp();
    for (let tried = 0; ; tried += 1) {
      await this.catchUp();
      const { entries } = this.#entriesDue();
      let refused: Refused | undefined;
      for (const entry of entries) {
        const answer = await this.#under((pass) => this.server.putEntries(pass, this.chat, [entry]));
        if (!answer.ok) {
          refused = answer;
          break;
        }
      }
      if (refused === undefined) {
        await this.catchUp();
        return entries.length;
      }
      if (tried + 1 === TRIES || !(READ_AGAIN.has(refused.code) || isLate(refused))) {
        throw new ChatRefusedError(`${this.user}'s card entry`, refused);
      }
      await this.#waits(refused);
    }
  }

  // Reading.

  /** Reads everything the chat has that this phone hasn't, and checks it. */
  async catchUp(): Promise<void> {
    if (this.#own === undefined || this.#them === undefined) {
      await this.looksUp();
    }
    const rows: ChatRow[] = [];
    for (;;) {
      const after = rows.at(-1)?.seq ?? this.newest.seq;
      const page = taken(await this.#under((pass) => this.server.messages(pass, this.chat, { after })), `${this.user} a page of messages`);
      this.now = page.now;
      rows.push(...page.messages);
      if (page.messages.length === 0 || page.now.newest.seq <= (rows.at(-1)?.seq ?? 0)) {
        break;
      }
    }
    await this.#readLog();
    await this.#readSets();
    for (const row of rows) {
      this.#take(row);
    }
    await this.#readRemovals();
    await this.#open();
  }

  async #readLog(): Promise<void> {
    let isLookedUp = false;
    for (;;) {
      const page = taken(await this.#under((pass) => this.server.log(pass, this.chat, this.log.n)), `${this.user} the log`);
      if (page.entries.length === 0) {
        return;
      }
      if (!isLookedUp) {
        // An entry may carry a statement past the one this phone knows: the backend has it too (rule 21).
        await this.looksUp();
        isLookedUp = true;
      }
      this.#log = this.#checked(page.entries.map(bytes), this.#log);
    }
  }

  async #readSets(): Promise<void> {
    for (;;) {
      const { sets } = taken(await this.#under((pass) => this.server.keys(pass, this.chat, this.epoch)), `${this.user} the key sets`);
      if (sets.length === 0) {
        return;
      }
      for (const { epoch, set, unopened } of sets) {
        this.#sets.set(epoch, bytes(set));
        if (unopened) {
          this.#unopened.add(epoch);
        }
      }
    }
  }

  /** Takes the next row on this phone's own chain of running hashes (rule 21, step 1). */
  #take(row: ChatRow): void {
    const { seq, run } = this.newest;
    if (row.seq !== seq + 1) {
      throw new PeopleError(`message ${row.seq} came after message ${seq}: the order has a hole or a repeat`);
    }
    const hash = row.envelope === undefined ? bytes(row.hash) : sha256(bytes(row.envelope));
    const after = given(this.phone.crypto.chatRun({ chat: this.chat, before: run, seq: row.seq, hash }), "a running hash").run;
    if (!same(hash, bytes(row.hash)) || !same(after, bytes(row.run))) {
      throw new PeopleError(`the running hash of message ${row.seq} doesn't go on from the one before`);
    }
    this.#rows.push({ row, run: after, hash, shown: { as: "refused", code: "unread" } });
  }

  async #readRemovals(): Promise<void> {
    for (;;) {
      if ((this.now?.removals.n ?? 0) <= this.#removed) {
        return;
      }
      const { removals } = taken(await this.#under((pass) => this.server.removals(pass, this.chat, this.#removed)), `${this.user} the removals`);
      const [first] = removals;
      if (first === undefined) {
        return;
      }
      for (const { n, seq, id, removal } of removals) {
        if (n !== this.#removed + 1) {
          throw new PeopleError(`removal ${n} came after removal ${this.#removed}`);
        }
        this.#removed = n;
        const held = this.#rows.find(({ row }) => row.seq === seq);
        if (held !== undefined && held.row.id === id && this.#takesBack(held.row.from, id, bytes(removal))) {
          held.shown = { as: "taken_back" };
        }
      }
    }
  }

  /** Whether a removal is its sender's own, by any card of theirs in the log (rule 24). */
  #takesBack(from: string, id: string, removal: Uint8Array): boolean {
    return this.#cards(this.#log, from).some(({ card }) => {
      const checked = this.phone.crypto.verifyChatRemoval({ removal, chat: this.chat, sender: bytes(from), card });
      return checked.ok && encodeBase64url(checked.id) === id;
    });
  }

  /** The talk keys a set was sealed to: this person's card that the set names, an older one too. */
  async #keysOf(epoch: number): Promise<OpenSet | string> {
    const found = this.#opened.get(epoch);
    if (found !== undefined) {
      return found;
    }
    const opened = await this.#opensSet(epoch);
    this.#opened.set(epoch, opened);
    return opened;
  }

  async #opensSet(epoch: number): Promise<OpenSet | string> {
    const { crypto } = this.phone;
    const set = this.#sets.get(epoch);
    if (set === undefined) {
      return "no_set";
    }
    const by = given(crypto.decodeObject("chat-keys", set), "a key set").object.by as unknown as TalkCardName;
    const maker = this.#cardOf(encodeBase64url(by.account), by);
    if (maker === undefined) {
      return "unknown_maker";
    }
    const checked = crypto.checkChatKeySet({ chat: this.chat, epoch, set, card: maker.card });
    if (!checked.ok) {
      return checked.code;
    }
    const mine = checked.set.to.find(({ account }) => same(account, bytes(this.me)));
    const talk = mine === undefined ? undefined : await this.#talkOf(mine);
    if (talk === undefined) {
      return "no_talk_keys";
    }
    const opened = talk.openKeySet({ chat: this.chat, epoch, set, card: maker.card });
    return opened.ok ? { talk, to: checked.set.to } : opened.code;
  }

  async #talkOf(number: CardNumber): Promise<Talk | undefined> {
    const newest = this.cardNumber(this.phone.talk.card);
    if (newest.rotations === number.rotations && newest.n === number.n) {
      return this.phone.talk.talk;
    }
    const name = `${number.rotations}/${number.n}`;
    const card = this.#cardOf(this.me, number)?.card;
    const talk = this.#talks.get(name) ?? (card === undefined ? undefined : await this.phone.talkOf(card));
    if (talk !== undefined) {
      this.#talks.set(name, talk);
    }
    return talk;
  }

  /** Judges every message again by the log as it is now (rule 21, steps 2 to 4): an entry that came in may hide what was shown. */
  async #open(): Promise<void> {
    for (const held of this.#rows) {
      if (held.shown.as !== "taken_back") {
        held.shown = await this.#judged(held);
      }
    }
  }

  async #judged({ row, run }: Held): Promise<Shown> {
    const refused = (code: string): Shown => ({ as: "refused", code });
    if (row.envelope === undefined) {
      return row.removal !== undefined && this.#takesBack(row.from, row.id, bytes(row.removal)) ? { as: "taken_back" } : refused("gone");
    }
    const card = this.#cardOf(row.from, row.card);
    if (card === undefined) {
      return refused("no_card");
    }
    const set = await this.#keysOf(row.epoch);
    if (typeof set === "string") {
      return refused(set);
    }
    const envelope = bytes(row.envelope);
    const opened = set.talk.openMessage({ chat: this.chat, epoch: row.epoch, from: bytes(row.from), id: bytes(row.id), envelope, card: card.card });
    if (!opened.ok) {
      return refused(opened.code);
    }
    const { message } = opened;
    if (message.log.n !== row.log) {
      return refused("another_log_number");
    }
    const seen = message.seen.seq === 0 ? NOTHING : this.#rows[message.seen.seq - 1]?.run;
    if (seen === undefined || !same(seen, message.seen.run)) {
      return refused("another_chat_seen");
    }
    const good = this.#cardGood(row, run);
    return good === undefined ? { as: "words", words: message.words } : refused(good);
  }

  /** The core's refusal of a message whose card wasn't its sender's any more, or undefined for one that is good. */
  #cardGood(row: ChatRow, run: Uint8Array): string | undefined {
    if (this.#log === null) {
      return "no_log";
    }
    const cuts = this.#cards(this.#log, row.from).flatMap((each) => (older(row.card, this.cardNumber(each.card)) ? [each.cut.seq] : []));
    const after = this.#rows.slice(row.seq, Math.max(row.seq, ...cuts)).map(({ hash }) => hash);
    const card = { account: bytes(row.from), rotations: row.card.rotations, n: row.card.n };
    const good = this.phone.crypto.chatCardGood({ log: this.#log, first: this.#lines, card, message: { seq: row.seq, run }, after });
    return good.ok ? undefined : good.code;
  }

  /** Leaves out what came while the two weren't linked, as the person's own list has it (rule 25). */
  hides(spans: ChatListRow["spans"]): void {
    for (const held of this.#rows) {
      if (spans.some(([from, to]) => held.row.seq > from && held.row.seq <= to)) {
        held.shown = { as: "hidden" };
      }
    }
  }

  // Sending.

  /** Sends words of the script's own. What a refusal says is missing is read, and the same words go again under the same id (rule 9). */
  async send(words: string): Promise<Sent> {
    const refused: string[] = [];
    let id: Uint8Array | null = null;
    for (let tried = 0; tried < TRIES; tried += 1) {
      const tries: { readonly id: Uint8Array; readonly answer: ChatAnswer<ChatTaken>; readonly took: () => void } = await this.#sendsOnce(words, id);
      id = tries.id;
      if (tries.answer.ok) {
        tries.took();
        return { ...tries.answer.value, id: encodeBase64url(id), refused };
      }
      refused.push(tries.answer.code);
      if (!(READ_AGAIN.has(tries.answer.code) || isLate(tries.answer))) {
        throw new ChatRefusedError(`a message of ${this.user}'s`, tries.answer);
      }
      await this.#waits(tries.answer);
      await this.looksUp();
      await this.catchUp();
    }
    throw new PeopleError(`a message of ${this.user}'s was refused ${TRIES} times: ${refused.join(", ")}`);
  }

  async #waits(refused: Refused): Promise<void> {
    if (isLate(refused)) {
      await this.#pause(ENTRY_AGAIN_MS);
    }
  }

  /** The newest send once more, byte for byte, as a device sends one whose answer it never got (rule 9, step 2). */
  async repeats(): Promise<ChatTaken> {
    const body = this.#body;
    if (body === undefined) {
      throw new PeopleError(`${this.user} sent nothing yet`);
    }
    return taken(await this.#under((pass) => this.server.send(pass, this.chat, body)), `a message of ${this.user}'s a second time`);
  }

  async #sendsOnce(
    words: string,
    id: Uint8Array | null,
  ): Promise<{ readonly id: Uint8Array; readonly answer: ChatAnswer<ChatTaken>; readonly took: () => void }> {
    const { phone, chat } = this;
    if (this.#them === undefined) {
      await this.catchUp();
    }
    const to = this.#them?.talk;
    if (to === undefined) {
      throw new PeopleError("the other person can't get messages yet: they have no talk card");
    }
    const { entries, log } = this.#entriesDue();
    if (log === null) {
      throw new PeopleError("the chat's log is empty");
    }
    const { talk, card } = phone.talk;
    const [number, theirs] = [this.cardNumber(card), this.cardNumber(to)];
    const [at, place] = [phone.now(), { n: log.n, id: log.id }];
    const newest = { chain: phone.device.chain, newest: card };
    let { epoch } = this;
    let set: Uint8Array | undefined;
    if (!(await this.#setIsGood(epoch, number, theirs))) {
      epoch += 1;
      set = given(talk.makeKeySet({ ...newest, chat, epoch, others: [to], log: place, at }), "a key set").set;
    }
    const last = this.#rows.findLast(({ row }) => row.from === this.me);
    const count = (last?.row.count ?? 0) + 1;
    const said = { chat, epoch, id, count, prev: last?.hash ?? NOTHING, words: phone.crypto.itemText(words), seen: this.newest, log: place, at };
    const sealed = given(talk.sealMessage({ ...newest, ...said }), "to seal a message");
    const { alert } = given(talk.makeAlert({ ...newest, chat, id: sealed.id, words: said.words, to, at }), "an alert");
    const body: ChatSendWire = {
      ...{ id: encodeBase64url(sealed.id), card: number, count, epoch, log: place.n },
      ...{ envelope: encodeBase64url(sealed.envelope), alert: encodeBase64url(alert) },
      ...(set === undefined ? {} : { set: encodeBase64url(set) }),
      ...(entries.length === 0 ? {} : { entries: entries.map(encodeBase64url) }),
    };
    this.#body = body;
    const answer = await this.#under((pass) => this.server.send(pass, chat, body));
    const took = (): void => {
      this.#log = log;
      if (set !== undefined) {
        this.#sets.set(epoch, set);
      }
      if (answer.ok && answer.value.seq === this.newest.seq + 1) {
        const { id: name, envelope } = body;
        const row = { ...answer.value, id: name, from: this.me, card: number, count, epoch, log: place.n, size: sealed.envelope.length, envelope };
        this.#take({ ...row, hash: encodeBase64url(sealed.hash) });
        const mine = this.#rows.at(-1);
        if (mine !== undefined) {
          mine.shown = { as: "words", words: said.words };
        }
      }
    };
    return { id: sealed.id, answer, took };
  }

  /** Whether the newest set may still be sealed with (rule 20): it opens, nobody said theirs didn't, and it is for the two newest cards. */
  async #setIsGood(epoch: number, mine: CardNumber, theirs: CardNumber): Promise<boolean> {
    const set = epoch === 0 || this.#unopened.has(epoch) ? "due" : await this.#keysOf(epoch);
    if (typeof set === "string") {
      return false;
    }
    const names = (account: string, { rotations, n }: CardNumber): boolean =>
      set.to.some((each) => same(each.account, bytes(account)) && each.rotations === rotations && each.n === n);
    return names(this.me, mine) && names(this.other, theirs);
  }

  /** What the chat's object says stands in this person's way now: `nothing`, or a state's name (rule 17). */
  async standing(): Promise<string> {
    return taken(await this.#under((pass) => this.server.messages(pass, this.chat, { limit: 1 })), `${this.user} a page of messages`).now.state ?? "nothing";
  }

  /** The members of an entry about this person, with where the log and the chat stand at this phone. */
  get #entryHere(): {
    readonly chat: string;
    readonly log: ChatLogPlace;
    readonly brings: null;
    readonly cut: ChatRunPlace;
    readonly other?: Uint8Array;
    readonly at: number;
  } {
    const other = this.#them?.line.id;
    return { chat: this.chat, log: this.log, brings: null, cut: this.newest, ...(other === undefined ? {} : { other }), at: this.phone.now() };
  }

  /** Puts in an entry about this person made by a locked-out phone of theirs that turned the account's key by itself (rule 13): the answer. Under `pass`, when one is given. */
  async putsAloneTurned({ chain, line, card, talk }: OwnTurn, pass?: string): Promise<ChatAnswer<unknown>> {
    const { entries } = given(
      talk.makeCardEntries({ chain, newest: card, line: line.slice(this.#carried(this.#log, this.me)), ...this.#entryHere }),
      "the entry of a turn of its own",
    );
    return pass === undefined
      ? await this.#under((mine) => this.server.putEntries(mine, this.chat, entries))
      : await this.server.putEntries(pass, this.chat, entries);
  }

  /**
   * What a phone that was locked out can still make with its old talk keys, put to the chat under this person's own pass, since it gets none itself: its card entry
   * once more, and a message in the newest epoch it has the keys of (rules 9 and 13). Gives the two answers.
   */
  async putsForOld(old: ChatPhone, epoch: number, words: string): Promise<{ readonly entry: ChatAnswer<unknown>; readonly message: ChatAnswer<unknown> }> {
    const { talk, card } = old.talk;
    const newest = { chain: old.device.chain, newest: card };
    const { chat, log, at } = this.#entryHere;
    const { entries } = given(talk.makeCardEntries({ ...newest, line: [], ...this.#entryHere }), "the old phone's card entry");
    const entry = await this.#under((pass) => this.server.putEntries(pass, chat, entries));
    const last = this.#rows.findLast(({ row }) => row.from === this.me);
    const count = (last?.row.count ?? 0) + 1;
    const said = { chat, epoch, id: null, count, prev: last?.hash ?? NOTHING, words: this.phone.crypto.itemText(words), seen: this.newest, log, at };
    const sealed = given(talk.sealMessage({ ...newest, ...said }), "the old phone's message");
    const to = this.#them?.talk ?? new Uint8Array();
    const { alert } = given(talk.makeAlert({ ...newest, chat, id: sealed.id, words: said.words, to, at }), "the old phone's alert");
    const body = { count, epoch, log: log.n, envelope: encodeBase64url(sealed.envelope), alert: encodeBase64url(alert) };
    const message = { id: encodeBase64url(sealed.id), card: this.cardNumber(card), ...body };
    return { entry, message: await this.#under((pass) => this.server.send(pass, chat, message)) };
  }

  /** What this phone's notification draws for an alert (rule 32), by the keys its app keeps for that: the name it knows the sender by and the first words. */
  draws(alert: Uint8Array): { readonly name: string; readonly words: string; readonly id: string } | { readonly code: string } {
    const { crypto, device, keys, talk } = this.phone;
    const them = this.#them;
    if (them?.talk === undefined) {
      return { code: "no_card" };
    }
    const person = { account: bytes(this.other), identity: them.identity, ...this.cardNumber(them.talk), name: this.person.nameOf(this.other) };
    const kept = talk.talk.sealAlertKeys({ chain: device.chain, newest: talk.card, alertPk: keys.chip.publicKey("alerts"), people: [person] });
    const { sealed } = given(kept, "the keys a phone keeps for its notifications");
    const { request, point } = given(crypto.requestAlert(sealed), "those keys");
    const opened = crypto.openAlert({ request, sealed, shared: keys.chip.agree("alerts", point), alert, now: this.phone.now() });
    return opened.ok ? { name: opened.name, words: opened.words, id: encodeBase64url(opened.id) } : { code: opened.code };
  }

  /** Takes back a message of this person's own (rule 24). */
  async takeBack(id: string): Promise<void> {
    const { talk, card } = this.phone.talk;
    const made = given(
      talk.makeRemoval({ chain: this.phone.device.chain, newest: card, chat: this.chat, id: bytes(id), at: this.phone.now() }),
      "to take a message back",
    );
    taken(await this.#under((pass) => this.server.putRemoval(pass, this.chat, made.removal)), `a removal of ${this.user}'s`);
  }
}
