// A person's own object's side of their chats (docs/specs/chats/v1.md, rules 5 to 8, 15, 17, 25, 26 and 29 to 32, and for groups rules 38, 40 to 44, 50, 52 and 53):
// the list, the passes, what each chat is told of the account, and the alerts. It holds no word of a chat and nothing that opens one, and no part of their Sylo sees
// it: no command, no turn, no memory (rule 34). It runs in the object of a Sylo in the cloud and in the relay of one that lives on the person's computer alike.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import {
  CHAT_PASS_MS,
  CHATS_PAGE,
  type ChatAnyListFrame,
  type ChatAnyListPage,
  type ChatAnyListRow,
  type ChatPassGiven,
  type ChatSetAsk,
  chatCloseCodes,
  MAX_GROUPS,
  type OwnChatRefusal,
} from "@sylo/protocol/chat";
import { errorName, type Log } from "../log.ts";
import { CHAT_MS } from "../object-limits.ts";
import { trySend } from "../sockets.ts";
import type { SyloBackend } from "../sylo-backend.ts";
import type { HeadSource, SyloKeys } from "../sylo-keys.ts";
import { isChatName, isGroupName } from "./chat-wire.ts";
import {
  type AccountLine,
  type AccountSaid,
  type ChatApi,
  type ChatBell,
  type ChatHeard,
  type ChatOwnApi,
  type GroupNote,
  type GroupOwnApi,
  LINE_FRESH_MS,
  type PassKind,
  type PlacedPass,
} from "./own-object.ts";
import { ownChatsFetch } from "./own-requests.ts";
import {
  againAt,
  CONTACT_WORD_MS,
  groupAlerts,
  HOUR_MS,
  MAX_ROWS,
  NOTE_KEPT_MS,
  OPEN_INVITES,
  OUT_KEPT_MS,
  outOf,
  PASS_ASKS,
  type Pause,
  PLACE_MS,
  type Place,
  passKind,
  pauseAt,
  SELF_EARLY_MS,
  SELF_FRESH_MS,
  SENDER_ALERTS,
  standingIsNewer,
  WORD_STANDS_MS,
} from "./own-rules.ts";
import { OwnSelf, type SelfBody, type SelfSaid } from "./own-self.ts";
import { type GroupWord, type OpenInvite, OwnChatStore, type OwnGroup, type OwnRow } from "./own-store.ts";
import { OwnTells } from "./own-tells.ts";

/** How long a proof's nonce is kept (the backend API spec, rule 86): past it, its time is too long ago. */
const PROOF_KEPT_MS = 120_000;

/** The tag of the sockets the list's changes go over; each has its device's beside it. */
export const LIST_TAG = "chats";
const listTag = (device: string): string => `${LIST_TAG}:${device}`;

/** How often an alert the backend didn't take for a fault of its own is asked for again: the phone draws one `id` once (rule 32). */
const ALERT_TRIES = 3;

/**
 * How long a held bell's alert may wait for the backend's answer (`#held`): past it the alert is dropped, so one never rings long after its message. A bell of a
 * chat off the list waits for the regular ask up to `SELF_FRESH_MS` plus the ask's round trip and the alarm's lateness, which the minute over it covers; while
 * the backend is out of reach, only a newer bell rings.
 */
const HELD_MS = SELF_FRESH_MS + 60_000;

/** How many pages of the account's own line a line note reads at most (rule 44): 256 statements each. A lock-out's note is one or two. */
const NOTE_PAGES = 4;

/** What another desk of this object says of one account: a device's change of a list, or the computer's Sylo's (the client protocol, rule 1113; the home spec, rule 77). */
export interface ListChange {
  readonly list: "contacts" | "blocked" | "muted";
  readonly op: "add" | "remove";
  readonly account: string;
  /** The contact's row went away and nothing says why: the chat stays in the list. */
  readonly forget: boolean;
}

export interface OwnChatsHost {
  readonly storage: DurableObjectStorage;
  readonly keys: Pick<
    SyloKeys,
    "account" | "accountUnknown" | "directChat" | "fullDevice" | "listedDevices" | "loadChain" | "pin" | "rotations" | "verifyRequestProof" | "webEntry"
  >;
  /** Whether this object recorded a retire of the web device, by its id in base64url (the crypto objects spec, rule 258): for good, here and in a relay alike. */
  retired(device: string): boolean;
  readonly backend: Pick<SyloBackend, "notifyChat" | "peopleSelf" | "person"> | undefined;
  heads(): HeadSource;
  chat(name: string): ChatApi;
  /** This object is the relay of a Sylo that lives on the person's computer. */
  readonly relay: boolean;
  muted(account: Uint8Array): boolean;
  /** Changes the person's one list of the muted: false when it is full. */
  mute(account: string, muted: boolean): Promise<boolean>;
  sockets(tag: string): WebSocket[];
  accept(socket: WebSocket, tags: string[]): void;
  /** The object's alarm is to run `run` at `at`. */
  wake(at: number): void;
  /** Keeps the object awake until `work` ends, and reports what it throws. */
  keepAlive(work: Promise<void>): void;
  wait(ms: number): Promise<void>;
  now(): number;
  readonly log: Log;
}

/** What the chats are told of the line: its version, the count, and whether the backend's statement for that count is still to come. */
interface LineNews {
  readonly version: number;
  readonly rotations: number;
  readonly waits: boolean;
}

/** An answer of the backend's is wanted, whoever asks for it: from when, how often it failed, and whether a lock-out wants it. */
interface Want {
  readonly due: number;
  readonly tries: number;
  readonly turned: boolean;
}

/** Who asks, by a proof that passed, and how many lock-outs the chain had that it was checked against: after one more it proves nothing (rule 8). */
export interface Asker {
  readonly device: string;
  readonly rotations: number | undefined;
}

/** A refusal of rule 6, and in how many milliseconds it ends by itself. */
export interface PassRefused {
  readonly code: OwnChatRefusal;
  readonly waitMs?: number;
}

/** Which pass a group is due, and whether it makes the group (rule 38). */
interface GroupDue {
  readonly kind: PassKind;
  readonly make: boolean;
}

export class OwnChats implements ChatOwnApi, GroupOwnApi {
  readonly #host: OwnChatsHost;
  readonly #account: string;
  readonly #store: OwnChatStore;
  readonly #self: OwnSelf;
  readonly #tells: OwnTells;
  /** The account is going (rule 26): no chat is taken into the list any more. */
  #leaving: boolean = false;
  /** The ask whose answer is too old for what is wanted (`Want`); a later one isn't. */
  #wantedAfter = 0;
  /**
   * The newest bell of a chat whose alert waits for the backend's answer: whether the two linked again, for a chat that isn't in the list, or what is so now, when the
   * last answer is old (rule 32), with when it was held: past `HELD_MS` it is dropped. In memory alone: it is sealed.
   */
  readonly #held = new Map<string, { readonly bell: ChatBell; readonly at: number }>();
  /** Line notes read lately, by the statement they follow and the count of lock-outs then, so the groups that ask after one lock-out cost one read (rule 44). */
  readonly #notes = new Map<string, { readonly at: number; readonly said: Promise<GroupNote> }>();

