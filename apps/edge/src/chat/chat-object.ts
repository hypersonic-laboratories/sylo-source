// `Chat`: the object of one chat between two people, neither person's (docs/specs/chats/v1.md). It keeps their sealed messages, sealed key sets and signed card
// entries in one order, and holds nothing that opens any of them: every check it makes, the core makes from public keys and hashes (AGENTS.md, pillar 5). No
// Sylo has a part in it.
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
  type ChatNow,
  type ChatPage,
  type ChatRemovalsPage,
  type ChatTaken,
  chatCloseCodes,
  chatEntriesSchema,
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
  type Asking,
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
  Refused,
  stateFor,
  unopenedCounts,
} from "./chat-rules.ts";
import { ChatStore, type KeptPass, type Owed, type PageOf } from "./chat-store.ts";
import { type ChatRouteName, chatAnswer, chatRefusal, chatRouteOf, shownPass } from "./chat-wire.ts";
import { type AccountLine, type AccountSaid, type ChatApi, type ChatHeard, type ChatOwnApi, LINE_FRESH_MS, type PlacedPass } from "./own-object.ts";

/** The first gap before something owed is told again; each one after is twice as long, up to the last. */
const RETRY_MS = 1000;
const LONGEST_RETRY_MS = 3_600_000;

/** How long a socket that said nothing counts as a device with the chat open: twice the time between two `ping`s. */
const OPEN_MS = 60_000;

const HEARD = { ok: true } as const satisfies ChatHeard;

/** What a step did: its answer, the frames it shows the two (or one of them, `to`), and the account whose sockets it ends. */
interface Done<T> {
  readonly answer: T;
  readonly frames?: readonly { readonly to?: string; readonly frame: ChatFrame }[];
  readonly ends?: string;
}

/** What a socket keeps through the object's sleep. */
interface LiveSocket {
  readonly until: number;
  /** When it was opened. */
  readonly at: number;
}

const accountTag = (account: string): string => `a:${account}`;
const deviceTag = (account: string, device: string): string => `d:${account}:${device}`;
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

export class Chat extends DurableObject<SyloEnv> implements ChatApi {
  readonly #store: ChatStore;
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

  constructor(ctx: DurableObjectState, env: SyloEnv) {
    super(ctx, env);
    this.#store = new ChatStore(
      ctx.storage,
      ctx.id.name ?? "",
      () => this.#core(),
      () => this.storedBytes(),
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
  #own(account: string): ChatOwnApi {
    return answering(syloStub(this.env, `${account}.main`) as unknown as ChatOwnApi, CHAT_MS, "chat.own");
  }

  // What a person's own object tells the chat (`ChatApi`).

