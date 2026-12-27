// One group on this device (the chats spec, rules 38 to 51): its pass, its log checked step by step, its key sets held to the log, its messages from the
// person's newest invite on, its live socket, and the person's own steps (./group-acts.ts) and messages, each kept until the object took it or refused it for
// good. Everything it holds lies on the chats' sealed shelf, so a step or a message survives the app; a break anywhere is taken up where it stopped, and a
// request answered or not is sent again as it was, so nothing goes twice.
//
// The first request of a group being made is its `make`: nothing is read and no socket opens under a `make` pass before that is answered (rule 38).
import type { ChatGroup, ChatKeySet, ChatLog, KnownLine } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_PING, CHAT_PONG, MAX_MENTIONS } from "@sylo/protocol/chat";
import { type ChatGroupRowRead, type ChatPageRead, type GroupFrameRead, readGroupFrame } from "@sylo/protocol/chat-read";
import type { AppPresence } from "../app-presence.ts";
import { randomBytes } from "../platform/random.ts";
import { sha256 } from "../platform/sha256.ts";
import { nothing, sameBytes } from "./bytes.ts";
import type { ChatAnswer, ChatCalls, ChatRefusal, GroupCalls } from "./chat-calls.ts";
import type { GroupLine, GroupMemberView, GroupStand, OpenGroupView } from "./face.ts";
import { Gaps, Later } from "./gaps.ts";
import { CARD_FIRST, type GroupSigner, type InvitedContact, keptNames, makeSet, namedBefore, type StepFacts, signStep } from "./group-acts.ts";
import {
  type CheckedInvite,
  type GroupHead,
  type GroupMessage,
  type GroupPlace,
  type GroupStep,
  type KeptName,
  NEW_GROUP,
  type NewGroupStep,
} from "./group-kept.ts";
import {
  adminsOf,
  b64,
  carriedLine,
  checkGroupLog,
  type GroupCard,
  type GroupCore,
  groupAt,
  groupCards,
  isOpenInvite,
  type MemberEntry,
  membersIn,
  newestCardOf,
  standingIn,
} from "./group-log.ts";
import { type CheckedNote, compareBytes, goneFor, isSetDue, type KnownEpoch, missedFrom, setStand } from "./group-sets.ts";
import type { KeptChats, WaitingMessage } from "./kept-chats.ts";
import type { OpenTalk } from "./key-ring.ts";
import { LiveSocket, type OpenSocket } from "./live-socket.ts";
import type { MessageBody } from "./messages.ts";
import type { ChatPasses } from "./passes.ts";
import type { OwnCard } from "./sending.ts";
import type { TalkSecrets } from "./talk-secrets.ts";

/** The answers that say nothing was stored and the same request may go again: the object or the way to it is down for now. */
const AGAIN: readonly string[] = ["network", "unavailable", "slow_down", "no_device", "no_pass", "unauthenticated", "rate_limited"];
/** The answers after which a message is signed again under its id: the chat stored nothing, and moved on (rules 9 and 11). */
const SIGN_AGAIN: readonly string[] = ["old_set", "not_due", "out_of_step", "log_moved", "behind", "old_card", "bad_set"];
/** How many times a message or a step is signed anew at once; past it, only at growing gaps (as ./sending.ts's `MOST_SIGNED`). */
const MOST_SIGNED = 3;
/** What says a removal has nothing to take back any more (rule 24): the message isn't there, or isn't the person's. */
const NOTHING_TO_REMOVE: readonly string[] = ["unknown_message", "wrong_account"];
/** The answers after which a message waits, and goes by itself later (rules 16, 17 and 44). */
const MESSAGE_WAITS: readonly string[] = ["waiting", "card_needed", "paused"];
/** What a person's own object answers a `make` pass with when the person can't make a group now: the make's last word (rule 53). */
const MAKE_REFUSED: readonly string[] = ["no_contact", "too_many_groups", "too_many_chats", "full_device_required"];
/** A page of messages or sets read at once; the object gives at most 100 (rule 12). */
const PAGE = 100;
/** The most pages of the log or of sets read in one go: a group's log is long only after years. */
const MOST_PAGES = 200;

/** What one group is given. */
export interface OpenGroupInput {
  readonly core: GroupCore;
  readonly chat: string;
  readonly me: Uint8Array;
  readonly place: GroupPlace;
  readonly kept: Pick<KeptChats, "waiting" | "keepWaiting" | "removing" | "keepRemoving">;
  readonly calls: Pick<ChatCalls, "messages" | "log" | "keys" | "live" | "remove" | "removals">;
  readonly group: GroupCalls;
  readonly passes: ChatPasses;
  readonly secrets: Pick<TalkSecrets, "open" | "read">;
  /** The lines this device bears out of the accounts given, its own among them (rule 49); undefined while its own can't be read. */
  readonly lines: (accounts: readonly Uint8Array[], logged: readonly (readonly Uint8Array[])[]) => Promise<readonly KnownLine[] | undefined>;
  /** The account's own line as its chain bears it out, whole. */
  readonly ownLine: () => readonly Uint8Array[];
  readonly ownCard: (fresh?: boolean) => Promise<OwnCard | undefined>;
  /** A contact to invite (rule 40), read afresh. */
  readonly contact: (account: Uint8Array) => Promise<InvitedContact | "none" | undefined>;
  readonly open: OpenSocket;
  readonly presence: Pick<AppPresence, "isAway" | "isHidden" | "subscribe">;
  /** The group's row in the list, where it has one. */
  readonly row: () => ChatGroupRowRead | undefined;
  readonly onRead: (seq: number) => void;
  /** Chats are closed where this device asks (rule 4). */
  readonly onClosed: () => void;
  /** Something changed that the list shows: the name, a step, the last line. */
  readonly onChange?: () => void;
  /** Whom the person blocked, as base64url ids: their messages are kept and marked, for the screen to fold (rule 51). */
  readonly blocked?: () => ReadonlySet<string>;
  /** Reads the lines of these accounts again from the backend, for a log whose line went stale (rule 21). Given contacts alone. */
  readonly readLines?: (accounts: readonly Uint8Array[]) => Promise<void>;
  /** Whether the person has this account as a contact, by a pin this device keeps: only a contact's record is ever read (rule 48). */
  readonly isContact?: (account: Uint8Array) => Promise<boolean>;
}

type Refused = ChatRefusal;

const asBytes = (text: string | undefined): Uint8Array | undefined => (text === undefined ? undefined : decodeBase64url(text));
const isMine = (from: Uint8Array, me: Uint8Array): boolean => sameBytes(from, me);
const keyOf = (id: Uint8Array): string => b64(id);

/** The alert's body and the part of one receiver, as the core made a whole alert of the two (the crypto objects spec, rule 382). */
function split(core: GroupCore, alert: Uint8Array): { readonly part: Uint8Array; readonly body: Uint8Array } | undefined {
  const read = core.decodeCbor?.(alert, alert.length);
  const value = read?.ok === true ? read.value : undefined;
  if (typeof value !== "object" || value === null || value instanceof Uint8Array || Array.isArray(value)) {
    return;
  }
  const { part, body } = value as Record<string, unknown>;
  return part instanceof Uint8Array && body instanceof Uint8Array ? { part, body } : undefined;
}

/** A set as the object holds it, what the core read of it, and the talk record that opened it in this run: a restart reads them again. */
interface HeldSet {
  readonly bytes: Uint8Array;
  readonly set?: ChatKeySet;
  talk?: OpenTalk;
  /** It didn't hold to the log, or its signer may not make one: nothing of it is used. */
  readonly bad?: boolean;
}

/** Puts what is known of an epoch in place of what was, an epoch opened once staying opened. */
function putEpoch(epochs: KnownEpoch[], known: KnownEpoch): void {
  const at = epochs.findIndex((each) => each.epoch === known.epoch);
  if (at === -1) {
    epochs.push(known);
  } else {
    epochs[at] = { ...known, opens: known.opens || epochs[at]?.opens === true };
  }
}

/** What the object said, or this device found, that it hasn't read since. */
interface Lacks {
  log: boolean;
  sets: boolean;
  messages: boolean;
  notes: boolean;
  removals?: boolean;
}

export class OpenGroup {
  readonly #input: OpenGroupInput;
  readonly #listeners = new Set<() => void>();
  readonly #live: LiveSocket<GroupFrameRead>;
  readonly #gaps = new Gaps();
  readonly #next = new Later();
  #head: GroupHead;
  #entries: readonly Uint8Array[];
  #members: readonly MemberEntry[] = [];
  #cards: readonly GroupCard[] = [];
  /** Each epoch's set as the object holds it, and the talk record that opened it in this run: a restart reads them again. */
  readonly #sets = new Map<number, HeldSet>();
  #view: OpenGroupView | undefined;
  #stand: GroupStand = "checking";
  #isOffline: boolean = false;
  #isRunning: boolean = false;
  #isAgain: boolean = false;
  #isClosed: boolean = false;
  /** What the socket said that wasn't read yet. */
  #lacks: Lacks = { log: true, sets: true, messages: true, notes: false };
  #unsubscribe: (() => void) | undefined;