  constructor(host: OwnChatsHost) {
    this.#host = host;
    this.#account = encodeBase64url(host.keys.account);
    this.#store = new OwnChatStore(host.storage);
    this.#self = new OwnSelf(
      {
        backend: host.backend,
        now: () => host.now(),
        rotations: () => host.keys.rotations() ?? 0,
        asks: () => this.#selfAsked(),
        log: (fields) => host.log("chats.self", fields),
      },
      this.#store.get("self") as SelfSaid | undefined,
    );
    this.#tells = new OwnTells({
      store: this.#store,
      account: this.#account,
      chat: (name) => host.chat(name),
      news: () => {
        const { version: lineVersion } = this.#line();
        const { paused, head, changed: pauseVersion } = this.#pause();
        return { line: this.#lineSaid(), lineVersion, paused, head, pauseVersion };
      },
      now: () => host.now(),
      log: host.log,
    });
  }

  // What a chat's object asks and tells (`ChatOwnApi`).

  async chatAsks({ chat, account, other, again }: Parameters<ChatOwnApi["chatAsks"]>[0]): Promise<AccountSaid> {
    this.#named(chat, account, other);
    if (!(await this.#chained())) {
      return { gone: true };
    }
    if (again && !(await this.#self.upTo(LINE_FRESH_MS)) && !this.#self.unknown) {
      throw new Error("the backend didn't answer");
    }
    if (this.#store.row(chat) === undefined && !this.#self.unknown) {
      await this.#rowFor(chat, other);
    }
    if (this.#self.unknown) {
      return { gone: true };
    }
    this.#staying();
    const { paused, head } = this.#see();
    return { gone: false, paused, head, ...this.#lineSaid() };
  }

  async chatRings(bell: ChatBell): Promise<void> {
    if (isGroupName(bell.chat)) {
      await this.#groupRings(bell);
      return;
    }
    const { chat, account, sender, seq, at, count } = bell;
    this.#named(chat, account, sender);
    if (this.#leaving || !(await this.#chained())) {
      return;
    }
    if (this.#store.row(chat) === undefined && (await this.#rowFor(chat, sender))) {
      // The chat's object asked before it took a message, so this is a list that was lost: what came before counts as read.
      this.#store.read(chat, { seq: 0, count: count - 1 });
    }
    if (seq <= (this.#store.row(chat)?.heard ?? Number.POSITIVE_INFINITY)) {
      return;
    }
    this.#store.heard(chat, { seq, at, count });
    if (this.#blocked(sender)) {
      this.#store.stillAway(chat, { seq, count });
    }
    this.#show(chat);
    // Decided once this is answered, so that the answer and its time are the same whatever becomes of it.
    this.#host.keepAlive(this.#alert(bell));
  }

  chatSent({ chat, account, seq, at }: Parameters<ChatOwnApi["chatSent"]>[0]): Promise<void> {
    if (account !== this.#account) {
      throw new Error("asked for another account");
    }
    const row = this.#store.row(chat);
    // In a group the person's own message moves their read mark up to it (rule 29): no count says which of the others are theirs.
    const reads = row?.group !== undefined && seq > row.read.seq;
    if (row !== undefined && (seq > row.seq || reads)) {
      this.#store.step(() => {
        if (seq > row.seq) {
          this.#store.sent(chat, seq, at);
        }
        if (reads) {
          this.#store.read(chat, { seq, count: 0 });
        }
      });
      this.#show(chat);
    }
    return Promise.resolve();
  }

  chatOtherGone({ chat, account, other }: Parameters<ChatOwnApi["chatOtherGone"]>[0]): Promise<void> {
    this.#named(chat, account, other);
    if (this.#store.row(chat)?.gone === false) {
      this.#store.setGone(chat);
      this.#show(chat);
    }
    return Promise.resolve();
  }

  // What a group's object asks and tells (`GroupOwnApi`), from 1.1.

  /** Rule 15 for a group: as for a direct chat, but that it makes no row (`groupStands` makes it). */
  async groupAsks({ chat, account, again }: Parameters<GroupOwnApi["groupAsks"]>[0]): Promise<AccountSaid> {
    this.#inGroup(chat, account);
    if (!(await this.#chained())) {
      return { gone: true };
    }
    if (this.#self.said === undefined) {
      await this.#self.early();
    }
    if (again && !(await this.#self.upTo(LINE_FRESH_MS)) && !this.#self.unknown) {
      throw new Error("the backend didn't answer");
    }
    if (this.#self.unknown) {
      return { gone: true };
    }
    this.#staying();
    const { paused, head } = this.#see();
    return { gone: false, paused, head, ...this.#lineSaid() };
  }

  /**
   * Rules 29, 40 and 43: where the person stands in the group now. The row is made at an invite, or for its maker at `member`, and changed by each newer word; a
   * word of an earlier invite, by the invite's log number, or one that comes twice, changes nothing (`standingIsNewer`). Any word lets a place kept for the group
   * go: a member's row counts in its stead. A row for an invite is made whoever invited them, a blocked person too, so the group's object learns nothing of a block
   * (rule 51): the device shows none such. Out of the group, the person's passes there end here too, and their row goes `OUT_KEPT_MS` after; open invites past
   * `OPEN_INVITES` end here (`#endInvitesPast`).
   */
  async groupStands({ chat, account, standing, by, at, invite }: Parameters<GroupOwnApi["groupStands"]>[0]): Promise<void> {
    this.#inGroup(chat, account);
    // (an invite stored before invites were numbered is told with no number, which counts as 0)
    if (standing === "invited" && (by === undefined || at === undefined)) {
      throw new Error("an invite with no inviter or no time");
    }
    if (this.#leaving || !(await this.#chained())) {
      return;
    }
    const word = { invite, ...(standing === "invited" ? { by, at } : {}) };
    const row = this.#store.row(chat);
    if (row === undefined && standing !== "invited" && standing !== "member") {
      this.#store.dropPlace(chat);
      return;
    }
    this.#make();
    const now = this.#host.now();
    const changes = row?.group !== undefined && standingChanges(row.group, standing, word);
    const shown = this.#store.step(() => {
      this.#store.dropPlace(chat);
      this.#store.pruneGroups(now - OUT_KEPT_MS, chat);
      if (row === undefined) {
        this.#store.addGroup(chat, standing, word, now);
      } else if (changes) {
        this.#store.setStanding(chat, standing, word, now);
      }
      if (outOf(standing) && changes) {
        this.#endPassesIn(chat);
      }
      return row === undefined || changes ? [chat, ...this.#endInvitesPast(now)] : [];
    });
    if (row === undefined || (changes && outOf(standing))) {
      this.#go();
    }
    for (const each of shown) {
      this.#show(each);
    }
  }

  /**
   * Rules 42 and 52: before a `join` is stored, a place among the person's 50 groups, kept `PLACE_MS` unless `member` comes first. A group they are a member of, or
   * had a place for, is `ok` again.
   */
  groupJoins({ chat, account }: Parameters<GroupOwnApi["groupJoins"]>[0]): ReturnType<GroupOwnApi["groupJoins"]> {
    this.#inGroup(chat, account);
    this.#staying();
    this.#make();
    const now = this.#host.now();
    const kept = this.#store.keepPlace(chat, now + PLACE_MS, now, MAX_GROUPS);
    return Promise.resolve(kept === "full" ? { ok: false, code: "too_many_groups" } : { ok: true });
  }

  /**
   * Rule 44: the statements of the account's own line after `after`, whole, read from the backend as the account's own person record (the backend API spec, rule
   * 204). `none` when there is no backend to ask, it holds no such account or no line, nothing follows `after`, or more than `NOTE_PAGES` pages do. A fault of the
   * backend's fails the call, and the group asks again.
   */
  async groupNote({ chat, account, after }: Parameters<GroupOwnApi["groupNote"]>[0]): Promise<GroupNote> {
    this.#inGroup(chat, account);
    const standing = this.#store.row(chat)?.group?.standing;
    if (standing !== undefined && outOf(standing)) {
      return { none: true };
    }
    const now = this.#host.now();
    for (const [key, kept] of this.#notes) {
      if (now - kept.at >= NOTE_KEPT_MS || now < kept.at) {
        this.#notes.delete(key);
      }
    }
    const key = `${after.n} ${this.#host.keys.rotations() ?? 0}`;
    const kept = this.#notes.get(key) ?? { at: now, said: this.#noteAfter(after.n) };
    this.#notes.set(key, kept);
    // A read that failed is read again by the next ask.
    return await kept.said.catch((error: unknown) => {
      this.#notes.delete(key);
      throw error;
    });
  }

  /** The statements after the `n`th, read page after page. */
  async #noteAfter(after: number): Promise<GroupNote> {
    const statements: Uint8Array[] = [];
    for (let page = 0, n = after + 1; page < NOTE_PAGES; page += 1) {
      const read = await this.#ownLine(n);
      if (read === undefined) {
        return { none: true };
      }
      statements.push(...read.line);
      if (!read.more || read.line.length === 0) {
        return statements.length === 0 ? { none: true } : { statements };
      }
      n += read.line.length;
    }
    return { none: true };
  }

  /** A page of the account's own line from statement `n` on, as the backend serves it to the account; undefined when there is none to read. A fault throws. */
  async #ownLine(n: number): Promise<{ readonly line: readonly Uint8Array[]; readonly more: boolean } | undefined> {
    const { backend } = this.#host;
    if (backend === undefined) {
      return undefined;
    }
    const answer = await backend.person(this.#host.keys.account, n);
    if (!answer.ok) {
      if (answer.code === "person_unknown" || answer.code === "person_gone") {
        return undefined;
      }
      throw new Error(answer.code);
    }
    const { first, line = [], more } = answer.body;
    return first === undefined ? undefined : { line: line.map(statementOf), more: more === true };
  }

  // What a device asks: `fetch` checks its proof, and calls the rest once it passed (./own-requests.ts).

  /** A request to `/chats/{account}/…`, as the Worker hands it on (./own-routes.ts). */
  fetch(request: Request): Promise<Response> {
    return ownChatsFetch(request, this, this.#host);
  }

  /** Whether a proof with this nonce was here before: each passes once. */
  proofUsed(nonce: Uint8Array): boolean {
    this.#make();
    return this.#store.proofUsed(nonce, this.#host.now(), PROOF_KEPT_MS);
  }

  /** Whether the account had a lock-out since a proof was checked: whoever held the old root key could have made it, in a kept device's name too. */
  turnedSince({ rotations }: Asker): boolean {
    return this.#host.keys.rotations() !== rotations;
  }

  /**
   * Counts an ask for a pass (rule 6, step 5): in how many milliseconds there is room again, once there were too many. Counted after the proof, so only a key the
   * account's chain lists spends them: from 1.7 a listed web device's too, and whoever holds a copy of its `background` key.
   */
  passAsked(): number | undefined {
    return this.#store.asked(this.#host.now(), PASS_ASKS, HOUR_MS);
  }

  /**
   * A pass for a full device, or from 1.7 a web device that stands (`standing`; rules 5 to 7 and 55). The device gets its bytes only once the chat's object took
   * it, and only when the device and the contact stand as they did: the word that ended either may have reached the chat before the pass did. Then it is ended,
   * and one that is due now is made in its place, once; but none after a lock-out, whenever since the proof it came.
   */
  async pass(asker: Asker, other: string): Promise<ChatPassGiven | PassRefused> {
    const peer = decodeBase64url(other) ?? new Uint8Array();
    const chat = peer.length === 32 && other !== this.#account ? this.#host.keys.directChat(peer) : undefined;
    if (chat === undefined) {
      return { code: "invalid_request" };
    }
    for (let round = 0; round < 2; round += 1) {
      const can = await this.#due(chat, other);
      if (can !== "send" && can !== "read") {
        return { code: can };
      }
      const given = await this.#place(chat, other, asker, can);
      if (given !== "ended") {
        return given;
      }
      if (this.turnedSince(asker) || !this.#listed(asker.device)) {
        return { code: "unauthenticated" };
      }
    }
    return { code: "unavailable" };
  }

  /**
   * A pass for a group (rules 38 and 53): for one whose row has the person invited or a member, or with `make` for a name the list hasn't got, within rule 52's 50
   * groups. A sending pass needs what a direct chat's does but the contact. As in `pass`, the device gets the bytes only once the chat's object took it and the
   * device still stands as it did.
   */
  async groupPass(asker: Asker, chat: string, make: boolean): Promise<ChatPassGiven | PassRefused> {
    if (!(isGroupName(chat) && isChatName(chat))) {
      return { code: "invalid_request" };
    }
    for (let round = 0; round < 2; round += 1) {
      const due = await this.#groupDue(chat, make);
      if (typeof due === "string") {
        return { code: due };
      }
      const given = await this.#place(chat, chat, asker, due.kind, due.make);
      if (given !== "ended") {
        return given;
      }
      if (this.turnedSince(asker) || !this.#listed(asker.device)) {
        return { code: "unauthenticated" };
      }
    }
    return { code: "unavailable" };
  }

  /** The rows, newest first, after the one a cursor names, the groups' only for a device that knows them (rule 53); undefined for a cursor that isn't one. */
  list(after: string | undefined, groups = false): ChatAnyListPage | undefined {
    const page = this.#store.page(after, CHATS_PAGE, groups);
    if (page === undefined) {
      return undefined;
    }
    const chats = page.rows.map((row) => this.#rowSaid(row));
    return page.next === undefined ? { chats } : { chats, next: page.next };
  }

  /** One change of one row (rules 25, 29, 30 and 50), and the row after it. */
  async set(change: ChatSetAsk): Promise<ChatAnyListRow | OwnChatRefusal> {
    const row = this.#store.row(change.chat);
    if (row === undefined) {
      return "not_found";
    }
    if ("read" in change) {
      this.#read(row, { seq: change.read, count: row.group === undefined ? change.count : 0 });
    } else if ("hidden" in change) {
      this.#hide(row, change.hidden);
    } else if ("alerts" in change) {
      if (change.alerts !== row.group?.alerts) {
        this.#store.setAlerts(row.chat, change.alerts);
      }
    } else if (change.muted !== this.#muted(row.other) && !(await this.#mute(row.other, change.muted))) {
      return "unavailable";
    }
    this.#show(row.chat);
    const now = this.#store.row(row.chat);
    return now === undefined ? "not_found" : this.#rowSaid(now);
  }

  /**
   * A device's nudge (rule 25), a full device's, since a web device blocks and removes nobody: the backend is asked for its answer at once, or once
   * `SELF_EARLY_MS` passed since the last ask, and any number of nudges meanwhile make that one deferred ask. It names nobody and says nothing, so it changes only
   * when the backend is asked; what the answer says is taken as any answer is. The same in the cloud and in a relay. An object with no chats has nothing an
   * answer would change.
   */
  fresh(): void {
    if (!this.#store.made || this.#leaving) {
      return;
    }
    this.#wants(this.#self.earlyAt());
    this.#go();
  }

  /** The socket of the rows' changes (rule 37): one for each device, a newer one closing the older. The groups' rows go only to one opened with `kinds=group`. */
  live(device: string, groups = false): Response {
    for (const older of this.#host.sockets(listTag(device))) {
      older.close(chatCloseCodes.replaced, "opened again");
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.#host.accept(server, [LIST_TAG, listTag(device)]);
    server.serializeAttachment({ device, groups });
    // A web device's closes at its entry's `until`, by the alarm if nothing else looks first.
    this.#schedule();
    return new Response(null, { status: 101, webSocket: client });
  }

  // What else happens in this object.

  /**
   * Whether a device whose proof passed goes on (rule 6, step 4): a full device the newest head lists, and from 1.7 a web device it lists, before its entry's
   * `until` and with no retire recorded (rule 55). Any other device's keys are no known keys here (the crypto objects spec, rules 251 and 258).
   */
  standing(device: string): boolean {
    return this.#listed(device);
  }

  /**
   * A web device's retire was recorded (the crypto objects spec, rule 258), in the cloud or in a relay: its passes end at once, each chat is told as for a device
   * the newest head dropped, and its list socket closes (rule 8).
   */
  retired(): void {
    this.pinned();
  }

  /** The chain has a new head: a lock-out, a device that left, or a Sylo that moved, which ends no pass and pauses nothing from 1.6 (rules 8, 15 and 17). */
  pinned(): void {
    if (this.#store.made && !this.#leaving) {
      this.#see();
      this.#go();
    }
  }

  /** The object started: what the last life of it still owed is told from its alarm, and a head it pinned as it ended is looked at now. */
  wake(): void {
    if (this.#store.made) {
      this.#see();
      this.#schedule();
    }
  }

  /** When the alarm is next needed. */
  due(): number | undefined {
    if (!this.#store.made || this.#leaving) {
      return undefined;
    }
    const times = [this.#askAt(), this.#tells.due(), this.#socketsEnd()].filter((at): at is number => at !== undefined);
    return times.length === 0 ? undefined : Math.min(...times);
  }

  /**
   * When the first list socket of a web device is to close, at its entry's `until` (rule 8; the client protocol, rule 918): no head, retire or ask may come then
   * to look at the chain. None while no such socket is open.
   */
  #socketsEnd(): number | undefined {
    const ends = this.#host
      .sockets(LIST_TAG)
      .filter((socket) => socket.readyState === WebSocket.OPEN)
      .map((socket) => this.#reach(this.#deviceOf(socket)))
      .filter((end) => end !== Number.POSITIVE_INFINITY);
    return ends.length === 0 ? undefined : Math.min(...ends);
  }

  /**
   * When the backend is next asked with nobody waiting for it: for what is wanted of it, or, once its answer is `SELF_FRESH_MS` old, for a chat off the list that got
   * messages since. They came before or after the two linked again, and only an answer tells which.
   */
  #askAt(): number | undefined {
    const waits = this.#store.away().some(({ other, away, heard }) => heard > (away?.to.seq ?? heard) && !this.#blocked(other));
    const times = [this.#want()?.due, waits ? this.#self.regularAt() : undefined].filter((at): at is number => at !== undefined);
    if (times.length === 0) {
      return undefined;
    }
    return this.#self.busy ? this.#host.now() + 2 * CHAT_MS : Math.min(...times);
  }

  /** Asks the backend for what is wanted of it, and tells the chats what they are owed. */
  async run(): Promise<void> {
    if (!this.#store.made || this.#leaving) {
      return;
    }
    const at = this.#askAt();
    // A web device's entry ran out: its list socket closes. Its passes ended by themselves, none being given past that `until`.
    for (const socket of this.#host.sockets(LIST_TAG)) {
      if (socket.readyState === WebSocket.OPEN && !this.#listed(this.#deviceOf(socket))) {
        socket.close(chatCloseCodes.passEnded, "the device is no longer the account's");
      }
    }
    await Promise.all([at !== undefined && at <= this.#host.now() ? this.#askWanted() : undefined, this.#tells.run()]);
    this.#schedule();
  }

  /** A change of the contacts, the blocked or the muted, from a device or from the computer's Sylo (rule 25). A second one of the same changes nothing. */
  changed({ list, op, account, forget }: ListChange): void {
    // With no chat and no pass given, only a word that ends something has anything to say to a later one.
    const ends = list !== "muted" && (op === "remove") === (list === "contacts");
    if (this.#leaving || !(ends || this.#store.made)) {
      return;
    }
    this.#make();
    const row = this.#store.rowWith(account);
    if (list === "muted") {
      this.#store.sayMuted(account, undefined);
      if (row !== undefined) {
        this.#store.touch(row.chat);
        this.#show(row.chat);
      }
      return;
    }
    this.#store.step(() => {
      if (list === "blocked") {
        this.#blockSaid(account, row, op === "add");
      } else if (op === "remove") {
        this.#store.sayContact(account, "removed", this.#host.now());
        this.#leaves(row, !forget && row?.kept !== true);
      } else {
        this.#linkedAgain(account, row);
      }
    });
    if (row !== undefined) {
      this.#show(row.chat);
    }
    this.#endOver();
    this.#go();
  }

  /**
   * The computer's Sylo gave its lists whole (the home spec, rules 77 and 79). A contact it no longer names was removed, once the backend names them no more either: a
   * lock-out empties that list too. A block it names is one. A mute that a device set here meanwhile stands, since the computer hasn't heard of it.
   */
  async listsTaken(lists: { readonly missing: readonly string[]; readonly blocked: readonly string[] }): Promise<void> {
    if (this.#leaving) {
      return;
    }
    if (lists.missing.length > 0) {
      this.#make();
      const now = this.#host.now();
      this.#store.step(() => {
        for (const account of lists.missing) {
          this.#store.sayContact(account, "missing", now);
        }
        this.#wants(this.#self.earlyAt());
      });
      this.#go();
    }
    for (const account of lists.blocked) {
      this.changed({ list: "blocked", op: "add", account, forget: false });
    }
    for (const { account, muted } of this.#store.made ? this.#store.words() : []) {
      if (muted !== undefined) {
        await this.#mute(account, muted);
      }
    }
  }

  /** The route between two people's Sylos asks the backend about the account (the people spec, rule 45): what takes the answer, so the chats hear it too. */
  selfAsked(): (body: SelfBody) => void {
    return this.#store.made ? this.#self.opens() : () => undefined;
  }

  /** Rule 26: the account is about to be wiped here. It ends once every chat was told, and fails when one wasn't. */
  async goodbye(): Promise<void> {
    this.#leaving = true;
    try {
      await this.#tells.gone();
    } catch (error) {
      this.#leaving = false;
      this.#schedule();
      throw error;
    }
  }

  // The account's line, and a pause set before 1.6.

  #line(): LineNews {
    return (this.#store.get("line") as LineNews | undefined) ?? { version: 1, rotations: this.#host.keys.rotations() ?? 0, waits: false };
  }

  #pause(): Pause {
    return (this.#store.get("pause") as Pause | undefined) ?? pauseAt(undefined, false, this.#host.keys.pin()?.seq ?? 0);
  }

  /** What is told of the line now (rule 15). The first id and the statement are the backend's, from an answer that knew of the newest lock-out. */
  #lineSaid(): AccountLine {
    const { said } = this.#self;
    const rotations = this.#host.keys.rotations() ?? 0;
    const known = said?.rotations === rotations ? said : undefined;
    return {
      rotations,
      ...(known?.first === undefined ? {} : { first: known.first }),
      ...(known?.tip === undefined ? {} : { tip: known.tip }),
    };
  }

  /**
   * Looks at the pinned chain, and keeps what the chats are to be told of it. From 1.6 they are never paused, wherever the Sylo lives, and `paused: false` goes with
   * the newest head's number (rule 15). A pause this object set before, under 1.54 in a relay, is lifted here, the first time it looks (as it starts, pins a head or
   * is asked), by the head's number or the next one it never gave, and every chat is told again until it answers (rule 17). A lock-out ends every pass, the kept
   * device's too: what it was given before, whoever had the old root key could have asked for in its name.
   */
  #see(): Pause {
    const { keys } = this.#host;
    const pin = keys.pin();
    if (pin === undefined || !this.#store.made) {
      return this.#pause();
    }
    const line = this.#line();
    const rotations = keys.rotations() ?? 0;
    const was = this.#store.get("pause") as Pause | undefined;
    const pause = pauseAt(was, false, pin.seq);
    const turned = rotations > line.rotations;
    this.#store.step(() => {
      if (pause !== was) {
        this.#store.put("pause", pause);
      }
      if (turned || this.#store.get("line") === undefined) {
        this.#store.put("line", turned ? { version: line.version + 1, rotations, waits: true } : line);
      }
      if (turned) {
        this.#wants(this.#host.now(), true);
      }
      if (turned || pause.changed !== was?.changed) {
        this.#store.tellAgain();
      }
      this.#endOver(turned);
    });
    for (const socket of this.#host.sockets(LIST_TAG)) {
      if (turned || !this.#listed(this.#deviceOf(socket))) {
        socket.close(chatCloseCodes.passEnded, "the device is no longer the account's");
      }
    }
    if (was?.paused === true) {
      // The lift is told now, whatever looked: a chat's ask too.
      this.#go();
    }
    return pause;
  }

  #deviceOf(socket: WebSocket): string {
    const kept: unknown = socket.deserializeAttachment();
    return typeof kept === "object" && kept !== null && "device" in kept ? String(kept.device) : "";
  }

  // What the backend says of the account.

  /** An ask goes out: what takes its answer knows how far each chat that isn't in the list was at that moment. */
  #selfAsked(): (said: SelfSaid) => void {
    const away = new Map(this.#store.made ? this.#store.away().map((row): [string, Place] => [row.chat, { seq: row.seq, count: row.count }]) : []);
    return (said) => this.#selfSaid(said, away);
  }

  #selfSaid(said: SelfSaid, before: ReadonlyMap<string, Place>): void {
    if (!this.#store.made || this.#leaving) {
      return;
    }
    const changed = this.#store.step(() => {
      this.#store.put("self", said);
      const moved = this.#moved(said, before);
      const line = this.#line();
      if (line.waits && said.rotations === line.rotations) {
        this.#store.put("line", { ...line, version: line.version + 1, waits: false });
        this.#store.tellAgain();
      }
      if (this.#self.answered > this.#wantedAfter && said.rotations === line.rotations) {
        this.#store.drop("want");
      }
      this.#endOver();
      return moved;
    });
    for (const { chat } of changed) {
      this.#show(chat);
    }
    if (this.#want() === undefined) {
      this.#raiseHeld();
    }
    this.#go();
  }

  /** The chats an answer takes off the list or puts back in it. For one that stays off, what came before the ask came while the two weren't linked. */
  #moved(said: SelfSaid, before: ReadonlyMap<string, Place>): readonly OwnRow[] {
    const gone = this.#heed(said);
    const back = this.#store.away().filter((row) => this.#linked(row.other) === true);
    for (const row of back) {
      this.#store.comeBack(row.chat);
    }
    for (const row of this.#store.away()) {
      const place = before.get(row.chat);
      if (place !== undefined && this.#linked(row.other) === false) {
        this.#store.stillAway(row.chat, place);
      }
    }
    const blocked = this.#store.shownWith(said.blocks).filter((row) => this.#blocked(row.other));
    for (const row of [...blocked, ...gone]) {
      this.#store.leave(row.chat);
    }
    return [...back, ...blocked, ...gone];
  }

  /** Lets go of what was said of an account once an answer is new enough to know better, and gives the chats of contacts that turn out to be removed. */
  #heed(said: SelfSaid): OwnRow[] {
    const gone: OwnRow[] = [];
    for (const { account, contact, contactAt, block, blockAt } of this.#store.words()) {
      if (contact !== undefined && said.askedAt >= contactAt + CONTACT_WORD_MS[contact]) {
        this.#store.sayContact(account, undefined, 0);
        const row = contact === "missing" ? this.#store.rowWith(account) : undefined;
        if (row !== undefined && row.away === undefined && !row.kept && this.#linked(account) === false) {
          gone.push(row);
        }
      }
      if (block !== undefined && said.askedAt >= blockAt + WORD_STANDS_MS) {
        this.#store.sayBlock(account, undefined, 0);
      }
    }
    return gone;
  }

  #want(): Want | undefined {
    return this.#store.get("want") as Want | undefined;
  }

  /** An answer to an ask from now on is wanted, at `due` at the latest. */
  #wants(due: number, turned = false): void {
    const kept = this.#want();
    this.#wantedAfter = this.#self.asks;
    this.#store.put("want", {
      due: Math.min(due, kept?.due ?? due),
      tries: turned ? 0 : (kept?.tries ?? 0),
      turned: turned || kept?.turned === true,
    } satisfies Want);
  }

  async #askWanted(): Promise<void> {
    const answered = await this.#self.ask();
    const want = this.#want();
    if (want !== undefined) {
      const { tries, turned } = want;
      // Answered, and still wanted: the ask was out before what wants it.
      const due = answered ? this.#self.earlyAt() : againAt(this.#host.now(), tries, turned ? 1000 : SELF_EARLY_MS);
      this.#store.put("want", { due, tries: answered ? tries : tries + 1, turned } satisfies Want);
    }
  }

  // Who is a contact.

  /** Whether the two are linked: what was said here since the backend's answer comes first. Undefined when neither says. */
  #linked(account: string): boolean | undefined {
    const contact = this.#store.word(account)?.contact;
    if (this.#blocked(account) || contact === "removed") {
      return false;
    }
    const named = this.#self.said?.contacts?.has(account);
    // An answer from before the link ended names it still.
    return named === true && contact === "again" ? undefined : named;
  }

  #blocked(account: string): boolean {
    const block = this.#store.word(account)?.block;
    return block === undefined ? this.#self.said?.blocks.has(account) === true : block === "blocked";
  }

  #leaves(row: OwnRow | undefined, leaves: boolean): void {
    if (row !== undefined && row.away === undefined && leaves) {
      this.#store.leave(row.chat);
    }
  }

  /** A device blocked the account, or lifted that. A block ends the link and lifting it makes none, so what came until now came while the two weren't linked. */
  #blockSaid(account: string, row: OwnRow | undefined, blocked: boolean): void {
    const now = this.#host.now();
    if (!blocked && this.#blocked(account) && this.#store.word(account)?.contact !== "removed") {
      this.#store.sayContact(account, "again", now);
    }
    this.#store.sayBlock(account, blocked ? "blocked" : "unblocked", now);
    this.#leaves(row, blocked);
    if (row?.away !== undefined) {
      this.#store.stillAway(row.chat, row);
    }
  }

  /** A device added the contact. The chat is in the list again once the backend names them: another device's old list may be what added it. */
  #linkedAgain(account: string, row: OwnRow | undefined): void {
    const contact = this.#store.word(account)?.contact;
    if (contact !== "again") {
      this.#store.sayContact(account, contact === "removed" ? "again" : undefined, this.#host.now());
    }
    if (row !== undefined) {
      this.#store.setKept(row.chat, false);
    }
    if (row?.away !== undefined) {
      this.#wants(this.#self.earlyAt());
    }
  }

  // The rows.

  /**
   * Makes the row of a chat that has none (rule 29), by the last answer of the backend's: without the contact there it starts off the list. The two may have linked a
   * moment ago, so the backend is asked again after, unless that answer was asked for since the chat came. All of it goes the same way with the contact there and
   * without, since the other person would see a removal or a block by what the chat is answered, or by when. Only with no answer at all is one waited for. False
   * when it made none.
   */
  async #rowFor(chat: string, other: string): Promise<boolean> {
    const { asks } = this.#self;
    if (this.#self.said === undefined) {
      await this.#self.early();
    }
    if (this.#self.unknown) {
      return false;
    }
    const { said } = this.#self;
    if (said === undefined) {
      throw new Error("the backend hasn't answered yet");
    }
    this.#staying();
    this.#make();
    const pause = this.#see();
    if (this.#store.row(chat) !== undefined) {
      return false;
    }
    const linked = this.#linked(other);
    // (an answer of a backend older than the contacts says of nobody that they aren't one)
    const away = linked === false || (linked === undefined && said.contacts !== undefined);
    const asksAgain = this.#self.answered <= asks;
    this.#store.step(() => {
      this.#store.add(chat, other, { at: this.#host.now(), away, line: this.#line().version, pause: pause.changed });
      if (asksAgain) {
        this.#wants(this.#self.earlyAt());
      }
    });
    if (asksAgain) {
      this.#go();
    }
    return true;
  }

  #rowSaid(row: OwnRow): ChatAnyListRow {
    return row.group === undefined ? this.#store.listed(row, this.#muted(row.other)) : this.#store.listedGroup(row, row.group);
  }

  #show(chat: string): void {
    const sockets = this.#host.sockets(LIST_TAG);
    const row = sockets.length === 0 ? undefined : this.#store.row(chat);
    if (row !== undefined) {
      const frame = JSON.stringify({ type: "row", ...this.#rowSaid(row) } satisfies ChatAnyListFrame);
      // An older build never meets a group's row (rule 53).
      for (const socket of sockets.filter((each) => row.group === undefined || this.#knowsGroups(each))) {
        trySend(socket, frame);
      }
    }
  }

  #knowsGroups(socket: WebSocket): boolean {
    const kept: unknown = socket.deserializeAttachment();
    return typeof kept === "object" && kept !== null && "groups" in kept && kept.groups === true;
  }

  #read(row: OwnRow, mark: Place): void {
    if (mark.seq > row.read.seq) {
      this.#store.read(row.chat, mark);
    }
  }

  /** A device takes the chat off the list, or puts it back: against a removal, one still to come too, and not against a block (the home spec, rule 79). */
  #hide(row: OwnRow, hidden: boolean): void {
    this.#store.step(() => {
      if (row.hidden !== hidden) {
        this.#store.setHidden(row.chat, hidden);
      }
      this.#store.setKept(row.chat, !hidden);
      if (!hidden && row.away !== undefined && !this.#blocked(row.other)) {
        this.#store.comeBack(row.chat);
      }
    });
  }

  #muted(other: string): boolean {
    const account = decodeBase64url(other);
    return account !== undefined && this.#host.muted(account);
  }

  /** The person's one mute of an account. A relay's is replaced by the computer's list when it next connects, so one set here is kept to be set again. */
  async #mute(account: string, muted: boolean): Promise<boolean> {
    const done = await this.#host.mute(account, muted);
    if (done && this.#host.relay) {
      this.#store.sayMuted(account, muted);
    }
    return done;
  }

  // The passes.

  /** Which pass is due (rules 6 and 7), by an answer of the backend's that is new enough; by the last one while the backend is out of reach. */
  async #due(chat: string, other: string): Promise<PassKind | OwnChatRefusal> {
    await this.#self.upTo(this.#linked(other) === true ? SELF_FRESH_MS : SELF_EARLY_MS);
    // An answer of a backend older than the contacts says of nobody that they aren't one.
    if (this.#self.said?.contacts === undefined || this.#leaving) {
      return "unavailable";
    }
    this.#see();
    const listed = this.#store.row(chat) !== undefined;
    const can = this.#can(other, listed);
    return !listed && can === "send" && this.#store.count() >= MAX_ROWS ? "too_many_chats" : can;
  }

  /**
   * Which pass is due with `other`, or in a group, whose own name `other` then is: there no contact is asked for (rule 38). Whoever asks passed rule 6's steps 3
   * and 4 already: a full device, or from 1.7 a web device that stands.
   */
  #can(other: string, listed: boolean): PassKind | "no_contact" {
    const { said } = this.#self;
    return passKind({
      contact: isGroupName(other) || this.#linked(other) === true,
      restricted: said?.restricted !== false,
      terms: said?.terms === true,
      listed,
    });
  }

  #listed(device: string): boolean {
    return this.#reach(device) > this.#host.now();
  }

  /**
   * Until when a device may hold a pass (rules 6 and 8): a full device the newest head lists for as long as it does; from 1.7 a web device it lists until its
   * entry's `until`, and not at all once its retire is recorded; any other device not at all.
   */
  #reach(device: string): number {
    const id = decodeBase64url(device);
    if (id === undefined) {
      return 0;
    }
    if (this.#host.keys.fullDevice(id)) {
      return Number.POSITIVE_INFINITY;
    }
    const entry = this.#host.keys.webEntry(id);
    return entry === undefined || this.#host.retired(device) ? 0 : entry.until;
  }

  /**
   * Gives a pass, a group's with `other` its own name. A group's `make` keeps a place among the person's groups in the step that counts them, before the chat's
   * object is told, so two makes at once can't pass 50 (rule 52); it stands as long as the pass, and goes when the chat's object didn't take it.
   */
  async #place(chat: string, other: string, asker: Asker, kind: PassKind, make = false): Promise<ChatPassGiven | PassRefused | "ended"> {
    const { device } = asker;
    // A word that ended an earlier pass here and wasn't heard yet would end this one too, so it goes first.
    if (!(await this.#tells.settled(chat, device))) {
      return { code: "unavailable" };
    }
    this.#make();
    const now = this.#host.now();
    // A web device's ends at its entry's `until` too, so none goes past it (rule 8); a device that stands no more gets none.
    const until = Math.min(now + CHAT_PASS_MS, this.#reach(device));
    if (until <= now) {
      return "ended";
    }
    const place = make ? this.#store.keepPlace(chat, until + PLACE_MS, now, MAX_GROUPS) : undefined;
    if (place === "full") {
      return { code: "too_many_groups" };
    }
    const pass = crypto.getRandomValues(new Uint8Array(32));
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", pass));
    this.#store.givePass({ chat, device, other, until }, kind, now);
    const placed: PlacedPass = isGroupName(chat)
      ? { hash, account: this.#account, chat, device, kind, until, ...(make ? { make: true } : {}) }
      : { hash, account: this.#account, other, device, kind, until };
    const heard = await this.#host
      .chat(chat)
      .placePass(placed)
      .catch((error: unknown) => errorName(error));
    if (typeof heard === "string" || !heard.ok) {
      if (place === "kept") {
        this.#store.dropPlace(chat);
      }
      this.#host.log("chats.pass", { ok: false, code: typeof heard === "string" ? heard : heard.code });
      return { code: refusedBy(chat, heard) };
    }
    // Both looked at again, now that the chat has it: a pass that rests on the device or the contact no more was ended, here or by what came meanwhile (`#endOver`).
    // A lock-out from before the pass was written down ended nothing, so its count is looked at too.
    this.#see();
    if (this.turnedSince(asker) || !this.#store.holdsPass(chat, device, kind, this.#host.now()) || this.#leaving) {
      this.#store.endPasses(chat, device, until);
      this.#go();
      return "ended";
    }
    return { chat, pass: encodeBase64url(pass), can: kind, until };
  }

  /**
   * Ends the passes that rest on nothing any more (rule 8): of a device the newest head doesn't list, from 1.7 of a web device whose retire was recorded or that
   * would outlast its entry's `until`, and the sending ones of a person who may not send there.
   */
  #endOver(all = false): void {
    for (const { chat, device, other, sends, until } of this.#store.passes(this.#host.now())) {
      const sending = sends > this.#host.now() && this.#can(other, true) !== "send";
      if (all || sending || until > this.#reach(device)) {
        this.#store.endPasses(chat, device, until);
      }
    }
  }

  // The alerts.

  /**
   * Rule 32: asks for one, unless the chat isn't in the list, is hidden, muted or open on a device, or its sender had enough of them in the hour. The same in the
   * cloud and in a relay, with the computer on or off.
   */
  async #alert(bell: ChatBell): Promise<void> {
    // What no answer of the backend's changes goes first: such a bell never rings, and asks the backend nothing.
    if (bell.alert === undefined || bell.open || this.#neverRings(this.#store.row(bell.chat)) || (await this.#heldForSelf(bell))) {
      return;
    }
    const row = this.#store.row(bell.chat);
    if (row === undefined || this.#neverRings(row)) {
      return;
    }
    if (row.away !== undefined && !this.#blocked(row.other)) {
      // They may have linked again since the backend was last asked: its next answer says so (`#askAt`).
      this.#hold(bell);
      await this.run();
      return;
    }
    if (row.away !== undefined || !this.#store.alerts(row.other, this.#host.now(), SENDER_ALERTS, HOUR_MS)) {
      return;
    }
    await this.#notify(bell.chat, bell.seq, bell.alert);
  }

  /** A direct chat's bell that rings for nothing the backend could say: no row, or a chat the person hid or muted. Undefined counts as never. */
  #neverRings(row: OwnRow | undefined): boolean {
    return row === undefined || row.hidden || this.#muted(row.other);
  }

  /** Keeps the newest bell of its chat until the backend answers, from now. */
  #hold(bell: ChatBell): void {
    this.#held.set(bell.chat, { bell, at: this.#host.now() });
  }

  /**
   * Rule 32 from 1.6: the backend is asked again before a bell's alert is decided, when its answer is more than `SELF_FRESH_MS` old, so that a block, an unblock or a
   * removal that reached it and not this object counts, though no device's nudge came (rule 25). The newest bell of each chat waits in memory for that answer
   * (`#raiseHeld`): it is sealed. True when it waits.
   */
  async #heldForSelf(bell: ChatBell): Promise<boolean> {
    if (this.#self.fresh(SELF_FRESH_MS) || this.#host.backend === undefined) {
      return false;
    }
    this.#hold(bell);
    this.#wants(this.#self.earlyAt());
    await this.run();
    return true;
  }

  /**
   * The bells that wait for the backend's answer, once it came: a chat's that is in the list rings now, by what that answer says, unless it waited past `HELD_MS`,
   * as while the backend was out of reach; then it is dropped.
   */
  #raiseHeld(): void {
    const now = this.#host.now();
    for (const [chat, { bell, at }] of [...this.#held]) {
      this.#held.delete(chat);
      if (now - at > HELD_MS || now < at) {
        this.#host.log("chats.alert", { ok: false, code: "held_too_long" });
      } else if (this.#store.row(chat)?.away === undefined) {
        this.#host.keepAlive(isGroupName(chat) ? this.#groupAlert(bell) : this.#alert(bell));
      }
    }
  }

  /** Asks for the notification, and once or twice more when the backend is out of reach, unless a newer message rang meanwhile with an alert of its own. */
  async #notify(chat: string, seq: number, alert: Uint8Array): Promise<void> {
    for (let tries = 0; tries < ALERT_TRIES; tries += 1) {
      if (tries > 0) {
        await this.#host.wait(againAt(0, tries - 1));
      }
      if (this.#store.row(chat)?.heard !== seq) {
        return;
      }
      const answer = await this.#host.backend?.notifyChat(encodeBase64url(alert)).catch(() => ({ ok: false, status: 0, code: "unreachable" }) as const);
      this.#host.log("chats.alert", answer?.ok === true ? { ok: true } : { ok: false, code: answer?.code ?? "no_backend" });
      if (answer === undefined || answer.ok || (answer.status > 0 && answer.status < 500)) {
        return;
      }
    }
  }

  // A group's bells, and its passes.

  /**
   * A bell of a group's (rules 31 and 50). Only a member is rung, so a row that was lost comes back as a member's. A bell changes no standing: one for a row that
   * isn't a member's is late, or early for a join whose word is on its way, and changes nothing. The first bell since they joined counts what came before it as
   * read: it was before their time, and none of it rang for them.
   */
  async #groupRings(bell: ChatBell): Promise<void> {
    const { chat, account, sender, seq, at } = bell;
    this.#inGroup(chat, account);
    if (sender === this.#account || decodeBase64url(sender)?.length !== 32) {
      throw new Error("a bell from nobody else");
    }
    if (this.#leaving || !(await this.#chained())) {
      return;
    }
    this.#make();
    if (this.#store.row(chat) === undefined) {
      this.#store.addGroup(chat, "member", {}, this.#host.now());
      this.#go();
    }
    const row = this.#store.row(chat);
    if (row?.group?.standing !== "member" || seq <= row.heard) {
      return;
    }
    const first = row.group.fresh;
    this.#store.step(() => {
      if (first) {
        this.#store.heardFirst(chat);
        this.#read(row, { seq: seq - 1, count: 0 });
      }
      this.#store.heard(chat, { seq, at, count: 0 });
    });
    this.#show(chat);
    // Decided once this is answered, as a direct chat's.
    this.#host.keepAlive(this.#groupAlert(bell));
  }

  /**
   * Rule 50: as rule 32 says, the backend's answer about the account asked for again first when it is old, and by the person's own setting for the group; none for a
   * sender they blocked, and none while they aren't a member. The same in a relay.
   */
  async #groupAlert(bell: ChatBell): Promise<void> {
    // What no answer of the backend's changes goes first, as in `#alert`.
    if (bell.alert === undefined || bell.open || this.#groupNeverRings(bell) || (await this.#heldForSelf(bell))) {
      return;
    }
    if (this.#groupNeverRings(bell) || this.#blocked(bell.sender)) {
      return;
    }
    if (this.#store.alerts(bell.sender, this.#host.now(), SENDER_ALERTS, HOUR_MS)) {
      await this.#notify(bell.chat, bell.seq, bell.alert);
    }
  }

  /** A group's bell that rings for nothing the backend could say: no row, the person no member, the group hidden, or its `alerts` against it (rule 50). */
  #groupNeverRings(bell: ChatBell): boolean {
    const row = this.#store.row(bell.chat);
    const group = row?.group;
    return row === undefined || group?.standing !== "member" || row.hidden || !groupAlerts(group.alerts, bell.mentioned === true);
  }

  /**
   * Which pass a group is due (rules 38 and 52), by an answer of the backend's that is new enough: one whose row has the person invited or a member, or a `make`
   * for a name the list hasn't got, which is a sending pass or none. `not_found` otherwise.
   */
  async #groupDue(chat: string, make: boolean): Promise<GroupDue | OwnChatRefusal> {
    await this.#self.upTo(SELF_FRESH_MS);
    if (this.#self.said === undefined || this.#leaving) {
      return "unavailable";
    }
    this.#see();
    const row = this.#store.row(chat);
    const standing = row?.group?.standing;
    const makes = make && row === undefined;
    if (!makes && standing !== "invited" && standing !== "member") {
      return "not_found";
    }
    const can = this.#can(chat, !makes);
    if (can !== "send" && can !== "read") {
      return can;
    }
    return makes && this.#store.count() >= MAX_ROWS ? "too_many_chats" : { kind: can, make: makes };
  }

  // Inside.

  /** Whether this object holds its account's chain, read from the backend when it has none: false only when the backend holds no such account. */
  async #chained(): Promise<boolean> {
    const { keys } = this.#host;
    if (await keys.loadChain(this.#host.heads())) {
      return true;
    }
    if (keys.accountUnknown) {
      return false;
    }
    throw new Error("no chain to answer from");
  }

  /**
   * The tables, made with the first thing to keep; what the backend said before is kept from then on, and the count of lock-outs, so that the next one is known for one
   * (`#see`), whatever made them.
   */
  #make(): void {
    if (!this.#store.made) {
      this.#store.make();
      if (this.#host.keys.pin() !== undefined) {
        this.#store.put("line", this.#line());
      }
      if (this.#self.said !== undefined) {
        this.#store.put("self", this.#self.said);
      }
    }
  }

  /**
   * Rule 29's bound on open invites: past `OPEN_INVITES`, some end here, until a word of the group's says otherwise. First those from someone the person blocked,
   * then those from whoever invited them most, the oldest first within each; never one whose join holds a place. Their passes and places go with them.
   */
  #endInvitesPast(now: number): string[] {
    const open = this.#store.openInvites(now);
    const spare = open.filter((each) => !each.placed).sort((one, other) => one.at - other.at || (one.chat < other.chat ? -1 : 1));
    const ended: string[] = [];
    for (let past = open.length - OPEN_INVITES; past > 0 && spare.length > 0; past -= 1) {
      const end = inviteToEnd(spare, (by) => this.#blocked(by));
      spare.splice(spare.indexOf(end), 1);
      this.#endPassesIn(end.chat);
      this.#store.endHere(end.chat, now);
      ended.push(end.chat);
    }
    return ended;
  }

  /** Ends the device's passes in a group the person is out of: its object ended them already, and this is told it again (rule 43). */
  #endPassesIn(chat: string): void {
    for (const pass of this.#store.passes(this.#host.now()).filter((each) => each.chat === chat)) {
      this.#store.endPasses(chat, pass.device, pass.until);
    }
  }

  /** A group's call that names another account, or a name that isn't a group's, is a fault of the caller's. */
  #inGroup(chat: string, account: string): void {
    if (account !== this.#account || !isGroupName(chat) || !isChatName(chat)) {
      throw new Error("asked for another account's group");
    }
  }

  /** A call that names another account, or a chat that isn't the two people's, is a fault of the caller's. */
  #named(chat: string, account: string, other: string): void {
    const peer = decodeBase64url(other);
    if (account !== this.#account || peer?.length !== 32 || this.#host.keys.directChat(peer) !== chat) {
      throw new Error("asked for another account's chat");
    }
  }

  #staying(): void {
    if (this.#leaving) {
      throw new Error("the account is being deleted");
    }
  }

  /** Asks and tells what is due now, off the path of what called. */
  #go(): void {
    const work = this.run();
    // After it began, so the alarm stands for what this event leaves undone, and isn't set for what is on its way.
    this.#schedule();
    this.#host.keepAlive(work);
  }

  #schedule(): void {
    const due = this.due();
    if (due !== undefined) {
      this.#host.wake(due);
    }
  }
}