  async placePass(pass: PlacedPass): Promise<ChatHeard> {
    if (!this.#offered()) {
      return { ok: false, code: "not_available" };
    }
    const [account, other] = [pass.account, pass.other].map((each) => (isAccount(each) ? decodeBase64url(each) : undefined));
    const named = account === undefined || other === undefined ? undefined : this.#core().directChat(account, other);
    if (named?.ok !== true || named.chat !== this.ctx.id.name) {
      return { ok: false, code: "not_found" };
    }
    if (!isPass(pass)) {
      return { ok: false, code: "invalid_request" };
    }
    const now = Date.now();
    if (!this.#store.made) {
      this.#store.make([pass.account, pass.other], now);
    }
    return await this.#commit((view): Done<ChatHeard> => {
      if (view.members.some((member) => member.account === pass.account && member.gone)) {
        return { answer: { ok: false, code: "gone" } };
      }
      this.#store.placePass({ ...pass, until: Math.min(pass.until, now + CHAT_PASS_MS) });
      return { answer: HEARD };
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
      return { answer: HEARD };
    });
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

  /** Rule 26, once. */
  #gone(view: ChatView, account: string): Done<ChatHeard> {
    const other = otherThan(view, account);
    if (view.members.some((member) => member.account === account && member.gone)) {
      return { answer: HEARD };
    }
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
    if (named.route === "send" && pass.kind !== "send") {
      throw new Refused("read_only");
    }
    await this.#bothAnswered();
    const body = request.method === "POST" ? await request.text() : "";
    this.#stands(pass);
    if (named.route === "live") {
      return this.#live(request, pass);
    }
    return chatAnswer(200, await this.#reply(named.route, pass, body, url.searchParams));
  }

  async #reply(route: Exclude<ChatRouteName, "live">, pass: KeptPass, body: string, query: URLSearchParams): Promise<object> {
    switch (route) {
      case "send":
        return await this.#send(pass, body);
      case "put_log":
        return await this.#putLog(pass, body);
      case "unopened":
        return await this.#unopened(pass, body);
      case "remove":
        return await this.#remove(pass, body);
      case "messages":
        return { messages: this.#store.messages(pageOf(query)), now: this.#now(pass.account) } satisfies ChatPage;
      case "keys":
        return { sets: this.#store.sets(pageOf(query)) } satisfies ChatKeysPage;
      case "removals": {
        const { after = 0 } = numbers(query, ["after"]);
        return { removals: this.#store.removalsAfter(after) } satisfies ChatRemovalsPage;
      }
      case "log": {
        const { after = 0 } = numbers(query, ["after"]);
        const page = this.#store.entriesAfter(after).map((entry) => encodeBase64url(entry));
        return { entries: page, newest: this.#now(pass.account).log } satisfies ChatLogPage;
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

  /** Decides and stores one request (rules 9 and 13). When it hangs on what an own object says now, that is asked, once for each, and the step runs again. */
  async #step<T>(pass: KeptPass, work: (view: ChatView, asking: Asking) => Done<T>, asked: ReadonlySet<string> = new Set()): Promise<T> {
    this.#stands(pass);
    const now = Date.now();
    const asking = { by: pass.account, now, asked, fresh: this.#lately(this.#answeredAt, now), failed: this.#lately(this.#failedAt, now) };
    const done = await this.#commit((view) => work(view, asking)).catch((error: unknown) => {
      if (error instanceof AskFirst) {
        return error;
      }
      throw error;
    });
    if (!(done instanceof AskFirst)) {
      return done;
    }
    if (!(await this.#ask(done.account, true))) {
      throw new Refused("unavailable");
    }
    return await this.#step(pass, work, new Set([...asked, done.account]));
  }

  async #send(pass: KeptPass, body: string): Promise<ChatTaken> {
    const send = parsed(chatSendSchema, body);
    checkEnvelope(this.#core(), this.ctx.id.name ?? "", send, pass.account);
    const hash = await sha256(send.envelope);
    return await this.#step(pass, (view, asking): Done<ChatTaken> => {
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

  /** Where the chat stands, as `account` is told it. */
  #now(account: string): ChatNow {
    const view = this.#store.view();
    const { n, id } = view.log?.log ?? { n: 0, id: new Uint8Array(32) };
    return {
      newest: { seq: view.newest.seq, run: encodeBase64url(view.newest.run) },
      log: { n, id: encodeBase64url(id) },
      epoch: view.set?.epoch ?? 0,
      removals: this.#store.newestRemoval(),
      state: stateFor(view, view.log, account),
      gone: otherThan(view, account).gone,
      closed: view.closed,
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
    this.ctx.acceptWebSocket(server, [accountTag(pass.account), device]);
    server.serializeAttachment({ until: pass.until, at: Date.now() } satisfies LiveSocket);
    trySend(server, JSON.stringify({ type: "now", ...this.#now(pass.account) } satisfies ChatFrame));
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

  /** Shows a frame to the sockets of one person, or of both. One whose pass ended gets nothing more, even before the alarm closes it. */
  #show(frame: ChatFrame, to?: string): void {
    const now = Date.now();
    const said = JSON.stringify(frame);
    for (const socket of this.ctx.getWebSockets(to === undefined ? undefined : accountTag(to))) {
      if ((socket.deserializeAttachment() as LiveSocket).until > now) {
        trySend(socket, said);
      } else {
        socket.close(chatCloseCodes.passEnded, "the pass ended");
      }
    }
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
    if (done.ends !== undefined) {
      this.#endSockets(accountTag(done.ends));
    }
    if (after.members.every((member) => member.gone)) {
      await this.#wipe();
      return done.answer;
    }
    for (const { account } of after.members) {
      const state = stateFor(after, after.log, account);
      if (state !== stateFor(before, before.log, account)) {
        this.#show({ type: "state", state }, account);
      }
    }
    this.ctx.waitUntil(this.#tellOwed());
    await this.#schedule();
    return done.answer;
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
    if (this.#store.members().every((member) => member.gone)) {
      await this.#wipe();
      return;
    }
    const now = Date.now();
    for (const socket of this.ctx.getWebSockets()) {
      if ((socket.deserializeAttachment() as LiveSocket).until <= now) {
        socket.close(chatCloseCodes.passEnded, "the pass ended");
      }
    }
    this.#store.dropEndedPasses(now);
    await this.#tellOwed();
    await this.#schedule();
  }

  // What the chat asks and tells the two own objects (`ChatOwnApi`).

  /** Rule 15: nothing is taken until each own object answered once. */
  async #bothAnswered(): Promise<void> {
    const silent = this.#store.members().filter((member) => !member.answered);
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
   * only once the first ask was answered, so the two are never on their way together.
   */
  #ask(account: string, again: boolean): Promise<boolean> {
    const asking =
      this.#asking.get(account) ??
      this.#askNow(account, again).finally(() => {
        this.#asking.delete(account);
      });
    this.#asking.set(account, asking);
    return asking;
  }

  async #askNow(account: string, again: boolean): Promise<boolean> {
    try {
      const other = otherThan(this.#store.view(), account).account;
      const said = await this.#own(account).chatAsks({ chat: this.ctx.id.name ?? "", account, other, again });
      this.#answeredAt.set(account, Date.now());
      if (this.#store.made) {
        await this.#commit((view) => this.#heard(view, account, said));
      }
      return true;
    } catch (error) {
      this.#failedAt.set(account, Date.now());
      logEvent("chat.owed", { what: "ask", error: errorName(error) });
      return false;
    }
  }

  #heard(view: ChatView, account: string, said: AccountSaid): Done<ChatHeard> {
    if (said.gone) {
      return this.#gone(view, account);
    }
    const member = view.members.find((each) => each.account === account);
    if (member !== undefined && !member.gone) {
      const { gone: _gone, paused, head, ...line } = said;
      this.#store.setLine(account, heardLine(member.line, line, true));
      this.#store.setPaused(account, paused, head);
      this.#store.setAnswered(account);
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
      this.ctx.waitUntil(this.#tellOwed());
      await this.#schedule();
    }
  }

  async #tell({ account, what }: Owed): Promise<boolean> {
    if (what === "ask") {
      return await this.#ask(account, false);
    }
    try {
      await this.#tellOwn(account, what);
      return true;
    } catch (error) {
      logEvent("chat.owed", { what, error: errorName(error) });
      return false;
    }
  }

  async #tellOwn(account: string, what: Exclude<Owed["what"], "ask">): Promise<void> {
    const chat = this.ctx.id.name ?? "";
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
      await this.#own(account).chatRings({ chat, account, seq, sender: from, id, at, open: this.#isOpen(account), count, ...alert });
    }
    this.#settle(() => this.#store.rang(account, bell?.newest.seq ?? 0, Date.now()));
  }

  /** Writes what an answer settled, unless the chat was wiped while it was awaited. */
  #settle(write: () => void): void {
    if (this.#store.made) {
      this.ctx.storage.transactionSync(write);
    }
  }
}