  constructor(input: OpenGroupInput) {
    this.#input = input;
    this.#head = input.place.head() ?? NEW_GROUP;
    this.#entries = input.place.entries();
    this.#derive();
    this.#live = new LiveSocket<GroupFrameRead>({
      ask: async () => {
        const pass = await input.passes.get();
        return pass.ok ? { ok: true, value: input.calls.live(pass.value.pass) } : pass;
      },
      open: input.open,
      presence: input.presence,
      ping: CHAT_PING,
      pong: CHAT_PONG,
      read: readGroupFrame,
      onFrame: (frame) => this.#frame(frame),
      onOpen: () => {
        this.#lacks = { log: true, sets: true, messages: true, notes: this.#lacks.notes };
        this.#work();
      },
      onDown: (why, code) => {
        if (code === "not_available") {
          this.#stand = "closed";
          input.onClosed();
        }
        if (why === "refused") {
          this.#isOffline = code === "network";
          this.#tell();
        }
      },
    });
  }

  // What a screen sees.

  get view(): OpenGroupView {
    this.#view ??= this.#look();
    return this.#view;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The object's clock now, as this device works it out (rule 39). */
  get now(): number {
    return Date.now() + this.#head.offset;
  }

  get head(): GroupHead {
    return this.#head;
  }

  get group(): ChatGroup | undefined {
    return this.#head.log?.group;
  }

  /** Starts reading and keeps the socket open while the app is in front. A group still being made reads nothing until its `make` was answered. */
  start(): void {
    this.#unsubscribe ??= this.#input.presence.subscribe((event) => {
      if (event === "back") {
        this.run();
      }
    });
    if (!this.#isMaking()) {
      this.#live.start();
    }
    this.run();
  }

  close(): void {
    this.#isClosed = true;
    this.#live.stop();
    this.#next.cancel();
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
  }

  // The person's own acts.

  /** Keeps a step, and sends it as soon as it may go: it outlives the app, and goes once. False when it couldn't be kept. */
  act(step: NewGroupStep): string | undefined {
    const id = b64(randomBytes(12));
    const steps = [...this.#input.place.steps(), { ...step, id } as GroupStep];
    if (!this.#input.place.keepSteps(steps)) {
      return;
    }
    this.#tell();
    this.#work();
    return id;
  }

  /** What came of a step: `done` once the object took it, `failed` with its last word, or `waits` when it hasn't settled within `ms`. */
  settled(id: string, ms: number): Promise<"done" | "failed" | "waits"> {
    const outcome = (): "done" | "failed" | undefined => {
      const step = this.#input.place.steps().find((each) => each.id === id);
      if (step === undefined) {
        return "done";
      }
      return step.failed === undefined ? undefined : "failed";
    };
    return this.#until(outcome, ms, "waits");
  }

  /** Reads everything again, and resolves once that run ended: true when the group was read, false after `ms` or when it couldn't be. */
  async refresh(ms: number): Promise<boolean> {
    const ended = new Promise<boolean>((resolve) => {
      this.#ran.push(() => resolve(true));
    });
    this.run();
    const timer = new Promise<boolean>((resolve) => {
      setTimeout(() => resolve(false), ms);
    });
    return (await Promise.race([ended, timer])) && this.view.stand !== "checking" && !this.#isOffline;
  }

  #isReReading: boolean = false;
  /** When a stale line may be read again: once at once in a stale spell, then at growing gaps, so frames that come meanwhile read nothing. */
  readonly #lineGaps = new Gaps();
  #nextLineRead = 0;

  /**
   * Reads again the lines of the group's people who are the person's contacts, and of nobody else: a read of anyone else's record would tell the backend whom
   * the person shares a group with (rule 48). False when nothing was read, or it isn't time yet.
   */
  async #readContactLines(accounts: readonly Uint8Array[]): Promise<boolean> {
    const { readLines, isContact } = this.#input;
    if (readLines === undefined || isContact === undefined || Date.now() < this.#nextLineRead) {
      return false;
    }
    this.#nextLineRead = Date.now() + this.#lineGaps.next();
    const contacts: Uint8Array[] = [];
    for (const account of accounts.filter((each) => !isMine(each, this.#input.me))) {
      if (await isContact(account)) {
        contacts.push(account);
      }
    }
    if (contacts.length === 0) {
      return false;
    }
    await readLines(contacts);
    return true;
  }

  /** The epochs whose sets somebody said didn't open for them. */
  readonly #unopenedSets = new Set<number>();

  /** What waits for the run under way to end. */
  readonly #ran: (() => void)[] = [];

  /** Resolves once the group was read (its stand is no longer `checking`, and an invite's box opened), or after `ms` with false. */
  wasRead(ms: number): Promise<boolean> {
    return this.#until(
      () => (this.view.stand !== "checking" && (this.view.stand !== "invited" || this.#head.invite !== undefined) ? true : undefined),
      ms,
      false,
    );
  }

  #until<T>(outcome: () => T | undefined, ms: number, otherwise: T): Promise<T> {
    const now = outcome();
    if (now !== undefined) {
      return Promise.resolve(now);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        stop();
        resolve(otherwise);
      }, ms);
      const stop = this.subscribe(() => {
        const settled = outcome();
        if (settled !== undefined) {
          clearTimeout(timer);
          stop();
          resolve(settled);
        }
      });
    });
  }

  /** Something outside the group changed what is drawn (whom the person blocked): the view is worked out again. */
  touch(): void {
    this.#tell();
  }

  /** Keeps what a check of the person's invite found (rule 41), beside the rest of the group's head. */
  keepChecked(checked: CheckedInvite): void {
    this.#keep({ checked });
  }

  /** Lets go of a step that failed. */
  dismiss(id: string): void {
    this.#input.place.keepSteps(this.#input.place.steps().filter((step) => step.id !== id || step.failed === undefined));
    this.#tell();
  }

  /** Keeps a message with the accounts it mentions, members but the person, and sends it (rule 50). False when it took nothing. */
  send(words: string, mentions: readonly string[] = [], reply?: Uint8Array): boolean {
    // whom it mentions is held to the members when it is sealed: the log may have moved by then
    const named = [...new Set(mentions)].flatMap((account) => {
      const bytes = asBytes(account);
      return bytes?.length === 32 && !isMine(bytes, this.#input.me) ? [bytes] : [];
    });
    if (words.trim() === "" || named.length > MAX_MENTIONS || this.view.sendsNot === "closed" || this.view.sendsNot === "out") {
      return false;
    }
    const waiting: WaitingMessage = {
      id: randomBytes(16),
      words,
      at: Date.now(),
      with: this.#input.chat,
      ...(reply === undefined ? {} : { reply }),
      ...(named.length === 0 ? {} : { mentions: named.toSorted(compareBytes) }),
    };
    if (!this.#input.kept.keepWaiting(this.#input.chat, [...this.#input.kept.waiting(this.#input.chat), waiting])) {
      return false;
    }
    // a message is sealed by the log as it stands: it is read first
    this.#lacks.log = true;
    this.#tell();
    this.#work();
    return true;
  }

  /**
   * Takes back a message of the person's own for everyone (rule 24): one the group has goes by a signed removal, kept until the object took it; one that
   * hasn't gone never will. False for a key that is no message of the person's here.
   */
  remove(key: string): boolean {
    const { kept, chat } = this.#input;
    const waiting = kept.waiting(chat);
    const unsent = waiting.find((each) => keyOf(each.id) === key && each.taken === undefined);
    if (unsent !== undefined) {
      return kept.keepWaiting(
        chat,
        waiting.filter((each) => each !== unsent),
      );
    }
    const own = this.#lines().find((line) => line.key === key && line.mine && line.shown.as !== "removed");
    const id = own === undefined ? undefined : asBytes(key);
    if (id === undefined || kept.removing(chat).some((each) => sameBytes(each.id, id))) {
      return false;
    }
    if (!kept.keepRemoving(chat, [...kept.removing(chat), { id, with: chat }])) {
      return false;
    }
    this.#tell();
    this.#work();
    return true;
  }

  /** The person read up to `seq`; their other devices follow (rule 30; in a group the count is 0). */
  read(seq: number): void {
    this.#input.onRead(seq);
  }

  // The work, one run at a time.

  /** Reads everything again and sends what waits: the app came to the front, or something said the group changed. */
  run(): void {
    this.#lacks = { log: true, sets: true, messages: true, notes: this.#lacks.notes };
    this.#work();
  }

  /** Reads what is owed and sends what waits; a run asked for while one goes is run after it. */
  #work(): void {
    if (this.#isRunning) {
      this.#isAgain = true;
      return;
    }
    this.#isRunning = true;
    void this.#runs().finally(() => {
      this.#isRunning = false;
    });
  }

  async #runs(): Promise<void> {
    do {
      this.#isAgain = false;
      let again: number | undefined;
      try {
        again = await this.#once();
      } catch {
        // the store didn't take a write, or a page wasn't of the spec's form: it is all tried again
        again = this.#gaps.next();
      }
      if (again !== undefined && !this.#isClosed) {
        this.#next.in(again, () => this.#work());
      }
    } while (this.#isAgain && !this.#isClosed);
    this.#tell();
    for (const ran of this.#ran.splice(0)) {
      ran();
    }
  }

  /** One pass over everything: undefined when nothing is left to do, or how long to wait before the next. */
  async #once(): Promise<number | undefined> {
    if (this.#isMaking()) {
      // the `make` first: nothing else is asked under its pass before its answer (rule 38)
      const made = await this.#steps();
      if (made !== undefined || this.#isMaking()) {
        return made;
      }
    }
    if (this.#head.log === null && this.#input.place.steps()[0]?.kind === "make") {
      // a make that failed for good left no group: there is nothing to read
      this.#live.stop();
      return;
    }
    const pass = await this.#input.passes.get();
    if (!pass.ok) {
      return this.#refusedPass(pass);
    }
    if (this.#stand === "out") {
      // a pass again: the person is invited or a member once more
      this.#stand = "checking";
      this.#live.start();
    }
    this.#isOffline = false;
    const read = await this.#read(pass.value.pass);
    if (read !== undefined) {
      return read;
    }
    const stepped = await this.#steps();
    const sent = await this.#drain(pass.value.pass, pass.value.can);
    const removed = await this.#drainRemovals(pass.value.pass);
    await this.#sayUnopened(pass.value.pass);
    const again = stepped ?? sent ?? removed;
    // the gaps begin again only once nothing waits: a refusal answered again and again goes ever more seldom
    if (again === undefined) {
      this.#gaps.reset();
    }
    return again;
  }

  #refusedPass(refused: Refused): number | undefined {
    if (refused.code === "not_available") {
      this.#stand = "closed";
      this.#input.onClosed();
      return;
    }
    if (refused.code === "not_found") {
      // the person isn't invited or a member any more: what was read stays
      this.#stand = "out";
      this.#live.stop();
      return;
    }
    this.#isOffline = refused.code === "network";
    return this.#gaps.next(refused.waitMs);
  }

  #isMaking(): boolean {
    return this.#head.log === null && this.#input.place.steps()[0]?.kind === "make" && this.#input.place.steps()[0]?.failed === undefined;
  }

  // Reading.

  async #read(pass: string): Promise<number | undefined> {
    if (this.#lacks.log) {
      const log = await this.#readLog(pass);
      if (log !== undefined) {
        return log;
      }
    }
    const standing = standingIn(this.group, this.#input.me, this.now);
    if (standing === "invited") {
      await this.#openInvite();
      return;
    }
    if (standing === undefined) {
      return;
    }
    // a member's: the sets, the notes and the messages (rule 38)
    if (this.#lacks.sets || this.#sets.size === 0) {
      const sets = await this.#readSets(pass);
      if (sets !== undefined) {
        return sets;
      }
    }
    if (this.#lacks.notes || this.#needsNotes()) {
      await this.#readNotes(pass);
    }
    if (this.#lacks.messages) {
      const read = await this.#readMessages(pass);
      if (read !== undefined) {
        return read;
      }
    }
    return this.#lacks.removals === true ? await this.#readRemovals(pass) : undefined;
  }

  /** The removals after the newest this device got to, each taking back a message held here once its signature passes (rule 24). */
  async #readRemovals(pass: string): Promise<number | undefined> {
    for (let page = 0; page < MOST_PAGES; page += 1) {
      const answer = await this.#input.calls.removals(pass, this.#head.removals ?? 0);
      if (!answer.ok) {
        return this.#refusedRead(answer, pass);
      }
      for (const removed of answer.value.removals) {
        this.#takeRemoval(removed.seq, removed.removal);
        this.#keep({ removals: Math.max(this.#head.removals ?? 0, removed.n) });
      }
      if (answer.value.removals.length === 0) {
        break;
      }
    }
    this.#lacks.removals = false;
    return;
  }

  /** A removal of a message held here: from the person's newest invite on alone, and only one its sender signed. A later message comes with its removal. */
  #takeRemoval(seq: number, removal: string): void {
    if (seq <= (this.#head.floor ?? 0) || seq > this.#head.newest.seq) {
      return;
    }
    const page = Math.floor((seq - 1) / PAGE);
    const held = this.#input.place.messages(page) ?? [];
    const message = held.find((each) => each.seq === seq);
    if (message === undefined || message.body.kind === "removed" || !this.#removedBy(message.from, message.id, removal)) {
      return;
    }
    const { mentions: _mentions, ...rest } = message;
    if (
      !this.#input.place.keepMessages(
        page,
        held.map((each) => (each.seq === seq ? { ...rest, body: { kind: "removed" as const } } : each)),
      )
    ) {
      throw new Error("the store didn't take a removal");
    }
  }

  async #readLog(pass: string): Promise<number | undefined> {
    const got: Uint8Array[] = [];
    for (let page = 0; page < MOST_PAGES; page += 1) {
      const answer = await this.#input.calls.log(pass, this.#entries.length + got.length);
      if (!answer.ok) {
        return this.#refusedRead(answer, pass);
      }
      const entries = answer.value.entries.map((entry) => asBytes(entry) ?? new Uint8Array());
      got.push(...entries);
      if (entries.length === 0 || this.#entries.length + got.length >= answer.value.newest.n) {
        break;
      }
    }
    await this.#take(got);
    this.#lacks.log = false;
    return;
  }

  /** Checks entries the log gave after those held, keeps those that pass, and how the log stands past them. */
  async #take(entries: readonly Uint8Array[]): Promise<void> {
    if (entries.length === 0 && this.#head.log !== null && this.#first !== undefined) {
      return;
    }
    const all = [...this.#entries, ...entries];
    const accounts = this.#accountsIn(all);
    const lines = await this.#input.lines(accounts, [carriedLine(this.#input.core, all, this.#input.me)]);
    if (lines === undefined) {
      return;
    }
    this.#first = lines;
    if (entries.length === 0 && this.#head.log !== null) {
      this.#reopen();
      return;
    }
    const checked = checkGroupLog(this.#input.core, this.#input.chat, this.#head.log, entries, lines, this.#head.ages);
    if (checked.stand === "stale" && !this.#isReReading && (await this.#readContactLines(accounts))) {
      // a contact's line moved on past what this device bears out: it read their line again, as a direct chat does, and checks once more (rule 21)
      this.#isReReading = true;
      this.#first = undefined;
      await this.#take(entries);
      this.#isReReading = false;
      return;
    }
    if (checked.stand !== "stale") {
      this.#lineGaps.reset();
      this.#nextLineRead = 0;
    }
    const taken = entries.slice(0, checked.taken);
    if (taken.length > 0 && !this.#input.place.addEntries(this.#entries.length, taken)) {
      throw new Error("the store didn't take the log");
    }
    this.#entries = [...this.#entries, ...taken];
    // what was found broken stays so, whatever a later check of the log says: only reading the group anew clears it
    this.#keep({ log: checked.log, stand: this.#head.broken === true ? "broken" : checked.stand, ages: checked.ages });
  }

  /** Every account an entry names, so that each contact's line is given to the check. */
  #accountsIn(entries: readonly Uint8Array[]): readonly Uint8Array[] {
    const seen = new Map<string, Uint8Array>();
    for (const entry of entries) {
      const member = membersIn(this.#input.core, [entry])[0];
      const card = member === undefined ? this.#input.core.decodeObject("chat-card", entry) : undefined;
      const of = member?.of ?? (card?.ok === true && card.object.of instanceof Uint8Array ? card.object.of : undefined);
      if (of !== undefined) {
        seen.set(b64(of), of);
      }
    }
    return [...seen.values()];
  }

  async #readSets(pass: string): Promise<number | undefined> {
    for (let page = 0; page < MOST_PAGES; page += 1) {
      // from the newest set held, again: whether somebody said it didn't open is on its row (rule 11)
      const newest = Math.max(0, ...this.#sets.keys());
      const answer = await this.#input.calls.keys(pass, { after: page === 0 ? Math.max(0, newest - 1) : newest, limit: PAGE });
      if (!answer.ok) {
        return this.#refusedRead(answer, pass);
      }
      for (const row of answer.value.sets) {
        this.#takeSetRow(row);
      }
      if (answer.value.sets.length === 0) {
        break;
      }
    }
    await this.#openSets();
    this.#openOwnNames();
    this.#reopen();
    this.#lacks.sets = false;
    return;
  }

  /** One set as the object holds it: kept to open, and one epoch served twice with two sets is a group that doesn't add up (rule 23). */
  #takeSetRow(row: { readonly epoch: number; readonly set: string; readonly unopened: boolean }): void {
    const bytes = asBytes(row.set);
    const held = this.#sets.get(row.epoch);
    if (bytes !== undefined && held === undefined) {
      this.#sets.set(row.epoch, { bytes });
    } else if (bytes !== undefined && held !== undefined && !sameBytes(held.bytes, bytes)) {
      this.#keep({ stand: "broken", broken: true });
    }
    if (row.unopened) {
      this.#unopenedSets.add(row.epoch);
      // a set somebody said didn't open for them: what its `missed` handed on may not have reached anyone, so it counts as handed to nobody
      this.#keep({ lacked: true, epochs: this.#head.epochs.map((each) => (each.epoch === row.epoch ? { ...each, handed: [] } : each)) });
    }
  }

  /**
   * The names members gave themselves in their own entries since the names held (rule 48): a `name` under the epoch it names, a `join` under its invite's join key,
   * each opened with the secret of that epoch where this device holds it, and held to the entry's hash by the core.
   */
  #openOwnNames(): void {
    const names = [...this.#head.names];
    let isChanged = false;
    for (const entry of this.#members) {
      const kept = names.findIndex((each) => sameBytes(each.account, entry.of));
      const name = (names[kept]?.n ?? 0) >= entry.n ? undefined : this.#ownNameIn(entry);
      if (name !== undefined) {
        names.splice(kept === -1 ? names.length : kept, kept === -1 ? 0 : 1, name);
        isChanged = true;
      }
    }
    if (isChanged) {
      this.#keep({ names });
    }
  }

  /** The name a `make`, `join` or `name` gives, opened by the secret it is sealed under where this device holds it. */
  #ownNameIn(entry: MemberEntry): KeptName | undefined {
    if (entry.self === undefined || entry.me === undefined) {
      return;
    }
    const invite =
      entry.kind === "join" ? this.#members.findLast((each) => each.kind === "invite" && sameBytes(each.of, entry.of) && each.n < entry.n) : undefined;
    const epochs: Partial<Record<MemberEntry["kind"], number | undefined>> = { make: 1, name: entry.epoch, join: invite?.epoch };
    const epoch = epochs[entry.kind];
    const talk = epoch === undefined ? undefined : this.#sets.get(epoch)?.talk;
    if (epoch === undefined || talk?.group === undefined) {
      return;
    }
    const opened = talk.group.openMemberName({
      ...{ chat: this.#input.chat, account: entry.of, n: entry.n, sealed: entry.self, me: entry.me, epoch },
      ...(invite === undefined ? {} : { invite: invite.n }),
    });
    return opened.ok ? { account: entry.of, name: opened.name, salt: opened.salt, n: entry.n } : undefined;
  }

  /** Tries again each message held that didn't open, now that more sets are here (rule 22). */
  #reopen(): void {
    const { place } = this.#input;
    const first = Math.floor(Math.max(0, this.#head.floor ?? 0) / PAGE);
    for (let page = first; page <= Math.floor((this.#head.newest.seq - 1) / PAGE); page += 1) {
      const held = place.messages(page) ?? [];
      let isChanged = false;
      const after = held.map((message) => {
        if (message.body.kind !== "closed") {
          return message;
        }
        const body = this.#bodyOf(message.from, message.id, message, message.body.envelope);
        isChanged ||= body.kind !== "closed";
        const mentions = body.kind === "opened" ? this.#mentionsOf(message.id) : undefined;
        return { ...message, body, ...(mentions === undefined ? {} : { mentions }) };
      });
      if (isChanged && !place.keepMessages(page, after)) {
        throw new Error("the store didn't take a message");
      }
    }
  }

  /** Checks and opens each set not opened in this run, oldest first, so that what one hands on is held to the sets before it (rule 386). */
  async #openSets(): Promise<void> {
    await this.#input.secrets.read();
    const epochs: KnownEpoch[] = [...this.#head.epochs];
    for (const [epoch, held] of [...this.#sets].toSorted(([one], [two]) => one - two)) {
      const known = held.talk === undefined && held.bad !== true ? this.#openSet(epoch, held, epochs) : undefined;
      if (known !== undefined) {
        putEpoch(epochs, known);
      }
    }
    this.#keep({ epochs: epochs.toSorted((one, two) => one.epoch - two.epoch) });
  }

  /** One set checked by the core and held to the log, and opened by the record of this account's card in its `to`: what this device knows of its epoch. */
  #openSet(epoch: number, held: HeldSet, epochs: KnownEpoch[]): KnownEpoch | undefined {
    const read = this.#input.core.decodeObject("chat-keys", held.bytes);
    const by = read.ok ? (read.object.by as { account?: unknown; rotations?: unknown; n?: unknown }) : undefined;
    const maker = by?.account instanceof Uint8Array ? this.#cardOf(by.account, Number(by.rotations), Number(by.n)) : undefined;
    if (maker === undefined) {
      return;
    }
    const checked = this.#input.core.checkChatKeySet({ chat: this.#input.chat, epoch, set: held.bytes, card: maker.card });
    if (!checked.ok) {
      this.#keep({ stand: "broken", broken: true });
      this.#sets.set(epoch, { ...held, bad: true });
      return;
    }
    const { set } = checked;
    const facts = { group: groupAt(this.#head.ages, this.#head.log, set.log.n), marks: this.#head.marks, notes: this.#head.notes, cards: this.#cards, epochs };
    const stand = setStand(set, facts);
    if (stand === "waits") {
      // an earlier set it hands on isn't known yet: tried again once it is
      return;
    }
    if (stand === "bad") {
      // a set this device can't hold to the log, or from a signer who may not make one: nothing of it is opened or sealed under, for good (rule 23)
      this.#keep({ stand: "broken", broken: true });
      this.#sets.set(epoch, { ...held, set, bad: true });
      return;
    }
    const mineTo = set.to.find((each) => isMine(each.account, this.#input.me));
    const mine = mineTo === undefined ? undefined : this.#cardOf(this.#input.me, mineTo.rotations, mineTo.n);
    const talk = mine === undefined ? undefined : this.#talkFor(mine);
    const checks = epochs.filter((each) => each.epoch < epoch).map((each) => ({ epoch: each.epoch, check: each.check }));
    const opened = talk?.group?.openGroupKeySet({ chat: this.#input.chat, epoch, set: held.bytes, card: maker.card, checks });
    if (talk !== undefined && opened?.ok === true) {
      held.talk = talk;
      this.#handedOn(set, talk, epochs, facts.group);
      this.#openNames(talk, epoch, held.bytes, maker.card, set);
    }
    this.#sets.set(epoch, { ...held, set });
    // a set somebody said didn't open for them hands on nothing that counts
    const handed = this.#unopenedSets.has(epoch) ? [] : (set.missed ?? []).map(({ account, epoch: of }) => `${b64(account)}:${of}`);
    return { epoch, log: set.log.n, to: set.to.map(({ account }) => b64(account)), check: set.check, opens: held.talk !== undefined, handed };
  }

  /** The epochs a set hands this account in `missed` count as opened, by the record that opened the set. */
  #handedOn(set: ChatKeySet, talk: OpenTalk, epochs: KnownEpoch[], group: ChatGroup | undefined): void {
    // nothing before the person's own newest invite counts, whatever a set hands on (rule 45)
    const from = group === undefined ? undefined : missedFrom(group, this.#input.me);
    const mine = (set.missed ?? []).filter((each) => isMine(each.account, this.#input.me));
    for (const missed of mine.filter((each) => from !== undefined && (epochs.find((known) => known.epoch === each.epoch)?.log ?? -1) >= from)) {
      const earlier = this.#sets.get(missed.epoch);
      if (earlier !== undefined) {
        earlier.talk ??= talk;
      }
      const known = epochs.find((each) => each.epoch === missed.epoch);
      if (known !== undefined) {
        putEpoch(epochs, { ...known, opens: true });
      }
    }
  }

  /** The names a set carries, each held to its hash in the log at the entry it names (rule 48). A name a newer entry replaced stays the newer one. */
  #openNames(talk: OpenTalk, epoch: number, set: Uint8Array, card: Uint8Array, said: ChatKeySet): void {
    const group = groupAt(this.#head.ages, this.#head.log, said.log.n);
    if (group === undefined || talk.group === undefined) {
      return;
    }
    const people = group.members.map((member) => ({ account: member.account, name: member.name }));
    const opened = talk.group.openGroupName({ chat: this.#input.chat, epoch, set, card, named: group.named, people });
    if ("code" in opened) {
      return;
    }
    const name = this.#head.name === undefined || this.#head.name.n <= opened.n ? { name: opened.name, salt: opened.salt, n: opened.n } : this.#head.name;
    const names = [...this.#head.names];
    for (const person of opened.people) {
      const at = names.findIndex((each) => sameBytes(each.account, person.account));
      if (at === -1) {
        names.push(person);
      } else if ((names[at]?.n ?? 0) <= person.n) {
        names[at] = person;
      }
    }
    this.#keep({ name, names });
  }

  /** The talk record whose keys are those of a card of the account's own in the log. */
  #talkFor(card: GroupCard): OpenTalk | undefined {
    const read = this.#input.core.decodeObject("talk-card", card.card);
    const pk = read.ok ? read.object.pk : undefined;
    return this.#input.secrets.open.find(
      ({ keys }) => keys.rotations === card.rotations && keys.n === card.n && pk instanceof Uint8Array && sameBytes(keys.pk, pk),
    );
  }

  #cardOf(account: Uint8Array, rotations: number, n: number): GroupCard | undefined {
    return this.#cards.find((card) => sameBytes(card.account, account) && card.rotations === rotations && card.n === n);
  }

  /** The person's own newest invite, its box opened by the record of the card the log holds of them (rule 41). */
  async #openInvite(): Promise<void> {
    const invite = this.group?.invited.find((each) => isMine(each.account, this.#input.me));
    if (invite === undefined || this.#head.invite?.n === invite.invite) {
      return;
    }
    const entry = this.#members.find((each) => each.n === invite.invite);
    const named = namedBefore(this.#members, invite.invite);
    const card = newestCardOf(this.#cards, this.#input.me);
    await this.#input.secrets.read();
    const talk = card === undefined ? undefined : this.#talkFor(card);
    if (entry?.box === undefined || named?.named === undefined || talk?.group === undefined) {
      return;
    }
    const opened = talk.group.openInvite({ chat: this.#input.chat, invite: invite.invite, box: entry.box, named: { n: named.n, hash: named.named } });
    const name = "code" in opened ? undefined : { name: opened.name, salt: opened.salt, n: opened.n };
    this.#keep({
      invite: { n: invite.invite, by: invite.by, at: invite.at, ...(name === undefined ? {} : { name }) },
      ...(name === undefined ? {} : { name }),
    });
  }

  /** Whether a set leaves out someone this device has no checked note of, or someone is to be left out: the notes are read (rule 44). */
  #needsNotes(): boolean {
    const newest = this.#newestSet();
    return (newest?.out ?? []).some(({ account }) => !this.#head.notes.some((note) => note.account === b64(account)));
  }

  async #readNotes(pass: string): Promise<void> {
    const answer = await this.#input.group.notes(pass);
    if (!answer.ok) {
      return;
    }
    const notes: CheckedNote[] = [];
    for (const { account, statements } of answer.value.notes) {
      const contact = asBytes(account);
      const said = statements.map((each) => asBytes(each) ?? new Uint8Array());
      const note = contact === undefined ? undefined : this.#checkNote(contact, said);
      if (note !== undefined) {
        notes.push(note);
      }
    }
    // a note a newer card overtook leaves nobody out any more (rule 44's second note)
    this.#keep({ notes });
    this.#lacks.notes = false;
  }

  /** A line note, held to the account's line as its card entries in the log carry it from statement 0 (rule 44, step 4). */
  #checkNote(account: Uint8Array, statements: readonly Uint8Array[]): CheckedNote | undefined {
    const verify = this.#input.core.verifyPerson;
    const carried = carriedLine(this.#input.core, this.#entries, account);
    const person = this.#head.log?.accounts.find((each) => sameBytes(each.account, account));
    const first = person?.lines.at(-1)?.ids.slice(0, 32);
    const [zero, ...line] = carried;
    if (verify === undefined || zero === undefined || first === undefined || statements.length === 0) {
      return;
    }
    const walked = verify.call(this.#input.core, { contact: account, first: zero, line: [...line, ...statements], pin: null, firstId: first, handoffs: true });
    const card = newestCardOf(this.#cards, account);
    if (!walked.ok || walked.moved || walked.rotations <= (card?.rotations ?? 0)) {
      return;
    }
    return { account: b64(account), n: walked.n, id: walked.line, rotations: walked.rotations };
  }

  async #readMessages(pass: string): Promise<number | undefined> {
    for (let page = 0; page < MOST_PAGES; page += 1) {
      const isFirst = this.#head.floor === undefined;
      // from the person's newest invite on, oldest first: the object serves nothing at or before it, so the first page asks after 0 (rule 42)
      const answer = await this.#input.calls.messages(pass, { after: isFirst ? 0 : this.#head.newest.seq, limit: PAGE });
      if (!answer.ok) {
        return this.#refusedRead(answer, pass);
      }
      const { messages, now } = answer.value;
      if (!this.#takePage(messages, now, isFirst)) {
        return this.#gaps.next();
      }
      // a page is cut at its bytes too: only an empty one, or the newest reached, ends the read
      if (messages.length === 0 || this.#head.newest.seq >= now.newest.seq) {
        break;
      }
    }
    this.#lacks.messages = false;
    this.#settleWaiting();
    // a message whose card's end wasn't here yet is told now
    this.#reopen();
    return;
  }

  /** A page of messages, with where the group stands: false where one doesn't follow, and is read again. */
  #takePage(messages: ChatPageRead["messages"], now: ChatPageRead["now"], isFirst: boolean): boolean {
    this.#keep({ marks: this.#withMarks(now.marks ?? []), closed: now.closed || this.#head.closed });
    this.#lacks.removals ||= now.removals.n !== (this.#head.removals ?? 0);
    if (isFirst) {
      // a member's first page begins after their newest invite: the chain begins at the first message served (rule 49)
      const floor = messages[0] === undefined ? now.newest.seq : messages[0].seq - 1;
      this.#keep({ floor, newest: { seq: floor, run: nothing() } });
    }
    return messages.every((row) => this.#takeRow(row));
  }

  /** Takes the next message on the chain, checked: false for one that doesn't follow, which is read again. */
  #takeRow(row: ChatPageRead["messages"][number]): boolean {
    const held = this.#head.newest;
    if (row.seq <= held.seq) {
      return true;
    }
    const read = rowBytes(row);
    if (read === undefined || row.seq !== held.seq + 1 || !this.#follows(row.seq, read)) {
      return false;
    }
    const { hash, run, from, id, envelope } = read;
    const body = this.#bodyOf(from, id, { ...row, run }, envelope);
    const mentions = body.kind === "opened" ? this.#mentionsOf(id) : undefined;
    const message: GroupMessage = {
      ...{ seq: row.seq, run, id, at: row.at, hash, from, card: row.card, count: row.count, epoch: row.epoch, log: row.log, body },
      ...(mentions === undefined ? {} : { mentions }),
    };
    const page = Math.floor((row.seq - 1) / PAGE);
    const kept = (this.#input.place.messages(page) ?? []).filter((each) => each.seq !== row.seq);
    if (!this.#input.place.keepMessages(page, [...kept, message])) {
      throw new Error("the store didn't take a message");
    }
    const isOwn = isMine(from, this.#input.me) && body.kind === "opened";
    this.#keep({ newest: { seq: row.seq, run }, ...(isOwn ? { sent: { count: row.count, hash }, lastOwn: { seq: row.seq, run } } : {}) });
    return true;
  }

  /** Whether a row's envelope is the one its hash names, and its running hash the one after the message before it; the chain's first is taken as it is. */
  #follows(seq: number, { hash, run, envelope }: NonNullable<ReturnType<typeof rowBytes>>): boolean {
    const held = this.#head.newest;
    if (envelope !== undefined && !sameBytes(sha256(envelope), hash)) {
      return false;
    }
    if (held.seq === (this.#head.floor ?? 0) && sameBytes(held.run, nothing())) {
      return true;
    }
    const worked = this.#input.core.chatRun({ chat: this.#input.chat, before: held.run, seq, hash });
    if (!worked.ok || !sameBytes(worked.run, run)) {
      this.#keep({ stand: "broken" });
      return false;
    }
    return true;
  }

  readonly #opened = new Map<string, readonly Uint8Array[]>();
  /** Every line this device knows of the group's people, as the last check of the log was given them: what a message's card is asked against (rule 21). */
  #first: readonly KnownLine[] | undefined;

  #mentionsOf(id: Uint8Array): readonly Uint8Array[] | undefined {
    return this.#opened.get(keyOf(id));
  }

  /** What a message is: opened and counted only from someone who was a member at the entry it names, under a set whose `to` has them (rule 49). */
  #bodyOf(
    from: Uint8Array,
    id: Uint8Array,
    row: Pick<GroupMessage, "seq" | "run" | "card" | "epoch" | "log"> & { readonly removal?: string | Uint8Array },
    envelope: Uint8Array | undefined,
  ): MessageBody {
    if (row.removal !== undefined) {
      // taken back only by a removal signed by a card of its sender's in the log (rule 24); one that doesn't pass takes nothing away
      return this.#removedBy(from, id, row.removal) ? { kind: "removed" } : { kind: "failed", over: false };
    }
    if (envelope === undefined) {
      return { kind: "gone" };
    }
    if (this.#head.log === null || row.log > this.#head.log.n) {
      // it names an entry this device's checked log doesn't have yet: tried again once it does
      return { kind: "closed", envelope, shut: false };
    }
    if (!this.#counts(from, row)) {
      return { kind: "failed", over: false };
    }
    const talk = this.#sets.get(row.epoch)?.talk;
    const card = this.#cardOf(from, row.card.rotations, row.card.n);
    return talk === undefined || card === undefined ? { kind: "closed", envelope, shut: false } : this.#opens(talk, card, id, row, envelope);
  }

  /** A message opened by the record that holds its epoch, held to its row, and counted only while its card was its sender's (rules 21 and 49). */
  #opens(talk: OpenTalk, card: GroupCard, id: Uint8Array, row: Pick<GroupMessage, "seq" | "run" | "epoch" | "log">, envelope: Uint8Array): MessageBody {
    const from = card.account;
    const opened = talk.openMessage({ chat: this.#input.chat, epoch: row.epoch, from, id, envelope, card: card.card });
    if (!opened.ok) {
      return opened.code === "unknown_critical_extension" ? { kind: "unknown", envelope } : { kind: "failed", over: true };
    }
    const { message, signed } = opened;
    // the entry it was signed after is the one this device's checked log has at that number, and no other (rule 21)
    const entry = this.#entries[message.log.n - 1];
    if (message.log.n !== row.log || !sameBytes(message.from, from) || entry === undefined || !sameBytes(this.#idOf(entry), message.log.id)) {
      return { kind: "failed", over: true };
    }
    const good = this.#cardGood(card, row);
    if (good !== "good") {
      // a card that wasn't its sender's any more when it signed counts for nothing; one that can't be told yet is tried again
      return good === "later" ? { kind: "closed", envelope, shut: false } : { kind: "failed", over: false };
    }
    this.#opened.set(keyOf(id), message.mentions ?? []);
    const { words, reply, at: said, count, prev, seen } = message;
    return { kind: "opened", words, said, count, prev, seen, ...(reply === undefined ? {} : { reply }), ...(signed === undefined ? {} : { signed }) };
  }

  /**
   * Whether a message was signed while its card was its sender's (rule 21, `chat_card_good`), by the log and every line this device knows: the cuts of the
   * sender's later cards on lines borne out say where what this one signed ends. `later` while those messages aren't held here yet.
   */
  #cardGood(card: GroupCard, place: Pick<GroupMessage, "seq" | "run">): "good" | "later" | "void" {
    const log = this.#head.log;
    const first = this.#first;
    if (log === null || first === undefined) {
      return "later";
    }
    const later = this.#cards.filter((each) => sameBytes(each.account, card.account) && each.held !== null && isNewerCard(each, card));
    const furthest = Math.max(0, ...later.map(({ cut }) => cut.seq));
    const after = furthest > place.seq ? this.#hashes(place.seq + 1, furthest) : [];
    if (after === undefined) {
      return "later";
    }
    const name = { account: card.account, rotations: card.rotations, n: card.n };
    const answer = this.#input.core.chatCardGood({ log, first: [...first], card: name, message: { seq: place.seq, run: place.run }, after: [...after] });
    return answer.ok ? "good" : "void";
  }

  /** The SHA-256 of each envelope from `from` to `to`, all held here; undefined where one isn't. */
  #hashes(from: number, to: number): readonly Uint8Array[] | undefined {
    const hashes: Uint8Array[] = [];
    for (let seq = from; seq <= to; seq += 1) {
      const held = this.#input.place.messages(Math.floor((seq - 1) / PAGE))?.find((each) => each.seq === seq);
      if (held === undefined) {
        return;
      }
      hashes.push(held.hash);
    }
    return hashes;
  }

  /** Whether a removal of the message `id` is signed by a card of its sender's in the log (rule 24). */
  #removedBy(from: Uint8Array, id: Uint8Array, removal: string | Uint8Array): boolean {
    const bytes = typeof removal === "string" ? asBytes(removal) : removal;
    return (
      bytes !== undefined &&
      this.#cards.some((card) => {
        if (!sameBytes(card.account, from)) {
          return false;
        }
        const checked = this.#input.core.verifyChatRemoval({ removal: bytes, chat: this.#input.chat, sender: from, card: card.card });
        return checked.ok && sameBytes(checked.id, id);
      })
    );
  }

  /** Whether its sender was a member at the entry it names, and in the `to` of its epoch's set, as far as this device can say yet. */
  #counts(from: Uint8Array, row: { readonly epoch: number; readonly log: number }): boolean {
    // never under a set that didn't hold; and only from someone the log has as a member at the entry the message names. An entry older than the points kept
    // (a long group read on one phone) is held to who is in now instead, as no older point is here to say otherwise
    if (this.#sets.get(row.epoch)?.bad === true) {
      return false;
    }
    const atEntry = groupAt(this.#head.ages, this.#head.log, row.log) ?? this.#head.log?.group;
    const known = this.#head.epochs.find((each) => each.epoch === row.epoch);
    const isMember = atEntry?.members.some((member) => sameBytes(member.account, from)) === true;
    return isMember && (known === undefined || known.to.includes(b64(from)));
  }

  #refusedRead(refused: Refused, pass: string): number | undefined {
    if (refused.code === "no_pass" || refused.code === "not_member") {
      // a pass that ended, or an invited one whose person joined since: a new one reads the rest (rule 38)
      this.#input.passes.drop(pass);
      return 0;
    }
    if (refused.code === "not_available") {
      this.#stand = "closed";
      this.#input.onClosed();
      return;
    }
    this.#isOffline = refused.code === "network";
    return this.#gaps.next(refused.waitMs);
  }

  // The steps.

  /** Sends the first step that waits, then the next; undefined when none waits, or how long to wait. */
  async #steps(): Promise<number | undefined> {
    for (let turns = 0; turns < 20; turns += 1) {
      const step = this.#input.place.steps().find((each) => each.failed === undefined);
      if (step === undefined) {
        return;
      }
      const done = await this.#step(step);
      const failed = this.#input.place.steps().find((each) => each.id === step.id)?.failed !== undefined;
      // a step that failed for good lets the next go: one waiting on it is told so
      if (done !== "done" && !failed) {
        return done;
      }
    }
    return 0;
  }

  async #step(step: GroupStep): Promise<"done" | number | undefined> {
    const signed = step.signed ?? (await this.#sign(step));
    if (signed === undefined || typeof signed === "number") {
      return signed;
    }
    const pass = await this.#input.passes.get();
    if (!pass.ok && step.kind === "make" && MAKE_REFUSED.includes(pass.code)) {
      // the person can't make a group now: restricted, without the terms, at home, or past 50 groups (rules 6 and 52)
      this.#putStep({ ...withoutSigned(step), failed: pass.code });
      return;
    }
    if (!pass.ok) {
      return this.#refusedPass(pass);
    }
    const answer = await this.#input.group.enter(pass.value.pass, signed.entries, signed.set);
    if (answer.ok) {
      return this.#stepTaken(step, signed);
    }
    return await this.#stepRefused(step, signed, answer, pass.value.pass);
  }

  /** Signs a step at the log's newest entry, and keeps it signed before it goes. */
  async #sign(step: GroupStep): Promise<GroupStep["signed"] | number | undefined> {
    const facts = await this.#facts(step);
    if (facts === undefined) {
      return this.#gaps.next();
    }
    const outcome = signStep(step, facts, carriedLine(this.#input.core, this.#entries, this.#input.me));
    if ("none" in outcome) {
      this.#input.place.keepSteps(this.#input.place.steps().filter((each) => each.id !== step.id));
      return 0;
    }
    if ("waits" in outcome && outcome.waits === CARD_FIRST) {
      const steps = this.#input.place.steps();
      const at = steps.findIndex((each) => each.id === step.id);
      const failedCard = steps.slice(0, at).find((each) => each.kind === "card" && each.failed !== undefined);
      if (failedCard !== undefined) {
        // the card it waits for won't go: neither will the join, with the same word
        this.#putStep({ ...step, failed: failedCard.failed as string });
        return;
      }
      if (!steps.slice(0, at).some((each) => each.kind === "card" && each.failed === undefined)) {
        this.#input.place.keepSteps([...steps.slice(0, at), { id: b64(randomBytes(12)), kind: "card" }, ...steps.slice(at)]);
      }
      return 0;
    }
    if ("failed" in outcome) {
      this.#putStep({ ...step, failed: OpenGroup.failedAs(step, outcome.failed) });
      return;
    }
    if ("waits" in outcome) {
      return this.#gaps.next();
    }
    this.#putStep({ ...step, signed: outcome.signed });
    return outcome.signed;
  }

  async #facts(step: GroupStep): Promise<StepFacts | undefined> {
    if (step.kind !== "make" && (this.#head.log === null || this.#head.stand !== "whole")) {
      return;
    }
    const own = await this.#input.ownCard();
    await this.#input.secrets.read();
    const talk = own === undefined ? undefined : this.#input.secrets.open.find(({ keys }) => keys.rotations === own.keys.rotations && keys.n === own.keys.n);
    if (own === undefined || talk?.group === undefined) {
      return;
    }
    const signer: GroupSigner = { talk: { makeCardEntries: (input) => talk.makeCardEntries(input), ...talk.group }, newest: own.card };
    this.#sealer = { talk, card: own.card };
    const contact = step.kind === "invite" ? await this.#input.contact(step.account) : undefined;
    return {
      core: this.#input.core,
      chat: this.#input.chat,
      me: this.#input.me,
      head: this.#head,
      entries: this.#entries,
      members: this.#members,
      cards: this.#cards,
      at: this.now,
      ownLine: this.#input.ownLine(),
      signer,
      sets: { marks: this.#head.marks, notes: this.#head.notes, cards: this.#cards, epochs: this.#head.epochs },
      ...(contact === undefined ? {} : { contact }),
    };
  }

  async #stepTaken(step: GroupStep, signed: NonNullable<GroupStep["signed"]>): Promise<"done"> {
    this.#keep(keptNames(this.#head, this.#input.me, signed));
    this.#input.place.keepSteps(this.#input.place.steps().filter((each) => each.id !== step.id));
    this.#lacks = { log: true, sets: true, messages: this.#lacks.messages, notes: this.#lacks.notes };
    if (step.kind === "make") {
      // the log is the make's now: what follows reads it
      this.#live.start();
    }
    const pass = await this.#input.passes.get();
    if (pass.ok) {
      await this.#readLog(pass.value.pass);
    }
    if (step.kind === "join") {
      // the join's pass was an invited one: a new one reads the rest (rule 38)
      this.#input.passes.drop(pass.ok ? pass.value.pass : "");
      this.#live.renew();
    }
    this.#input.onChange?.();
    return "done";
  }

  async #stepRefused(step: GroupStep, signed: NonNullable<GroupStep["signed"]>, refused: Refused, pass: string): Promise<"done" | number | undefined> {
    if (AGAIN.includes(refused.code)) {
      this.#againLater(refused, pass);
      return this.#gaps.next(refused.waitMs);
    }
    if (refused.code === "log_moved" || refused.detail === "old_set" || refused.code === "old_set") {
      return await this.#movedOn(step, signed, refused);
    }
    if (refused.code === "bad_entry" && refused.detail === "wrong_time" && refused.said?.at !== undefined) {
      // signed once more by the object's clock, and only once (rule 39)
      this.#keep({ offset: refused.said.at - Date.now() });
      if (step.timed !== true) {
        this.#putStep({ ...withoutSigned(step), timed: true });
        return 0;
      }
    }
    if (refused.code === "not_available") {
      this.#stand = "closed";
      this.#input.onClosed();
    }
    this.#putStep({ ...withoutSigned(step), failed: refused.detail ?? refused.code });
    return;
  }

  /** Someone wrote first, or the step went and its answer was lost: the log says which. Signed anew past a few times only at growing gaps. */
  async #movedOn(step: GroupStep, signed: NonNullable<GroupStep["signed"]>, refused: Refused): Promise<"done" | number> {
    const current = await this.#input.passes.get();
    if (current.ok) {
      await this.#readLog(current.value.pass);
      await this.#readSets(current.value.pass);
    }
    if (this.#entries.some((entry) => sameBytes(this.#idOf(entry), signed.first))) {
      return await this.#stepTaken(step, signed);
    }
    const signs = (step.signs ?? 0) + 1;
    this.#putStep({ ...withoutSigned(step), signs });
    return signs > MOST_SIGNED ? this.#gaps.next(refused.waitMs) : 0;
  }

  /** A step's last word as the screens are told it. */
  static failedAs(step: GroupStep, code: string): string {
    // a join whose invite's key is held with a card that signs nothing any more: the person needs a new invite
    return step.kind === "join" && code === "wrong_recipient" ? "invite_again" : code;
  }

  #idOf(entry: Uint8Array): Uint8Array {
    const member = membersIn(this.#input.core, [entry])[0];
    if (member !== undefined) {
      return member.id;
    }
    const card = this.#input.core.decodeObject("chat-card", entry);
    return card.ok ? card.id : nothing();
  }

  #putStep(step: GroupStep): void {
    const steps = this.#input.place.steps().map((each) => (each.id === step.id ? step : each));
    if (!this.#input.place.keepSteps(steps)) {
      throw new Error("the store didn't take a step");
    }
    this.#tell();
  }

  // Sending.

  /** Sends the messages that wait, in order, each as it was sealed until the object answers. */
  async #drain(pass: string, can: "send" | "read"): Promise<number | undefined> {
    const { kept, chat } = this.#input;
    const first = kept.waiting(chat).find((each) => each.taken === undefined && each.failed === undefined);
    if (first === undefined) {
      return;
    }
    const { sendsNot } = this.view;
    if (sendsNot === "closed" || sendsNot === "out") {
      return this.#failWaiting(first, sendsNot);
    }
    const sealed = can === "send" && sendsNot === undefined ? (first.sealed ?? (await this.#seal(first))) : undefined;
    if (sealed === undefined) {
      return this.#gaps.next();
    }
    const answer = await this.#input.group.send(pass, {
      ...{ id: first.id, card: sealed.card, count: sealed.count, epoch: sealed.epoch, log: sealed.log, envelope: sealed.envelope },
      alert: { body: sealed.alert, parts: sealed.parts ?? [] },
      ...(sealed.mentions === undefined ? {} : { mentions: sealed.mentions }),
      ...(sealed.set === undefined ? {} : { set: sealed.set }),
    });
    if (answer.ok) {
      this.#keep({ sent: { count: sealed.count, hash: sealed.hash }, offset: answer.value.at - Date.now() });
      this.#replaceWaiting({ ...first, sealed, taken: answer.value.seq });
      this.#lacks.messages = true;
      this.#lacks.sets ||= sealed.set !== undefined;
      return 0;
    }
    return this.#sendRefused(first, answer, pass);
  }

  #sendRefused(first: WaitingMessage, refused: Refused, pass: string): number | undefined {
    if (refused.code === "out_of_step") {
      const said = this.#saidOf(refused);
      if (said === undefined) {
        // where the person's messages stand isn't said in a form to go on from: the same request goes again later, and nothing is signed anew
        return this.#gaps.next(refused.waitMs);
      }
      // a new device learns its person's count and newest hash from the object: the message is signed again after them
      this.#keep({ sent: said });
    }
    if (SIGN_AGAIN.includes(refused.code)) {
      this.#lacks = { log: true, sets: true, messages: true, notes: this.#lacks.notes };
      const signs = (first.signs ?? 0) + 1;
      this.#replaceWaiting({ ...unsealed(first), signs });
      return signs > MOST_SIGNED ? this.#gaps.next(refused.waitMs) : 0;
    }
    if (MESSAGE_WAITS.includes(refused.code) || AGAIN.includes(refused.code)) {
      this.#againLater(refused, pass);
      return this.#gaps.next(refused.waitMs);
    }
    return this.#failWaiting(first, refused.code);
  }

  /** Where the person's own messages stand as an `out_of_step` says it: a count never below the one known here, and a hash of 32 bytes; none otherwise. */
  #saidOf(refused: Refused): { readonly count: number; readonly hash: Uint8Array } | undefined {
    const { count, hash } = refused.said ?? {};
    const bytes = hash === undefined ? undefined : asBytes(hash);
    const isSane = count !== undefined && Number.isSafeInteger(count) && count >= this.#head.sent.count;
    return isSane && bytes?.length === 32 ? { count, hash: bytes } : undefined;
  }

  /** A refusal that says to ask again: a pass the object no longer takes is let go of, so the next ask brings a new one. */
  #againLater(refused: Refused, pass: string): void {
    this.#isOffline = refused.code === "network";
    if (refused.code === "no_pass") {
      this.#input.passes.drop(pass);
    }
  }

  /** The set a message goes under: the newest, or the next one where one is due, which this device makes (rules 11 and 45); and whom it is sealed to. */
  #setFor(
    facts: StepFacts,
    log: ChatLog,
    group: ChatGroup,
  ): { readonly epoch: number; readonly set?: Uint8Array; readonly to: readonly ChatKeySet["to"][number][] } | undefined {
    const newest = this.#newestSet();
    const due = isSetDue({
      newest,
      entries: this.#members,
      group,
      marks: this.#head.marks,
      notes: this.#head.notes,
      cards: this.#cards,
      lacked: this.#head.lacked === true,
    });
    if ([...this.#sets.values()].some((each) => each.set === undefined && each.bad !== true)) {
      // a set that came isn't checked yet: nothing is sealed, and no next set made, until it is, or its epoch would be made twice
      this.#lacks.sets = true;
      return;
    }
    const held = newest === undefined ? undefined : this.#sets.get(newest.epoch);
    const stand = newest === undefined || held?.bad === true ? "bad" : setStand(newest, this.#setFacts(newest));
    if (stand === "bad" && newest !== undefined) {
      // nothing is sealed under a set that doesn't hold, and the group says so (rule 23)
      return;
    }
    if (stand === "note") {
      // someone is left out on a note this device hasn't checked: it seals nothing here, and reads the notes again (rule 44, step 4)
      this.#lacks.notes = true;
      return;
    }
    if (!due && stand === "good" && newest !== undefined && held?.talk !== undefined) {
      return { epoch: newest.epoch, to: newest.to };
    }
    const made = makeSet(facts, log, group);
    if (!("set" in made)) {
      return;
    }
    const read = this.#input.core.checkChatKeySet({ chat: this.#input.chat, epoch: made.epoch, set: made.set, card: facts.signer.newest });
    return read.ok ? { epoch: made.epoch, set: made.set, to: read.set.to } : undefined;
  }

  /** Sends the removals the person made, each signed once and sent as it is until the object took it (rule 24). */
  async #drainRemovals(pass: string): Promise<number | undefined> {
    const { kept, chat } = this.#input;
    const first = kept.removing(chat)[0];
    if (first === undefined) {
      return;
    }
    const removal = first.removal ?? (await this.#signRemoval(first));
    if (removal === undefined) {
      return this.#gaps.next();
    }
    const answer = await this.#input.calls.remove(pass, removal);
    const isDone = answer.ok || answer.code === "invalid_request" || (answer.code === "bad_removal" && NOTHING_TO_REMOVE.includes(answer.detail ?? ""));
    if (isDone) {
      kept.keepRemoving(
        chat,
        kept.removing(chat).filter((each) => !sameBytes(each.id, first.id)),
      );
      this.#lacks.removals = true;
      this.#lacks.messages = true;
      return 0;
    }
    if (!answer.ok) {
      this.#againLater(answer, pass);
    }
    if (answer.code === "bad_removal") {
      // it is held to the person's newest card in the log: signed anew
      kept.keepRemoving(
        chat,
        kept.removing(chat).map((each) => (sameBytes(each.id, first.id) ? { id: first.id, with: chat } : each)),
      );
    }
    return this.#gaps.next(answer.ok ? undefined : answer.waitMs);
  }

  async #signRemoval(waiting: { readonly id: Uint8Array; readonly with: string }): Promise<Uint8Array | undefined> {
    const facts = await this.#facts({ id: "removal", kind: "card" });
    const sealer = this.#sealer;
    if (facts === undefined || sealer === undefined) {
      return;
    }
    const made = sealer.talk.makeRemoval({ newest: sealer.card, chat: this.#input.chat, id: waiting.id, at: this.now });
    const { kept, chat } = this.#input;
    if (
      !made.ok ||
      !kept.keepRemoving(
        chat,
        kept.removing(chat).map((each) => (sameBytes(each.id, waiting.id) ? { ...each, removal: made.removal } : each)),
      )
    ) {
      return;
    }
    return made.removal;
  }

  /** Seals a message under the newest set, or under the next one where one is due, with an alert part for each receiver (rules 45 and 50). */
  async #seal(waiting: WaitingMessage): Promise<NonNullable<WaitingMessage["sealed"]> | undefined> {
    const facts = await this.#facts({ id: "message", kind: "card" });
    const log = this.#head.log;
    const group = log?.group;
    const under = facts === undefined || log === null || group === undefined ? undefined : this.#setFor(facts, log, group);
    const own = facts === undefined ? undefined : this.#input.core.decodeObject("talk-card", facts.signer.newest);
    if (facts === undefined || log === null || group === undefined || under === undefined || own?.ok !== true) {
      return;
    }
    const to = under.to.flatMap((each) => {
      const card = this.#cardOf(each.account, each.rotations, each.n);
      return card === undefined ? [] : [{ account: each.account, card: card.card }];
    });
    const at = this.now;
    const count = this.#head.sent.count + 1;
    const mentions = (waiting.mentions ?? []).filter((account) => group.members.some((member) => sameBytes(member.account, account)));
    const sealed = facts.signer.talk.sealGroupMessage({
      ...{ newest: facts.signer.newest, chat: this.#input.chat, epoch: under.epoch, id: waiting.id, count, prev: this.#head.sent.hash, words: waiting.words },
      ...{ seen: this.#head.newest, log: { n: log.n, id: log.id }, at },
      ...(waiting.reply === undefined ? {} : { reply: waiting.reply }),
      ...(mentions.length === 0 ? {} : { mentions }),
    });
    const alerts = sealed.ok ? this.#alerts(waiting, to, at) : undefined;
    if (!sealed.ok || alerts === undefined) {
      return;
    }
    const kept: NonNullable<WaitingMessage["sealed"]> = {
      ...{ card: { rotations: Number(own.object.rotations), n: Number(own.object.n) }, count, epoch: under.epoch, log: log.n },
      ...{ envelope: sealed.envelope, hash: sealed.hash, alert: alerts.body, parts: alerts.parts, after: this.#head.newest.seq },
      ...(under.set === undefined ? {} : { set: under.set }),
      ...(mentions.length === 0 ? {} : { mentions }),
    };
    this.#replaceWaiting({ ...waiting, sealed: kept });
    return kept;
  }

  /**
   * The alert of a message: its body once, and a part for each receiver (rule 50). The core makes a whole alert for one receiver at a time; each has a body of
   * its own, so the body sent is the first receiver's, and the others' parts name another body (see the PR's open questions: the core needs one call for all).
   */
  #alerts(
    waiting: WaitingMessage,
    to: readonly { readonly account: Uint8Array; readonly card: Uint8Array }[],
    at: number,
  ): { readonly body: Uint8Array; readonly parts: readonly { readonly account: Uint8Array; readonly part: Uint8Array }[] } | undefined {
    let body: Uint8Array | undefined;
    const parts: { readonly account: Uint8Array; readonly part: Uint8Array }[] = [];
    const own = this.#sealer;
    if (own === undefined) {
      return;
    }
    for (const receiver of to.filter(({ account }) => !isMine(account, this.#input.me))) {
      const made = own.talk.makeAlert({ newest: own.card, chat: this.#input.chat, id: waiting.id, words: waiting.words, to: receiver.card, at });
      const whole = made.ok ? split(this.#input.core, made.alert) : undefined;
      if (whole === undefined) {
        return;
      }
      body ??= whole.body;
      parts.push({ account: receiver.account, part: whole.part });
    }
    return { body: body ?? new Uint8Array(1), parts };
  }

  /** The record of the account's newest card, as the last signing found it. */
  #sealer: { readonly talk: OpenTalk; readonly card: Uint8Array } | undefined;

  /** Lets go of each message the chain now holds where the object put it. */
  #settleWaiting(): void {
    const { kept, chat } = this.#input;
    const waiting = kept.waiting(chat);
    const left = waiting.filter((each) => each.taken === undefined || each.taken > this.#head.newest.seq);
    if (left.length !== waiting.length) {
      kept.keepWaiting(chat, left);
    }
  }

  #replaceWaiting(message: WaitingMessage): void {
    const { kept, chat } = this.#input;
    if (
      !kept.keepWaiting(
        chat,
        kept.waiting(chat).map((each) => (sameBytes(each.id, message.id) ? message : each)),
      )
    ) {
      throw new Error("the store didn't take a message");
    }
  }

  #failWaiting(message: WaitingMessage, code: string): undefined {
    this.#replaceWaiting({ ...unsealed(message), failed: code });
    return;
  }

  /** Says once for each epoch this device lacks, from its newest invite on, that it lacks it (rule 45). */
  async #sayUnopened(pass: string): Promise<void> {
    const group = this.group;
    const member = group?.members.find((each) => isMine(each.account, this.#input.me));
    if (member === undefined) {
      return;
    }
    const from = member.invite ?? 2;
    for (const known of this.#head.epochs) {
      if (known.opens || known.log < from || this.#head.said.includes(known.epoch)) {
        continue;
      }
      const isMineTo = known.to.includes(b64(this.#input.me));
      const answer = await this.#input.group.unopened(pass, known.epoch, isMineTo ? true : undefined);
      if (answer.ok || answer.code === "not_due") {
        this.#keep({ said: [...this.#head.said, known.epoch] });
      }
    }
  }

  // The socket.

  #frame(frame: GroupFrameRead): void {
    switch (frame.type) {
      case "now":
        this.#keep({ marks: this.#withMarks(frame.marks ?? []), closed: frame.closed || this.#head.closed });
        this.#lacks.log ||= frame.log.n !== this.#entries.length;
        this.#lacks.messages ||= frame.newest.seq !== this.#head.newest.seq;
        this.#lacks.sets ||= frame.epoch !== Math.max(0, ...this.#sets.keys());
        this.#lacks.removals ||= frame.removals.n !== (this.#head.removals ?? 0);
        break;
      case "entries":
        this.#lacks.log = true;
        break;
      case "set":
        this.#lacks.sets = true;
        this.#keep({ lacked: false });
        break;
      case "unopened":
        // somebody lacks this epoch: whatever set handed it on, it counts as handed to nobody, so the next set hands it again (rule 45)
        this.#keep({
          lacked: true,
          epochs: this.#head.epochs.map((each) => ({ ...each, handed: (each.handed ?? []).filter((handed) => !handed.endsWith(`:${frame.epoch}`)) })),
        });
        break;
      case "message":
        this.#lacks.messages = true;
        break;
      case "removal":
        this.#lacks.messages = true;
        this.#lacks.removals = true;
        break;
      case "gone":
        if (frame.account !== undefined && frame.epoch !== undefined) {
          this.#keep({ marks: this.#withMarks([{ account: frame.account, epoch: frame.epoch }]) });
        }
        break;
      case "note":
        this.#lacks.notes = true;
        break;
      case "closed":
        this.#keep({ closed: true });
        break;
      default:
        break;
    }
    this.#work();
  }

  // What is kept, and what is worked out of it.

  #keep(changes: Partial<GroupHead>): void {
    // whatever found the group broken, it stays so until the group is read anew (rule 23)
    const isBroken = changes.stand === "broken" || this.#head.broken === true;
    const head = { ...this.#head, ...changes, ...(isBroken ? { stand: "broken" as const, broken: true } : {}) } as GroupHead;
    if (!this.#input.place.keepHead(head)) {
      throw new Error("the store didn't take the group");
    }
    this.#head = head;
    if ("log" in changes) {
      this.#derive();
    }
    this.#view = undefined;
  }

  #derive(): void {
    this.#members = membersIn(this.#input.core, this.#entries);
    this.#cards = groupCards(this.#input.core, this.#head.log);
  }

  /** The gone marks held with those said now: a mark is never lifted, and keeps the lowest epoch it was said with (rule 46). */
  #withMarks(said: readonly { readonly account: string; readonly epoch: number }[]): GroupHead["marks"] {
    const marks = new Map(this.#head.marks.map((mark) => [mark.account, mark.epoch]));
    for (const { account, epoch } of said) {
      marks.set(account, Math.min(epoch, marks.get(account) ?? epoch));
    }
    return [...marks].map(([account, epoch]) => ({ account, epoch }));
  }

  /** What a set is held to: who was in at its entry, the marks, the notes, the cards and the epochs, as this device knows them now. */
  #setFacts(set: ChatKeySet) {
    return {
      group: groupAt(this.#head.ages, this.#head.log, set.log.n),
      marks: this.#head.marks,
      notes: this.#head.notes,
      cards: this.#cards,
      epochs: this.#head.epochs,
    };
  }

  #newestSet(): ChatKeySet | undefined {
    const epoch = Math.max(0, ...this.#sets.keys());
    return this.#sets.get(epoch)?.set;
  }

  #tell(): void {
    this.#view = undefined;
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }

  /** How the group stands on this device now. */
  #standNow(standing: ReturnType<typeof standingIn>): GroupStand {
    const head = this.#head;
    if (this.#stand === "closed" || this.#stand === "out") {
      return this.#stand;
    }
    if (this.#isMaking()) {
      return "making";
    }
    if (head.stand === "broken" || head.stand === "update") {
      return head.stand;
    }
    if (head.log === null) {
      return "checking";
    }
    if (standing === undefined) {
      return "out";
    }
    return standing === "invited" ? "invited" : "member";
  }

  /** A message with only the mentions of those who were members at the entry it names. */
  #heldMentions(message: GroupMessage): GroupMessage {
    const group = groupAt(this.#head.ages, this.#head.log, message.log) ?? this.#head.log?.group;
    const mentions = (message.mentions ?? []).filter((account) => group?.members.some((member) => sameBytes(member.account, account)) === true);
    return { ...message, mentions };
  }

  /** The messages held from the person's newest invite on, oldest first. */
  #lines(): readonly GroupLine[] {
    const head = this.#head;
    const blocked = this.#input.blocked?.() ?? new Set<string>();
    const removing = new Set(this.#input.kept.removing(this.#input.chat).map(({ id }) => keyOf(id)));
    const floor = head.floor ?? 0;
    const lines: GroupLine[] = [];
    for (let page = Math.floor(Math.max(0, floor) / PAGE); page <= Math.floor((head.newest.seq - 1) / PAGE); page += 1) {
      lines.push(
        ...(this.#input.place.messages(page) ?? [])
          .filter((message) => message.seq > floor)
          .map((message) => lineOf(this.#heldMentions(message), this.#input.me, blocked, removing)),
      );
    }
    return lines.toSorted((one, two) => one.seq - two.seq);
  }

  #look(): OpenGroupView {
    const { me, chat, kept, place } = this.#input;
    const head = this.#head;
    const group = head.log?.group;
    const gone = goneFor(head.marks, Number.POSITIVE_INFINITY);
    const standing = standingIn(group, me, this.now);
    const stand = this.#standNow(standing);
    const newest = this.#newestSet();
    const members: GroupMemberView[] = (group?.members ?? []).map(({ account, admin, name }) => {
      const own = head.names.find((each) => sameBytes(each.account, account) && each.n === name.n);
      return {
        account: b64(account),
        admin,
        ...(own === undefined ? {} : { ownName: own.name }),
        gone: gone.has(b64(account)),
        leftOut: (newest?.out ?? []).some((each) => sameBytes(each.account, account)),
      };
    });
    const waiting = kept
      .waiting(chat)
      .filter((each) => each.taken === undefined || each.taken > head.newest.seq)
      .map((each) => ({
        ...{ key: keyOf(each.id), words: each.words, at: each.at, mentions: (each.mentions ?? []).map(b64) },
        ...(each.failed === undefined ? {} : { failed: each.failed }),
      }));
    const steps = place.steps().map(({ id, kind, failed }) => ({ id, kind, ...(failed === undefined ? {} : { failed }) }));
    const sendsNot = this.#sendsNot(stand, newest);
    return {
      stand,
      ...(head.name === undefined ? {} : { name: head.name.name }),
      members,
      invited: (group?.invited ?? []).filter((each) => isOpenInvite(each, this.now)).map(({ account, by, at }) => ({ account: b64(account), by: b64(by), at })),
      admin: standing === "admin",
      noAdmin: group !== undefined && adminsOf(group, gone).length === 0,
      closed: head.closed,
      lines: this.#lines(),
      waiting,
      steps,
      ...(sendsNot === undefined ? {} : { sendsNot }),
      isOffline: this.#isOffline,
    };
  }

  #sendsNot(stand: GroupStand, newest: ChatKeySet | undefined): OpenGroupView["sendsNot"] {
    if (this.#head.stand === "stale" || this.#head.stand === "waits") {
      // a line this device can't bear out yet: "Link with them again" or wait for their line, as rule 23 says
      return "line";
    }
    if (this.#head.closed || stand === "closed") {
      return "closed";
    }
    if (stand === "out" || stand === "invited" || stand === "making" || stand === "checking") {
      return stand === "out" ? "out" : "waits";
    }
    if (stand === "broken" || stand === "update") {
      return stand;
    }
    if (newest !== undefined) {
      const stood = setStand(newest, {
        group: groupAt(this.#head.ages, this.#head.log, newest.log.n),
        marks: this.#head.marks,
        notes: this.#head.notes,
        cards: this.#cards,
        epochs: this.#head.epochs,
      });
      if (stood === "note") {
        return "note";
      }
    }
    return;
  }
}

/** A row's bytes, or none for a row not of the spec's form. */
function rowBytes(row: ChatPageRead["messages"][number]) {
  const [hash, run, from, id] = [asBytes(row.hash), asBytes(row.run), asBytes(row.from), asBytes(row.id)];
  const envelope = asBytes(row.envelope);
  return hash === undefined || run === undefined || from === undefined || id === undefined ? undefined : { hash, run, from, id, envelope };
}

/** Whether `card` is a later card of its person's than `than`: more lock-outs, or as many and a higher number. */
function isNewerCard(card: { readonly rotations: number; readonly n: number }, than: { readonly rotations: number; readonly n: number }): boolean {
  return card.rotations > than.rotations || (card.rotations === than.rotations && card.n > than.n);
}

function lineOf(message: GroupMessage, me: Uint8Array, blocked: ReadonlySet<string>, removing: ReadonlySet<string>): GroupLine {
  const from = b64(message.from);
  const base = {
    ...{ seq: message.seq, key: keyOf(message.id), from, mine: isMine(message.from, me), at: message.at },
    ...(blocked.has(from) ? { blocked: true as const } : {}),
  };
  if (removing.has(keyOf(message.id))) {
    // the person took it back: it goes for everyone, and nothing of it is shown meanwhile (rule 24)
    return { ...base, shown: { as: "removed" } };
  }
  switch (message.body.kind) {
    case "opened":
      return {
        ...base,
        shown: {
          as: "words",
          words: message.body.words,
          ...(message.body.reply === undefined ? {} : { reply: message.body.reply }),
          mentions: (message.mentions ?? []).map(b64),
        },
      };
    case "closed":
      return { ...base, shown: { as: message.body.shut ? "unopened" : "later" } };
    case "failed":
      return { ...base, shown: { as: "unchecked" } };
    default:
      return { ...base, shown: { as: message.body.kind } };
  }
}

function withoutSigned(step: GroupStep): GroupStep {
  const { signed: _signed, ...rest } = step;
  return rest as GroupStep;
}

function unsealed(message: WaitingMessage): WaitingMessage {
  const { sealed: _sealed, ...rest } = message;
  return rest;
}

export type { ChatAnswer };