/** A statement of the account's line as the backend gave it. */
function statementOf(text: string): Uint8Array {
  const statement = decodeBase64url(text);
  if (statement === undefined) {
    throw new Error("a line statement that isn't base64url");
  }
  return statement;
}

/** What a device is told when the chat's object took no pass: in a group, one that holds the person no more says so (rule 38); anything else is a fault. */
function refusedBy(chat: string, heard: ChatHeard | string): OwnChatRefusal {
  const gone = typeof heard !== "string" && !heard.ok && (heard.code === "not_found" || heard.code === "gone");
  return gone && isGroupName(chat) ? "not_found" : "unavailable";
}

/**
 * Whether a word changes a group's row: newer than it (`standingIsNewer`), and saying something else of it. A word of the group's own about the same invite takes
 * the place of an end this object set (`OPEN_INVITES`), but for that invite told again.
 */
function standingChanges(row: OwnGroup, standing: OwnGroup["standing"], word: GroupWord): boolean {
  const overHere = row.endedHere && word.invite === row.invite && standing !== "invited";
  const newer = overHere || standingIsNewer(row, { standing, invite: word.invite });
  const other =
    row.standing !== standing || row.endedHere || (word.invite !== undefined && word.invite !== row.invite) || (word.by !== undefined && word.by !== row.by);
  return newer && other;
}

/** Which spare open invite ends first (`OPEN_INVITES`), of those oldest first: one from someone the person blocked, else the oldest of whoever invited them most. */
function inviteToEnd(spare: readonly OpenInvite[], blocked: (by: string) => boolean): OpenInvite {
  const first = spare.find(({ by }) => by !== undefined && blocked(by));
  if (first !== undefined) {
    return first;
  }
  const counts = new Map<string | undefined, number>();
  for (const { by } of spare) {
    counts.set(by, (counts.get(by) ?? 0) + 1);
  }
  const most = Math.max(...counts.values());
  return spare.find(({ by }) => counts.get(by) === most) ?? (spare[0] as OpenInvite);
}
