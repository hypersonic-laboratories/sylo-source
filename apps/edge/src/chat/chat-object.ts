// `Chat`: the object of one chat between two people, or from 1.1 of a group of up to 20, nobody's (docs/specs/chats/v1.md). It keeps their sealed messages,
// sealed key sets and signed card and member entries in one order, and holds nothing that opens any of them: every check it makes, the core makes from public
// keys and hashes (AGENTS.md, pillar 5). No Sylo has a part in it. A group's own decisions are ./group-rules.ts's; the same class keeps both kinds, by the name.
//
// - **Who asks.** A device shows a pass that its person's own object placed here (rules 5 to 8), and nothing else about itself.
// - **One step.** A request is decided and stored in one transaction with nothing awaited in it, so two devices at once are taken in turn and a restart leaves
//   the whole of a step or none. What must be asked of a person's own object is asked first, and the step then runs again from the start.
// - **What is owed.** What the two own objects must hear is stored in the same transaction as what caused it, and told until they answer (rules 15, 26 and 31).
//
// Closed on production and on a standalone server, in code (rule 4). Logs hold a route, a status and a code (./routes.ts), and what was owed with an error's name.
import { DurableObject } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import {
  CHAT_PAGE,
  CHAT_PASS_MS,
  CHAT_PING,
  CHAT_PONG,
  type ChatFrame,
  type ChatKeysPage,
  type ChatLogPage,
  type ChatNotesPage,
  type ChatNow,
  type ChatPage,
  type ChatRemovalsPage,
  type ChatState,
  type ChatTaken,
  chatCloseCodes,
  chatEntriesSchema,
  chatGroupEntriesSchema,
  chatGroupSendSchema,
  chatGroupUnopenedSchema,
  chatRemovalSchema,
  chatSendSchema,
  chatUnopenedSchema,
} from "@sylo/protocol/chat";
import { isWebSocketUpgrade } from "../connect.ts";
import { cryptoEnvironment, offersChats, readDeployment } from "../env.ts";
import { errorName, logEvent } from "../log.ts";
import { CHAT_MS } from "../object-limits.ts";
import { serverIdentityFor } from "../services/choose.ts";
import { instanceOptions } from "../services/services.ts";
import { answeringCloseCode, trySend } from "../sockets.ts";
import { syloStub } from "../sylo.ts";
import type { SyloEnv } from "../sylo-env.ts";
import { answering } from "../within.ts";
import {
  AskFirst,
  admitEntries,
  admitRemoval,
  admitSend,
  BELL_GAP_MS,
  type ChatView,
  checkEnvelope,
  heardLine,
  type LogDraft,
  type Member,
  otherThan,
  PASS_REQUESTS,
  PAUSED_ASK_MS,
  Refused,
  stateFor,
  unopenedCounts,
} from "./chat-rules.ts";
import { ChatStore, type KeptPass, type Owed, type PageOf } from "./chat-store.ts";
import { type ChatRouteName, chatAnswer, chatRefusal, chatRouteOf, isChatName, isGroupName, shownPass } from "./chat-wire.ts";
import {
  AskJoin,
  admitGroupEntries,
  admitGroupSend,
  checkNote,
  type GroupAsking,
  type GroupDraft,
  type GroupPerson,
  groupLogLimit,
  groupStateFor,
  groupUnopened,
  INVITE_MS,
  lastCarried,
  liveMembers,
  noteNeeded,
  standingOf,
} from "./group-rules.ts";
import {
  type AccountLine,
  type AccountSaid,
  type ChatApi,
  type ChatCloseApi,
  type ChatHeard,
  type ChatOwnApi,
  type GroupOwnApi,
  type GroupStanding,
  LINE_FRESH_MS,
  type PlacedPass,
} from "./own-object.ts";

/** The first gap before something owed is told again; each one after is twice as long, up to the last. */
const RETRY_MS = 1000;
const LONGEST_RETRY_MS = 3_600_000;

/** How long a socket that said nothing counts as a device with the chat open: twice the time between two `ping`s. */
const OPEN_MS = 60_000;

const HEARD = { ok: true } as const satisfies ChatHeard;

/** How many rows a group keeps of accounts its log doesn't name yet, from asks about entries to come: one for each person it could invite. */
const PENDING_ROWS = 20;

/** How long a group that is over goes on telling its people where they stand before it is wiped all the same (rule 43). */
const CLOSE_OUT_MS = 2_592_000_000;

/** What a step did: its answer, the frames it shows everyone (or one person, `to`), and the accounts whose sockets it ends. */
interface Done<T> {
  readonly answer: T;
  readonly frames?: readonly { readonly to?: string; readonly frame: ChatFrame }[];
  readonly ends?: string | readonly string[];
}

/** What a socket keeps through the object's sleep. */
interface LiveSocket {
  readonly until: number;
  /** When it was opened. */
  readonly at: number;
}

const accountTag = (account: string): string => `a:${account}`;
const deviceTag = (account: string, device: string): string => `d:${account}:${device}`;
/** The sockets that are shown everything: all of a direct chat's, and a group's opened under a member's pass. An invited one gets the log alone (rule 38). */
const SEES_ALL = "m";

/** The frames an invited account's socket is shown: the log, the marks and the state (rule 38). */
const LOG_FRAMES: readonly ChatFrame["type"][] = Object.freeze(["now", "entries", "gone", "closed", "state"]);
const owedKey = ({ account, what }: Pick<Owed, "account" | "what">): string => `${what}:${account}`;

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

const isAccount = (account: unknown): account is string => typeof account === "string" && decodeBase64url(account)?.length === 32;
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function isPass(pass: PlacedPass): boolean {
  const { hash, device, kind, until } = pass;
  return hash instanceof Uint8Array && hash.length === 32 && decodeBase64url(device)?.length === 16 && (kind === "send" || kind === "read") && isCount(until);
}

/** The frames of entries that were stored, a run in one frame. */
function entryFrames(draft: LogDraft): { readonly frame: ChatFrame }[] {
  return draft.runs.map(({ entries }) => ({
    frame: { type: "entries", n: entries[0]?.n ?? 0, entries: entries.map(({ entry }) => encodeBase64url(entry)) },
  }));
}

function jsonOf(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    // (not JSON: no body of ours is `undefined`, so its check refuses it)
    return undefined;
  }
}

/** What reads a body: one of the protocol's schemas. */
interface Reads<T> {
  safeParse(value: unknown): { readonly success: true; readonly data: T } | { readonly success: false };
}

/** A body's members, or `invalid_request`. */
function parsed<T>(schema: Reads<T>, body: string): T {
  const read = schema.safeParse(jsonOf(body));
  if (!read.success) {
    throw new Refused("invalid_request");
  }
  return read.data;
}

const DECIMAL = /^(?:0|[1-9][0-9]{0,15})$/;

/** A query of exactly these numbers, each at most once. */
function numbers<K extends string>(query: URLSearchParams, names: readonly K[]): Partial<Record<K, number>> {
  const read: Partial<Record<K, number>> = {};
  for (const [key, value] of query) {
    const name = names.find((each) => each === key);
    const number = Number(value);
    if (name === undefined || read[name] !== undefined || !DECIMAL.test(value) || !Number.isSafeInteger(number)) {
      throw new Refused("invalid_request");
    }
    read[name] = number;
  }
  return read;
}

function pageOf(query: URLSearchParams): PageOf {
  const { before, after, limit = CHAT_PAGE } = numbers(query, ["before", "after", "limit"]);
  if ((before !== undefined && after !== undefined) || limit < 1 || limit > CHAT_PAGE) {
    throw new Refused("invalid_request");
  }
  return { before, after, limit };
}

export class Chat extends DurableObject<SyloEnv> implements ChatApi, ChatCloseApi {
  readonly #store: ChatStore;
  /** Whether this chat is a group, by its name (rule 38). */
  readonly #group: boolean;
  #crypto: SyloCrypto | undefined;
  /** When the alarm is set for, as far as this life of the object knows. */
  #alarmAt: number | undefined;
  /** What is being told right now, so that nothing is told twice at once. */
  readonly #telling = new Set<string>();
  /**
   * The asks on their way (rule 15), one for each account, which everything that waits for one shares. One whose time ran out is let go with its answer, so an older
   * answer is never heard after a newer one.
   */
  readonly #asking = new Map<string, Promise<boolean>>();
  /** When each own object last answered, and when an ask of it last failed. A restart forgets both, which costs one more ask. */
  readonly #answeredAt = new Map<string, number>();
  readonly #failedAt = new Map<string, number>();
  /** When each paused member's own object was last asked again for a message refused for that pause (rule 17). A restart forgets it, which costs one more ask. */
  readonly #pauseAskedAt = new Map<string, number>();

  constructor(ctx: DurableObjectState, env: SyloEnv) {
    super(ctx, env);
    this.#group = isGroupName(ctx.id.name ?? "");
    this.#store = new ChatStore(
      ctx.storage,
      ctx.id.name ?? "",
      () => this.#core(),
      () => this.storedBytes(),
      this.#group,
    );
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(CHAT_PING, CHAT_PONG));
  }

  /** The bytes this object's storage takes, for rule 33's bound of the object. */
  protected storedBytes(): number {
    return this.ctx.storage.sql.databaseSize;
  }

  #core(): SyloCrypto {
    this.#crypto ??= SyloCrypto.instantiate(
      cryptoModule,
      instanceOptions(cryptoEnvironment(readDeployment(this.env.SYLO_ENV), this.env) ?? "local", { serverIdentity: serverIdentityFor(this.env) }),
    );
    return this.#crypto;
  }

  #offered(): boolean {
    return offersChats(readDeployment(this.env.SYLO_ENV));
  }

  /** A person's own object, held to `CHAT_MS` a call. */
  #own(account: string): ChatOwnApi & GroupOwnApi {
    return answering(syloStub(this.env, `${account}.main`) as unknown as ChatOwnApi & GroupOwnApi, CHAT_MS, "chat.own");
  }

  // What a person's own object tells the chat (`ChatApi`).

  async placePass(pass: PlacedPass): Promise<ChatHeard> {
    if (!this.#offered()) {
      return { ok: false, code: "not_available" };
    }
    if (this.#group) {
      return await this.#placeGroupPass(pass);
    }
    const { other: otherAccount } = pass;
    const [account, other] = [pass.account, otherAccount].map((each) => (isAccount(each) ? decodeBase64url(each) : undefined));
    const named = account === undefined || other === undefined ? undefined : this.#core().directChat(account, other);
    if (named?.ok !== true || named.chat !== this.ctx.id.name || otherAccount === undefined) {
      return { ok: false, code: "not_found" };
    }
    if (!isPass(pass)) {
      return { ok: false, code: "invalid_request" };
    }
    const now = Date.now();
    if (!this.#store.made) {
      this.#store.make([pass.account, otherAccount], now);
    }
    return await this.#commit((view): Done<ChatHeard> => {
      if (view.members.some((member) => member.account === pass.account && member.gone)) {
        return { answer: { ok: false, code: "gone" } };
      }
      this.#store.placePass({ ...pass, until: Math.min(pass.until, now + CHAT_PASS_MS) });
      return { answer: HEARD };
    });
  }

  /**
   * Rule 38: a group takes a pass for a member, or an invited account whose invite stands, by its log, and keeps which. A name with no log takes one pass alone, a
   * first one its own object said `make` for; its first request must make the group, and when the pass ends with none the object keeps nothing.
   */
  async #placeGroupPass(pass: PlacedPass): Promise<ChatHeard> {
    const name = this.ctx.id.name ?? "";
    if (pass.chat !== name || !isChatName(name) || !isAccount(pass.account)) {
      return { ok: false, code: "not_found" };
    }
    if (!isPass(pass)) {
      return { ok: false, code: "invalid_request" };
    }
    const now = Date.now();
    const placed = { ...pass, until: Math.min(pass.until, now + CHAT_PASS_MS) };
    if (!this.#store.made) {
      if (pass.make !== true) {
        return { ok: false, code: "not_found" };
      }
      this.#store.make([pass.account], now);
    }
    if (this.#store.over) {
      return { ok: false, code: "not_found" };
    }
    return await this.#commit((view): Done<ChatHeard> => {
      const hash = encodeBase64url(pass.hash);
      if (view.log === undefined) {
        // One pass alone, and the same one placed again when its first answer was lost.
        if (this.#store.hasPass(hash) || (pass.make === true && this.#store.passCount() === 0 && view.members.some((m) => m.account === pass.account))) {
          this.#store.placePass(placed);
          return { answer: HEARD };
        }
        return { answer: { ok: false, code: "not_found" } };
      }
      if (view.members.some((member) => member.account === pass.account && member.gone)) {
        return { answer: { ok: false, code: "gone" } };
      }
      const standing = standingOf(view.log, pass.account, now);
      if (standing === undefined) {
        return { answer: { ok: false, code: "not_found" } };
      }
      this.#store.placePass(placed, standing === "invited");
      return { answer: HEARD };
    });
  }

  /** Rule 51: a reviewer closed the group, and the backend told the edge (`edge_close`). Set once, the same again, and nothing for a name with no group. */
  async closeGroup(): Promise<ChatHeard> {
    if (!this.#offered()) {
      return { ok: false, code: "not_available" };
    }
    if (!this.#group) {
      return { ok: false, code: "not_found" };
    }
    if (!this.#store.made) {
      return HEARD;
    }
    return await this.#commit((view): Done<ChatHeard> => {
      if (view.closed) {
        return { answer: HEARD };
      }
      this.#store.setClosed();
      return { answer: HEARD, frames: [{ frame: { type: "closed" } }] };
    });
  }

  endPasses({ account, device }: { readonly account: string; readonly device?: string }): Promise<ChatHeard> {
    return this.#told(account, () => {
      this.#store.endPasses(account, device);
      this.#endSockets(device === undefined ? accountTag(account) : deviceTag(account, device));
      return { answer: HEARD };
    });
  }

  tellLine({ account, ...line }: { readonly account: string } & AccountLine): Promise<ChatHeard> {
    return this.#told(account, (member) => {
      this.#store.setLine(account, heardLine(member.line, line, false));
      this.#wantNote(account);
      return { answer: HEARD };
    });
  }

  /** Rule 44, step 1: once a member's count of lock-outs is above their newest card's, the group asks their own object for a line note, and waits for it a while. */
  #wantNote(account: string): void {
    const view = this.#store.view();
    const now = Date.now();
    const member = view.members.find((each) => each.account === account);
    if (this.#group && member !== undefined && noteNeeded(view, view.log, account, now)) {
      this.#store.waitForNote(account, member.line.rotations, now);
      this.#store.owe(account, "note", now);
    }
  }

  tellPaused({ account, paused, head }: { readonly account: string; readonly paused: boolean; readonly head: number }): Promise<ChatHeard> {
    return this.#told(account, () => {
      this.#store.setPaused(account, paused, head);
      return { answer: HEARD };
    });
  }

  tellGone({ account }: { readonly account: string }): Promise<ChatHeard> {
    return this.#told(account, (_member, view) => this.#gone(view, account));
  }

  /** One notice of an own object. A chat that was never made, or was wiped, keeps nothing of it, and one about someone else is a fault of the caller's. */
  async #told(account: string, work: (member: Member, view: ChatView) => Done<ChatHeard>): Promise<ChatHeard> {
    if (!this.#offered()) {
      return { ok: false, code: "not_available" };
    }
    if (!this.#store.made) {
      return HEARD;
    }
    return await this.#commit((view) => {
      const member = view.members.find((each) => each.account === account);
      return member === undefined ? { answer: { ok: false, code: "not_found" } } : work(member, view);
    });
  }

  /** Rule 26, once. In a group, rule 46's mark: nobody else is refused, and the mark keeps the epoch that is newest now. */
  #gone(view: ChatView, account: string): Done<ChatHeard> {
    if (view.members.some((member) => member.account === account && member.gone)) {
      return { answer: HEARD };
    }
    if (this.#group) {
      // Only someone the log named is marked: a row kept from an ask about an entry to come marks nobody.
      if (!this.#store.named(account)) {
        return { answer: HEARD };
      }
      const epoch = view.set?.epoch ?? 0;
      this.#store.setGone(account, epoch);
      return { answer: HEARD, frames: [{ frame: { type: "gone", account, epoch } }], ends: account };
    }
    const other = otherThan(view, account);
    this.#store.setGone(account);
    if (!other.gone) {
      this.#store.owe(other.account, "gone", Date.now());
    }
    return { answer: HEARD, frames: [{ to: other.account, frame: { type: "gone" } }], ends: account };
  }

  // A device's requests.

  override async fetch(request: Request): Promise<Response> {
    try {
      return await this.#answer(request);
    } catch (error) {
      if (error instanceof Refused) {
        return chatRefusal(error.code, error.says, error.waitMs);
      }
      throw error;
    }
  }

  async #answer(request: Request): Promise<Response> {
    if (!this.#offered()) {
      throw new Refused("not_available");
    }
    const url = new URL(request.url);
    const named = chatRouteOf(request.method, url.pathname);
    if (named === undefined || named.chat !== this.ctx.id.name) {
      throw new Refused("not_found");
    }
    const pass = await this.#passOf(request);
    if (this.#group) {
      await this.#groupMay(named.route, pass);
    }
    if (named.route === "send" && pass.kind !== "send") {
      throw new Refused("read_only");
    }
    await this.#bothAnswered(this.#group ? pass.account : undefined);
    const body = request.method === "POST" ? await request.text() : "";
    this.#stands(pass);
    if (named.route === "live") {
      return this.#live(request, pass);
    }
    return chatAnswer(200, await this.#reply(named.route, pass, body, url.searchParams));
  }

  /**
   * Rule 38: what a group's pass may ask. An invited account's reads the log and its socket, and puts entries, and anything else is `not_member`. Before the group
   * has a log the one pass it took may only make it: anything else, and the object keeps nothing.
   */
  async #groupMay(route: ChatRouteName, pass: KeptPass): Promise<void> {
    if (this.#store.view().log === undefined && route !== "put_log") {
      this.#endSockets();
      await this.#wipe();
      throw new Refused("not_found");
    }
    if (pass.invited && !(route === "log" || route === "live" || route === "put_log")) {
      throw new Refused("not_member");
    }
  }

  async #reply(route: Exclude<ChatRouteName, "live">, pass: KeptPass, body: string, query: URLSearchParams): Promise<object> {
    switch (route) {
      case "send":
        return this.#group ? await this.#sendInGroup(pass, body) : await this.#send(pass, body);
      case "put_log":
        return this.#group ? await this.#putGroupLog(pass, body) : await this.#putLog(pass, body);
      case "unopened":
        return this.#group ? await this.#unopenedInGroup(pass, body) : await this.#unopened(pass, body);
      case "remove":
        return await this.#remove(pass, body);
      case "messages":
        return { messages: this.#store.messages(pageOf(query), this.#floor(pass.account)), now: this.#now(pass.account) } satisfies ChatPage;
      case "keys":
        return { sets: this.#store.sets(pageOf(query)) } satisfies ChatKeysPage;
      case "removals": {
        const { after = 0 } = numbers(query, ["after"]);
        return { removals: this.#store.removalsAfter(after, this.#floor(pass.account)) } satisfies ChatRemovalsPage;
      }
      case "notes":
        numbers(query, []);
        return { notes: this.#store.notes() } satisfies ChatNotesPage;
      case "log": {
        const { after = 0 } = numbers(query, ["after"]);
        const page = this.#store.entriesAfter(after).map((entry) => encodeBase64url(entry));
        const { log, at } = this.#now(pass.account);
        return { entries: page, newest: log, at } satisfies ChatLogPage;
      }
      default:
        return route satisfies never;
    }
  }

  /** The pass a request shows (rule 5), counted (rule 33): `no_pass` alike for none, one that isn't known and one that ended. */
  async #passOf(request: Request): Promise<KeptPass> {
    const shown = shownPass(request);
    const hash = shown === undefined ? undefined : encodeBase64url(await sha256(shown));
    const now = Date.now();
    const pass = hash === undefined || !this.#store.made ? undefined : this.#store.pass(hash, now);
    if (pass === undefined) {
      throw new Refused("no_pass");
    }
    if (pass.requests >= PASS_REQUESTS) {
      throw new Refused("slow_down", {}, pass.until - now);
    }
    this.#store.countRequest(pass.hash);
    return pass;
  }

  /** Refuses a request whose pass ended while something else was awaited. */
  #stands(pass: KeptPass): void {
    if (!this.#store.made || this.#store.pass(pass.hash, Date.now()) === undefined) {
      throw new Refused("no_pass");
    }
  }

  /** In a group, the `seq` the chat had at the account's newest invite: it is served no message at or before it (rule 42). */
  #floor(account: string): number {
    return this.#group ? (this.#store.view().group?.people[account]?.inviteSeq ?? 0) : 0;
  }

  /**
   * Decides and stores one request (rules 9 and 13). When it hangs on what an own object says now, that is asked, once for each, and the step runs again: rule 13's
   * line, or in a group whether a `join` may be (rule 42).
   */
  async #step<T>(
    pass: KeptPass,
    work: (view: ChatView, asking: GroupAsking) => Done<T>,
    asked: ReadonlySet<string> = new Set(),
    joined: ReadonlySet<string> = new Set(),
  ): Promise<T> {
    this.#stands(pass);
    const now = Date.now();
    const asking = { by: pass.account, now, asked, fresh: this.#lately(this.#answeredAt, now), failed: this.#lately(this.#failedAt, now), pass, joined };
    const done = await this.#commit((view) => work(view, asking)).catch((error: unknown) => {
      if (error instanceof AskFirst || error instanceof AskJoin) {
        return error;
      }
      throw error;
    });
    if (done instanceof AskJoin) {
      await this.#askJoin(done.account);
      try {
        return await this.#step(pass, work, asked, new Set([...joined, done.account]));
      } catch (error) {
        // The own object kept a place for this group; with no join stored it is told where its person stands, which lets that place go.
        await this.#release(done.account);
        throw error;
      }
    }
    if (!(done instanceof AskFirst)) {
      return done;
    }
    if (!(await this.#ask(done.account, true))) {
      throw new Refused("unavailable");
    }
    return await this.#step(pass, work, new Set([...asked, done.account]), joined);
  }

  /**
   * A send's step (rule 9). When it is refused for a member's pause, whoever sends it, that member's own object is asked again for rule 15's answer, at most once in
   * `PAUSED_ASK_MS` for each member, and a lift in that answer is taken whatever its number (rule 17). So an own object that nothing else wakes, such as a relay
   * whose computer is off, still lifts a pause it set before 1.6; once it is lifted nothing is asked. In a group only the sender's own pause refuses (rule 44).
   */
  async #refusedForPause(pass: KeptPass, work: (view: ChatView, asking: GroupAsking) => Done<ChatTaken>): Promise<ChatTaken> {
    try {
      return await this.#step(pass, work);
    } catch (error) {
      if (error instanceof Refused && (error.code === "paused" || error.code === "waiting") && this.#store.made) {
        const paused = this.#store.view().members.filter((each) => each.paused && !each.gone && (!this.#group || each.account === pass.account));
        for (const { account } of paused) {
          this.#askPaused(account);
        }
      }
      throw error;
    }
  }

  /** Rule 17's ask of a paused member's own object, unless one went out less than `PAUSED_ASK_MS` ago or an ask of it is on its way already. */
  #askPaused(account: string): void {
    const now = Date.now();
    const last = this.#pauseAskedAt.get(account);
    // A time that is still to come is a clock that went back.
    if ((last !== undefined && last <= now && now - last < PAUSED_ASK_MS) || this.#asking.has(account)) {
      return;
    }
    this.#pauseAskedAt.set(account, now);
    this.ctx.waitUntil(this.#ask(account, false, true));
  }

  /** Owes a joiner's own object where its person stands, after `groupJoins` kept a place for a join that wasn't stored. */
  async #release(account: string): Promise<void> {
    if (!this.#store.made || this.#store.over) {
      return;
    }
    this.ctx.storage.transactionSync(() => this.#store.owe(account, "stands", Date.now()));
    this.ctx.waitUntil(this.#tellOwed());
    await this.#schedule();
  }

  /**
   * Rule 42: the joiner's own object, before a `join` is stored; it keeps a place for the group. With no answer, the place it may have kept is let go at once, as
   * when the step refuses after a yes (`#step`).
   */
  async #askJoin(account: string): Promise<void> {
    const said = await this.#own(account)
      .groupJoins({ chat: this.ctx.id.name ?? "", account })
      .catch((error: unknown) => {
        logEvent("chat.owed", { what: "join", error: errorName(error) });
        return undefined;
      });
    if (said === undefined) {
      await this.#release(account);
      throw new Refused("unavailable");
    }
    if (!said.ok) {
      throw new Refused("too_many_groups");
    }
  }

  async #send(pass: KeptPass, body: string): Promise<ChatTaken> {
    const send = parsed(chatSendSchema, body);
    checkEnvelope(this.#core(), this.ctx.id.name ?? "", send, pass.account);
    const hash = await sha256(send.envelope);
    return await this.#refusedForPause(pass, (view, asking): Done<ChatTaken> => {
      const admitted = admitSend(this.#core(), view, send, hash, asking);
      if ("taken" in admitted) {
        return { answer: admitted.taken };
      }
      const { seq, run } = admitted.place;
      this.#store.addMessage(send, hash, admitted, { sender: pass.account, receiver: otherThan(view, pass.account).account }, asking.now);
      const row = this.#store.message(seq);
      const [set] = admitted.set === undefined ? [] : this.#store.sets({ after: admitted.set.epoch - 1, limit: 1 });
      return {
        answer: { seq, at: asking.now, run: encodeBase64url(run) },
        frames: [
          ...entryFrames(admitted.draft),
          ...(set === undefined ? [] : [{ frame: { type: "set" as const, ...set } }]),
          ...(row === undefined ? [] : [{ frame: { type: "message" as const, ...row } }]),
        ],
      };
    });
  }

  async #putLog(pass: KeptPass, body: string): Promise<object> {
    const { entries } = parsed(chatEntriesSchema, body);
    return await this.#step(pass, (view, asking) => {
      const draft = admitEntries(this.#core(), view, entries, asking);
      this.#store.addEntries(draft, asking.now);
      const newest = draft.log?.log;
      return { answer: { n: newest?.n ?? 0, id: encodeBase64url(newest?.id ?? new Uint8Array(32)) }, frames: entryFrames(draft) };
    });
  }

  async #unopened(pass: KeptPass, body: string): Promise<object> {
    const { epoch } = parsed(chatUnopenedSchema, body);
    return await this.#step(pass, (view) => {
      if (!unopenedCounts(view, epoch, pass.account)) {
        return { answer: {} };
      }
      this.#store.setUnopened(epoch);
      return { answer: {}, frames: [{ frame: { type: "unopened", epoch } }] };
    });
  }

  async #remove(pass: KeptPass, body: string): Promise<object> {
    const { removal } = parsed(chatRemovalSchema, body);
    return await this.#step(pass, (view) => {
      const id = admitRemoval(this.#core(), view, removal, pass.account);
      const removed = this.#store.remove(id, removal);
      return { answer: {}, frames: removed === undefined ? [] : [{ frame: { type: "removal", ...removed } }] };
    });
  }

  /** Rule 9 in a group (rules 44, 45 and 50): each member but the sender is rung, with the alert made of their part. */
  async #sendInGroup(pass: KeptPass, body: string): Promise<ChatTaken> {
    const send = parsed(chatGroupSendSchema, body);
    checkEnvelope(this.#core(), this.ctx.id.name ?? "", send, pass.account);
    const hash = await sha256(send.envelope);
    return await this.#refusedForPause(pass, (view, asking): Done<ChatTaken> => {
      const admitted = admitGroupSend(this.#core(), view, send, hash, asking);
      if ("taken" in admitted) {
        return { answer: admitted.taken };
      }
      const { seq, run } = admitted.place;
      this.#store.addKept(send, hash, admitted, pass.account, admitted.rung, asking.now);
      return { answer: { seq, at: asking.now, run: encodeBase64url(run) }, frames: this.#storedFrames(admitted.draft, admitted.set?.epoch, seq) };
    });
  }

  /** The frames of what a step stored: its entries, its key set and its message. */
  #storedFrames(draft: LogDraft, epoch: number | undefined, seq: number | undefined): { readonly frame: ChatFrame }[] {
    const [set] = epoch === undefined ? [] : this.#store.sets({ after: epoch - 1, limit: 1 });
    const row = seq === undefined ? undefined : this.#store.message(seq);
    return [
      ...entryFrames(draft),
      ...(set === undefined ? [] : [{ frame: { type: "set" as const, ...set } }]),
      ...(row === undefined ? [] : [{ frame: { type: "message" as const, ...row } }]),
    ];
  }

  /**
   * Rules 39 to 43 and 47: a group's `/log` body, its key set, where its people stand after it, and what that owes their own objects. A `leave`, `decline` or
   * `remove` ends that person's passes at once (rule 43); an invite is told to the invited person's own object now, and its end when its 30 days are (rule 40).
   */
  async #putGroupLog(pass: KeptPass, body: string): Promise<object> {
    const read = parsed(chatGroupEntriesSchema, body);
    if (body.length > groupLogLimit(this.#core(), read.entries)) {
      throw new Refused("too_large");
    }
    return await this.#step(pass, (view, asking) => {
      const done = admitGroupEntries(this.#core(), view, read, asking);
      this.#storeGroupLog(view, pass.account, done, read.set, asking.now);
      const newest = done.draft.log?.log;
      return {
        answer: { n: newest?.n ?? 0, id: encodeBase64url(newest?.id ?? new Uint8Array(32)) },
        frames: this.#storedFrames(done.draft, done.set?.epoch, undefined),
        ends: done.ends,
      };
    });
  }

  /** What a group's `/log` body leaves, in the step that decided it. */
  #storeGroupLog(view: ChatView, account: string, done: GroupDraft, sealed: Uint8Array | undefined, now: number): void {
    this.#store.addEntries(done.draft, now);
    if (done.set !== undefined && sealed !== undefined) {
      this.#store.addSet(done.set, sealed);
    }
    this.#store.setChanged(done.changed);
    for (const { account: of, standing, invite } of done.stands) {
      this.#store.setStanding(of, standing, invite === undefined ? undefined : { seq: view.newest.seq, ...invite });
      // Only a member is rung: a bell still owed to someone who is no longer one is dropped, so no late one reaches their own object (rule 31).
      if (standing !== "member") {
        this.#store.dropBell(of);
      }
      this.#store.owe(of, "stands", now);
      if (invite !== undefined) {
        this.#store.owe(of, "ended", invite.at + INVITE_MS);
      }
    }
    // After the rows of where people stand, so a maker's `make` counts toward their 50 too.
    if (done.counted !== undefined) {
      this.#store.countEntries(account, done.counted.entries, done.counted.counts);
    }
    for (const ended of done.ends) {
      this.#store.endPasses(ended);
    }
  }

  /** Rule 45's `unopened` in a group: an epoch whose secret the device lacks, or with `set` a key set that didn't open. Either makes the next set due once more. */
  async #unopenedInGroup(pass: KeptPass, body: string): Promise<object> {
    const read = parsed(chatGroupUnopenedSchema, body);
    return await this.#step(pass, (view) => {
      const counts = groupUnopened(view, read, pass.account);
      if (counts === undefined) {
        return { answer: {} };
      }
      if (counts === "set") {
        this.#store.setUnopened(read.epoch);
      } else {
        this.#store.setLacked(pass.account, read.epoch);
      }
      return { answer: {}, frames: [{ frame: { type: "unopened", epoch: read.epoch } }] };
    });
  }

  /** What `account` is told of where the chat stands. */
  #stateOf(view: ChatView, account: string): ChatState {
    return this.#group ? groupStateFor(view, view.log, account, Date.now()).state : stateFor(view, view.log, account);
  }

  /** Where the chat stands, as `account` is told it. In a group an invited account is shown the log alone (rule 38), and every member the gone marks (rule 46). */
  #now(account: string, invited = false): ChatNow {
    const view = this.#store.view();
    const { n, id } = view.log?.log ?? { n: 0, id: new Uint8Array(32) };
    const zero = encodeBase64url(new Uint8Array(32));
    const marks = this.#group ? { marks: this.#store.marks() } : {};
    return {
      newest: invited ? { seq: 0, run: zero } : { seq: view.newest.seq, run: encodeBase64url(view.newest.run) },
      log: { n, id: encodeBase64url(id) },
      epoch: invited ? 0 : (view.set?.epoch ?? 0),
      removals: invited ? { n: 0 } : this.#store.newestRemoval(this.#floor(account)),
      state: this.#stateOf(view, account),
      gone: this.#group ? false : otherThan(view, account).gone,
      closed: view.closed,
      ...marks,
      // the object's clock, which a device signs a member entry's time by (rules 10 and 39)
      at: Date.now(),
    };
  }

  // The socket (rule 12).

  #live(request: Request, pass: KeptPass): Response {
    if (!isWebSocketUpgrade(request)) {
      throw new Refused("invalid_request");
    }
    const { 0: client, 1: server } = new WebSocketPair();
    const device = deviceTag(pass.account, pass.device);
    // A device has one: every frame is sent to each socket, in the step that both people's messages wait for.
    for (const older of this.ctx.getWebSockets(device)) {
      older.close(chatCloseCodes.replaced, "the device opened another");
    }
    this.ctx.acceptWebSocket(server, [accountTag(pass.account), device, ...(pass.invited ? [] : [SEES_ALL])]);
    server.serializeAttachment({ until: pass.until, at: Date.now() } satisfies LiveSocket);
    trySend(server, JSON.stringify({ type: "now", ...this.#now(pass.account, pass.invited) } satisfies ChatFrame));
    return new Response(null, { status: 101, webSocket: client });
  }

  /** A device sends nothing here but `ping`, which the platform answers while the object sleeps. */
  override webSocketMessage(socket: WebSocket): void {
    socket.close(chatCloseCodes.notTaken, "nothing is taken here");
  }

  override webSocketClose(socket: WebSocket, code: number): void {
    socket.close(answeringCloseCode(code), "closed");
  }

  override webSocketError(socket: WebSocket): void {
    socket.close(1011, "closed");
  }

  /** Whether a device of the account has the chat open: its socket was opened, or last sent `ping`, less than `OPEN_MS` ago. A phone that lost its network isn't. */
  #isOpen(account: string): boolean {
    return this.ctx.getWebSockets(accountTag(account)).some((socket) => {
      const { at } = socket.deserializeAttachment() as LiveSocket;
      return Date.now() - Math.max(at, this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0) < OPEN_MS;
    });
  }

  #endSockets(tag?: string): void {
    for (const socket of this.ctx.getWebSockets(tag)) {
      socket.close(chatCloseCodes.passEnded, "the pass ended");
    }
  }

  /**
   * Shows a frame to the sockets of one person, or of everyone: in a group, of what an invited account's socket gets, the log, the marks and the state alone (rule
   * 38). One whose pass ended gets nothing more, even before the alarm closes it.
   */
  #show(frame: ChatFrame, to?: string): void {
    const now = Date.now();
    const said = JSON.stringify(frame);
    const sockets = this.ctx.getWebSockets(to === undefined ? undefined : accountTag(to));
    const after = this.#afterFloor(frame);
    const shown = LOG_FRAMES.includes(frame.type) ? sockets : sockets.filter((each) => this.ctx.getTags(each).includes(SEES_ALL) && after(each));
    for (const socket of shown) {
      if ((socket.deserializeAttachment() as LiveSocket).until > now) {
        trySend(socket, said);
      } else {
        socket.close(chatCloseCodes.passEnded, "the pass ended");
      }
    }
  }

  /**
   * In a group, for a removal, whether it is of a message after the newest invite of a socket's person: one at or before it isn't shown them (rule 42). The
   * people are read once for the frame.
   */
  #afterFloor(frame: ChatFrame): (socket: WebSocket) => boolean {
    if (!this.#group || frame.type !== "removal") {
      return () => true;
    }
    const people = this.#store.view().group?.people ?? {};
    return (socket) => {
      const account = this.ctx
        .getTags(socket)
        .find((tag) => tag.startsWith("a:"))
        ?.slice(2);
      return account !== undefined && frame.seq > (people[account]?.inviteSeq ?? 0);
    };
  }

  // One step, and what follows from it.

  /**
   * Runs `work` in one transaction, with nothing awaited from its first read to its last write: a throw stores nothing. Then it shows what changed, sets the
   * alarm in the same turn, so a restart from here on loses nothing that is owed, and tells what is owed.
   */
  async #commit<T>(work: (view: ChatView) => Done<T>): Promise<T> {
    const { done, before, after } = this.ctx.storage.transactionSync(() => {
      const seen = this.#store.view();
      return { done: work(seen), before: seen, after: this.#store.view() };
    });
    for (const { frame, to } of done.frames ?? []) {
      this.#show(frame, to);
    }
    for (const account of typeof done.ends === "string" ? [done.ends] : (done.ends ?? [])) {
      this.#endSockets(accountTag(account));
    }
    if (this.#over(after)) {
      await this.#finish(after);
      return done.answer;
    }
    for (const { account } of after.members) {
      const state = this.#stateOf(after, account);
      if (state !== this.#stateOf(before, account)) {
        this.#show({ type: "state", state }, account);
      }
    }
    this.ctx.waitUntil(this.#tellOwed());
    await this.#schedule();
    return done.answer;
  }

  /** Rule 28: both people are gone; in a group, no member is left who isn't (rule 43). A group with no log yet is over once its one pass ended (rule 38). */
  #over(view: ChatView): boolean {
    if (this.#store.over) {
      return true;
    }
    if (!this.#group) {
      return view.members.every((member) => member.gone);
    }
    return view.log === undefined ? this.#store.passCount() === 0 : liveMembers(view, view.log).length === 0;
  }

  /**
   * The end of a chat. A direct chat, and a group with no log, is wiped at once. A group whose last member left or went first tells everyone in it who isn't gone
   * where they stand, again until each answered, an open invite as ended, and is wiped once that is all told (rule 43).
   */
  async #finish(view: ChatView): Promise<void> {
    if (!this.#group || (view.log === undefined && !this.#store.over)) {
      await this.#wipe();
      return;
    }
    if (!this.#store.over) {
      this.ctx.storage.transactionSync(() => this.#store.closeOut(Date.now()));
      this.#endSockets();
    }
    if (this.#closedOut()) {
      await this.#wipe();
      return;
    }
    this.ctx.waitUntil(this.#tellOwed());
    await this.#schedule();
  }

  /** Whether a group that is over has nothing left to do: every word told, or 30 days since it began to tell them, after which it tells no more. */
  #closedOut(): boolean {
    const since = this.#store.overSince;
    return this.#store.owedCount() === 0 || (since !== undefined && Date.now() - since >= CLOSE_OUT_MS);
  }

  /** Rule 28: both people are gone, and each one's sockets closed as they went. The delete takes the alarm along; one that fails is begun again by it. */
  async #wipe(): Promise<void> {
    this.#alarmAt = undefined;
    const again = this.ctx.storage.setAlarm(Date.now() + RETRY_MS);
    await this.#store.wipe();
    await again;
  }

  /** Sets the alarm for the next thing the object does by itself. What is being told now is due again only should that come to nothing. */
  async #schedule(): Promise<void> {
    const now = Date.now();
    const due = this.#store.made ? this.#store.nextDue((owed) => (this.#telling.has(owedKey(owed)) ? now + 2 * CHAT_MS : owed.due)) : undefined;
    if (due === undefined || due === this.#alarmAt) {
      return;
    }
    this.#alarmAt = due;
    await this.ctx.storage.setAlarm(due);
  }

  /** Ends the passes that are over and closes their sockets, and tells again what is owed. */
  override async alarm(): Promise<void> {
    this.#alarmAt = undefined;
    if (!this.#store.made) {
      return;
    }
    const now = Date.now();
    for (const socket of this.ctx.getWebSockets()) {
      if ((socket.deserializeAttachment() as LiveSocket).until <= now) {
        socket.close(chatCloseCodes.passEnded, "the pass ended");
      }
    }
    this.#store.dropEndedPasses(now);
    const view = this.#store.view();
    if (this.#over(view)) {
      await this.#finish(view);
      return;
    }
    await this.#tellOwed();
    await this.#schedule();
  }

  // What the chat asks and tells the two own objects (`ChatOwnApi`).

  /** Rule 15: nothing is taken until each own object answered once. In a group, that of the account that asks: one own object out of reach stops nobody else. */
  async #bothAnswered(only?: string): Promise<void> {
    const silent = this.#store.members().filter((member) => !member.answered && (only === undefined || member.account === only));
    const answered = await Promise.all(silent.map(({ account }) => this.#ask(account, false)));
    if (answered.includes(false)) {
      throw new Refused("unavailable");
    }
  }

  /** The accounts one of `times` stands for that is less than `LINE_FRESH_MS` ago. */
  #lately(times: ReadonlyMap<string, number>, now: number): ReadonlySet<string> {
    // A time that is still to come is a clock that went back.
    return new Set([...times].filter(([, at]) => at <= now && now - at < LINE_FRESH_MS).map(([account]) => account));
  }

  /**
   * Asks an own object for rule 15's answer, and keeps it. False when there was none. `again`: before an entry about its account is refused (rule 13). That comes
   * only once the first ask was answered, so the two are never on their way together. `lifts`: asked after a message was refused for the account's pause, so a lift
   * in the answer is taken whatever its number (rule 17).
   */
  #ask(account: string, again: boolean, lifts = false): Promise<boolean> {
    const asking =
      this.#asking.get(account) ??
      this.#askNow(account, again, lifts).finally(() => {
        this.#asking.delete(account);
      });
    this.#asking.set(account, asking);
    return asking;
  }

  async #askNow(account: string, again: boolean, lifts: boolean): Promise<boolean> {
    try {
      const chat = this.ctx.id.name ?? "";
      const said = this.#group
        ? await this.#own(account).groupAsks({ chat, account, again })
        : await this.#own(account).chatAsks({ chat, account, other: otherThan(this.#store.view(), account).account, again });
      this.#answeredAt.set(account, Date.now());
      if (this.#store.made) {
        await this.#commit((view) => this.#heard(view, account, said, lifts));
      }
      return true;
    } catch (error) {
      this.#failedAt.set(account, Date.now());
      logEvent("chat.owed", { what: "ask", error: errorName(error) });
      return false;
    }
  }

  #heard(view: ChatView, account: string, said: AccountSaid, lifts: boolean): Done<ChatHeard> {
    const known = view.members.find((each) => each.account === account);
    if (said.gone) {
      // An account a group has no row of yet is one about to be brought in: nothing of it is kept.
      return known === undefined ? { answer: HEARD } : this.#gone(view, account);
    }
    if (this.#group && known === undefined) {
      this.#store.addMember(account);
      this.#store.prunePending(account, PENDING_ROWS);
    }
    const member = known ?? { gone: false, line: { rotations: 0 } };
    if (!member.gone) {
      const { gone: _gone, paused, head, ...line } = said;
      this.#store.setLine(account, heardLine(member.line, line, true));
      this.#store.setPaused(account, paused, head, lifts);
      this.#store.setAnswered(account);
      this.#wantNote(account);
    }
    return { answer: HEARD };
  }

  /** Tells everything that is due and isn't being told already, and then what came to be due meanwhile. */
  async #tellOwed(): Promise<void> {
    const due = this.#store.made ? this.#store.owedBy(Date.now()).filter((owed) => !this.#telling.has(owedKey(owed))) : [];
    await Promise.all(due.map((owed) => this.#tellOne(owed)));
  }

  async #tellOne(owed: Owed): Promise<void> {
    this.#telling.add(owedKey(owed));
    const told = await this.#tell(owed);
    this.#telling.delete(owedKey(owed));
    if (this.#store.made) {
      if (!told) {
        const gap = (owed.what === "ring" ? BELL_GAP_MS : RETRY_MS) * 2 ** Math.min(owed.tries, 20);
        this.#store.tried(owed, Date.now() + Math.min(gap, LONGEST_RETRY_MS));
      }
      if (this.#store.over && this.#closedOut()) {
        await this.#wipe();
        return;
      }
      this.ctx.waitUntil(this.#tellOwed());
      await this.#schedule();
    }
  }

  async #tell({ account, what }: Owed): Promise<boolean> {
    if (what === "ask") {
      return await this.#ask(account, false);
    }
    if (what === "note") {
      return await this.#askNote(account);
    }
    try {
      await this.#tellOwn(account, what);
      return true;
    } catch (error) {
      logEvent("chat.owed", { what, error: errorName(error) });
      return false;
    }
  }

  async #tellOwn(account: string, what: Exclude<Owed["what"], "ask" | "note">): Promise<void> {
    const chat = this.ctx.id.name ?? "";
    if (what === "stands" || what === "ended") {
      await this.#tellStanding(account, what);
      return;
    }
    if (what === "gone") {
      await this.#own(account).chatOtherGone({ chat, account, other: otherThan(this.#store.view(), account).account });
      this.#settle(() => this.#store.settle(account, what));
      return;
    }
    if (what === "sent") {
      const sent = this.#store.newestSent(account);
      if (sent !== undefined) {
        await this.#own(account).chatSent({ chat, account, seq: sent.seq, at: sent.at });
      }
      this.#settle(() => this.#store.toldSent(account, sent?.seq ?? 0, Date.now()));
      return;
    }
    const bell = this.#store.waiting(account);
    if (bell !== undefined) {
      this.#store.rings(account, Date.now());
      const { seq, from, id, at, count } = bell.newest;
      const alert = bell.alert === undefined ? {} : { alert: bell.alert };
      const person = this.#group ? this.#store.view().group?.people[account] : undefined;
      const mentioned = this.#group ? { mentioned: (person?.mentioned ?? 0) > bell.heard } : {};
      await this.#own(account).chatRings({ chat, account, seq, sender: from, id, at, open: this.#isOpen(account), count, ...alert, ...mentioned });
    }
    this.#settle(() => this.#store.rang(account, bell?.newest.seq ?? 0, Date.now()));
  }

  /**
   * Tells a person's own object where they stand in the group now (rules 29, 40 and 43), whatever came between: so a word told twice, or late, says what is so.
   * Every word carries the log number of the person's newest invite, none for a maker who was never invited, so the own object can tell a late word of an earlier
   * invite from one of this invite (`standingIsNewer`); the log numbers them in order, as no clock does. `ended`: the invite's 30 days are due. When it was answered, or taken back, meanwhile, there is nothing to tell; when another invite came, it waits for that one's.
   */
  async #tellStanding(account: string, what: "stands" | "ended"): Promise<void> {
    const now = Date.now();
    const person = this.#store.view().group?.people[account];
    if (what === "ended" && !this.#inviteEnded(account, person, now)) {
      return;
    }
    const told = this.#standingOf(person, now);
    if (person !== undefined && told !== undefined) {
      const invited = told === "invited";
      const by = invited && person.invitedBy !== undefined ? { by: person.invitedBy } : {};
      const at = invited && person.inviteAt !== undefined ? { at: person.inviteAt } : {};
      const invite = person.inviteN === undefined ? {} : { invite: person.inviteN };
      await this.#own(account).groupStands({ chat: this.ctx.id.name ?? "", account, standing: told, ...by, ...at, ...invite });
    }
    // Where they stand may have changed while this was on its way: then the word owed stays, and the newer one is told in its turn.
    const said = `${told}:${person?.inviteN}`;
    this.#settle(() => {
      const after = this.#store.view().group?.people[account];
      if (`${this.#standingOf(after, Date.now())}:${after?.inviteN}` === said) {
        this.#store.settle(account, "stands");
      }
    });
  }

  /** Where a person stands, as their own object is told it: an invite whose 30 days passed, or in a group that is over, as ended. */
  #standingOf(person: GroupPerson | undefined, now: number): GroupStanding | undefined {
    const ended = person?.standing === "invited" && (this.#store.over || now >= (person.inviteAt ?? 0) + INVITE_MS);
    return ended ? "ended" : person?.standing;
  }

  /** Whether an invite's end is to be told now: its 30 days passed and nothing answered it. One renewed meanwhile waits for its own end. */
  #inviteEnded(account: string, person: GroupPerson | undefined, now: number): boolean {
    const ends = (person?.inviteAt ?? 0) + INVITE_MS;
    if (person?.standing === "invited" && ends > now) {
      this.#settle(() => this.#store.tried({ account, what: "ended", tries: 0 }, ends));
      return false;
    }
    this.#settle(() => this.#store.settle(account, "ended"));
    return person?.standing === "invited";
  }

  /**
   * Rule 44, step 1: asks the member's own object for the statements after the last one their entries carry, and keeps them as their line note when they go on from
   * there to the statement told. `none` ends the wait at once. A note that doesn't check is dropped, and asked for again later.
   */
  async #askNote(account: string): Promise<boolean> {
    const view = this.#store.view();
    if (!noteNeeded(view, view.log, account, Date.now())) {
      this.#settle(() => this.#store.settle(account, "note"));
      return true;
    }
    const after = lastCarried(this.#core(), view.log, account);
    const asked = view.members.find((member) => member.account === account)?.line.rotations;
    try {
      if (after === undefined) {
        throw new Error("no statement of the account in the log");
      }
      const said = await this.#own(account).groupNote({ chat: this.ctx.id.name ?? "", account, after });
      if (!this.#store.made) {
        return true;
      }
      if ("none" in said) {
        // A word for the lock-out asked about: one of a newer lock-out told meanwhile leaves that one's wait as it is, and its ask owed.
        await this.#commit((kept) => {
          if (kept.members.find((member) => member.account === account)?.line.rotations === asked) {
            this.#store.setNoNote(account);
            this.#store.settle(account, "note");
          }
          return { answer: undefined };
        });
        return true;
      }
      const now = this.#store.view();
      const note = checkNote(this.#core(), now, now.log, account, said.statements);
      if (note === undefined) {
        throw new Error("a line note that doesn't check");
      }
      await this.#commit(() => {
        this.#store.setNote(account, note);
        const kept = this.#store.view();
        if (!noteNeeded(kept, kept.log, account, Date.now())) {
          this.#store.settle(account, "note");
        }
        return { answer: undefined, frames: [{ frame: { type: "note", account } }] };
      });
      return true;
    } catch (error) {
      logEvent("chat.owed", { what: "note", error: errorName(error) });
      return false;
    }
  }

  /** Writes what an answer settled, unless the chat was wiped while it was awaited. */
  #settle(write: () => void): void {
    if (this.#store.made) {
      this.ctx.storage.transactionSync(write);
    }
  }
}
