// For tests only: the relay as one person's phone meets it, as the chats spec has it (rules 4 to 12, 24, 29, 30 and 37), over the chat of a `World`: the
// person's own object, with its passes and its list, and the chat's object. It can be as a busy one is: an answer worked out in time and given late, every
// frame given twice, and a socket that ends at any moment.
import type { SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import {
  CHAT_PAGE,
  CHAT_PASS_HEADER,
  CHAT_PASS_MS,
  CHAT_PING,
  CHAT_PONG,
  CHATS_PROOF_HEADER,
  type ChatFrame,
  type ChatListRow,
  type ChatSetAsk,
  type ChatSetRow,
  type ChatState,
  chatCloseCodes,
  chatRefusals,
  ownChatRefusals,
} from "@sylo/protocol/chat";
import { PING_WIRE, PONG_WIRE } from "@sylo/protocol/client/frames";
import type { SocketLike } from "../chat/connection.ts";
import type { FetchFn } from "../device/enroll.ts";
import { isAlertName } from "../notifications/alert-keys.ts";
import type { TalkPublic } from "../people/talk-keys.ts";
import type { SocketAsk } from "./chat-calls.ts";
import type { OpenTalk } from "./key-ring.ts";
import type { OpenSocket } from "./live-socket.ts";
import { asRow, b64u, bytesIn, compareBytes, make, made as make32, type Person, type Row, World } from "./test-world.ts";

const TALK = "crypto-objects-talk";
export const EDGE = "https://edge.example.com";

/** A socket as a phone's platform gives one: it opens a moment later, and says nothing of why it doesn't. */
export class FakeSocket implements SocketLike {
  readyState = 0;
  readonly protocol = "";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  readonly kind: "chat" | "list";
  readonly pass: string | undefined;
  readonly sent: string[] = [];
  readonly #heard: (socket: FakeSocket, data: string) => void;

  constructor(kind: "chat" | "list", pass: string | undefined, heard: (socket: FakeSocket, data: string) => void) {
    this.kind = kind;
    this.pass = pass;
    this.#heard = heard;
  }

  get isOpen(): boolean {
    return this.readyState === 1;
  }

  send(data: string): void {
    if (!this.isOpen) {
      throw new Error("the socket isn't open");
    }
    this.sent.push(data);
    this.#heard(this, data);
  }

  close(): void {
    this.readyState = 3;
  }

  /** The server's side: it takes the socket, gives a text, or ends it. */
  opens(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  gives(data: string): void {
    if (this.isOpen) {
      this.onmessage?.({ data });
    }
  }

  ends(code = 1006): void {
    if (this.readyState < 3) {
      this.readyState = 3;
      this.onclose?.({ code });
    }
  }
}

/** An answer worked out when it was asked for, and given when `give` is called. */
interface HeldAnswer {
  readonly what: string;
  isAsked: boolean;
  readonly give: () => void;
  readonly given: Promise<void>;
}

export class ChatServer {
  readonly world: World;
  /** What it was asked, in order: `pass`, `list`, `set`, `live list`, and of the chat `messages?after=2` and so on, and `live`. */
  readonly asked: string[] = [];
  readonly sets: ChatSetRow[] = [];
  readonly sockets: FakeSocket[] = [];
  row: ChatListRow;
  /** How many rows a page has at most. */
  page = CHAT_PAGE;
  state: ChatState = null;
  isClosed: boolean = false;
  isGone: boolean = false;
  can: "send" | "read" = "send";
  /** Every frame comes twice. */
  isTwice: boolean = false;
  /**
   * The person's devices at the chat's socket: one (a new socket replaces the one before), or each of several by its own pass (a socket replaces only
   * one opened with the same pass), as two devices of one account hold one chat open each.
   */
  devices: "one" | "several" = "one";
  /** How many nudges (`set` with `fresh`, rule 25) the own object took. */
  nudges = 0;
  /** Stands in for the answer to what a test names, a socket's opening too. */
  answer: ((what: string) => Response | undefined) | undefined;
  /** What phones posted, in order: each message's request, each run of entries and each removal, as they came. */
  readonly posted: { readonly route: string; readonly body: Readonly<Record<string, unknown>> }[] = [];
  /** What the object writes in a message's row for the log entry it names, where it doesn't write what it was sent. */
  rowLog: ((log: number) => number) | undefined;
  /** A key set is due whatever the chat holds (the other person said theirs didn't open). */
  isSetDue: boolean = false;
  /**
   * The chat waits for a card of this account's with at least this many lock-outs (rule 16): `card_needed` until an entry with one is stored, `own` or
   * `brought`, and at nothing else.
   */
  cardWait: { readonly account: Uint8Array; readonly rotations: number } | undefined;
  /** Card entries it says it took and doesn't store, as a server that lies would. */
  dropsEntries: boolean = false;
  /** Every request a phone posted, whether or not it got as far as the chat: the route, and the body as it was sent. */
  readonly tried: { readonly what: string; readonly body: Readonly<Record<string, unknown>>; readonly headers: readonly string[] }[] = [];
  readonly #lost: string[] = [];
  /** Each message taken, by its id: the same id again gets the same answer, and nothing is stored (rule 9). */
  readonly #taken = new Map<string, { readonly seq: number; readonly at: number; readonly run: string }>();
  readonly #passes = new Map<string, number>();
  #given = 0;
  readonly #held: HeldAnswer[] = [];

  /** `by` makes the chat's first key set; with null there is none, as in a chat nobody wrote in yet. */
  constructor(core: SyloCrypto, world: World = World.open(core), by: Person | null = world.other) {
    this.world = world;
    this.row = {
      chat: world.pair.chat,
      with: b64u(world.pair.other),
      ...{ newest: null, read: 0, unread: 0, muted: false, hidden: false, gone: false, spans: [], rev: 1 },
    };
    if (by !== null) {
      this.#keepSet(by);
    }
    this.#changeRow({});
  }

  /** A chat with nothing in it yet: no entry, no key set, no message. */
  static empty(core: SyloCrypto): ChatServer {
    return new ChatServer(core, new World(core), null);
  }

  /** The answer to the next request that begins with `what` is worked out, and then lost on its way: whatever it did is done. */
  loses(what: string): void {
    this.#lost.push(what);
  }

  // What happens in the chat, told to every socket.

  say(from: Person, words: string): Row {
    const row = this.world.say(from, words);
    this.#tell({ type: "message", ...asRow(row) });
    this.#changeRow({});
    return row;
  }

  enter(of: Person, changes: Parameters<World["enter"]>[1] = {}): void {
    const { n } = this.world.log;
    this.world.enter(of, changes);
    this.#tell({ type: "entries", n: n + 1, entries: this.world.entries.slice(n).map(b64u) });
  }

  /** The chat's next epoch, with `by`'s set for the two newest cards. */
  renew(by: Person): void {
    this.world.renew();
    this.#tell({ type: "set", ...this.#keepSet(by) });
  }

  takeBack(from: Person, seq: number): void {
    this.world.takeBack(from, seq);
    const last = this.world.removals.at(-1);
    if (last !== undefined) {
      this.#tell({ type: "removal", n: last.n, seq, id: b64u(last.id), removal: b64u(last.removal) });
    }
  }

  /** Rule 16, as the person's own object told the chat of a lock-out: it takes no message until `of`'s entry with a card of that many lock-outs is in. */
  waitsForCard(of: Person): void {
    this.cardWait = { account: of.account, rotations: of.rotations };
    this.stand(b64u(of.account) === b64u(this.world.me.account) ? "card_needed" : "waiting");
  }

  stand(state: ChatState): void {
    this.state = state;
    this.#tell({ type: "state", state });
  }

  closes(): void {
    this.isClosed = true;
    this.#tell({ type: "closed" });
  }

  goes(): void {
    this.isGone = true;
    this.#tell({ type: "gone" });
    this.#changeRow({ gone: true });
  }

  /** Changes the person's row, as another of their devices does. */
  changes(change: Partial<ChatListRow>): void {
    this.#changeRow(change);
  }

  /** A lock-out of the person's own: every pass ends, and the sockets with them. */
  endPasses(): void {
    this.#passes.clear();
    this.end(chatCloseCodes.passEnded);
  }

  /** Every socket of the chat ends, as with a network that is lost when no code is given. */
  end(code?: number): void {
    for (const socket of this.sockets.filter(({ kind }) => kind === "chat")) {
      socket.ends(code);
    }
  }

  get live(): readonly FakeSocket[] {
    return this.sockets.filter(({ isOpen }) => isOpen);
  }

  /** Holds the next answer to what begins with `what`: worked out when it is asked, and given with `give`. */
  hold(what: string): HeldAnswer {
    let give = (): void => undefined;
    const given = new Promise<void>((resolve) => {
      give = resolve;
    });
    const held: HeldAnswer = { what, isAsked: false, give, given };
    this.#held.push(held);
    return held;
  }

  // What a phone asks.

  readonly fetch: FetchFn = async (url, init) => {
    const { pathname, searchParams, search } = new URL(url);
    const headers = new Headers(init.headers);
    if (headers.has("authorization") || headers.has("cookie")) {
      return refused("credential_sent");
    }
    const [, object = "", name = "", route = ""] = pathname.split("/");
    const what = `${route}${search}`;
    this.asked.push(what);
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    if (init.method === "POST" && object === "chat") {
      this.tried.push({ what, body: body as Readonly<Record<string, unknown>>, headers: [...headers.keys()].sort() });
    }
    let answer =
      this.answer?.(what) ??
      (object === "chats"
        ? this.#own(name, route, headers.get(CHATS_PROOF_HEADER), body)
        : this.#chat(name, route, headers.get(CHAT_PASS_HEADER), searchParams, body));
    const lost = this.#lost.findIndex((each) => what.startsWith(each) && init.method === "POST");
    if (lost !== -1) {
      this.#lost.splice(lost, 1);
      answer = Response.error();
    }
    const held = this.#held.find((each) => !each.isAsked && what.startsWith(each.what));
    if (held !== undefined) {
      held.isAsked = true;
      await held.given;
    }
    return answer;
  };

  readonly open: OpenSocket = ({ url, headers }: SocketAsk) => {
    const { pathname } = new URL(url);
    const kind = pathname.startsWith("/chats/") ? "list" : "chat";
    const what = kind === "list" ? "live list" : "live";
    this.asked.push(what);
    const pass = headers[CHAT_PASS_HEADER];
    const socket = new FakeSocket(kind, pass, (from, data) => this.#hear(from, data));
    const isTaken = this.answer?.(what) === undefined && (kind === "list" ? (headers[CHATS_PROOF_HEADER] ?? "") !== "" : this.#isGood(pass));
    void Promise.resolve().then(() => {
      if (socket.readyState > 0) {
        return;
      }
      if (!isTaken) {
        socket.ends();
        return;
      }
      const replaced = (each: FakeSocket) => each.kind === kind && (this.devices === "one" || kind === "list" || each.pass === pass);
      for (const before of this.live.filter(replaced)) {
        before.ends(chatCloseCodes.replaced);
      }
      this.sockets.push(socket);
      socket.opens();
      if (kind === "chat") {
        socket.gives(JSON.stringify({ type: "now", ...this.#now() }));
      }
    });
    return socket;
  };

  #own(name: string, route: string, proof: string | null, body: unknown): Response {
    if (proof === null || proof === "" || name !== b64u(this.world.pair.me)) {
      return refused("unauthenticated");
    }
    switch (route) {
      case "pass": {
        this.#given += 1;
        const bytes = new Uint8Array(32);
        new DataView(bytes.buffer).setUint32(0, this.#given);
        const pass = b64u(bytes);
        const until = Date.now() + CHAT_PASS_MS;
        this.#passes.set(pass, until);
        return Response.json({ chat: this.world.pair.chat, pass, can: this.can, until });
      }
      case "list":
        return Response.json({ chats: [this.row] });
      case "set": {
        const nudged = this.#nudged(body);
        if (nudged !== undefined) {
          return nudged;
        }
        const { chat: _, ...change } = body as ChatSetAsk;
        const { read, muted, hidden } = change as { readonly read?: number; readonly muted?: boolean; readonly hidden?: boolean };
        this.#changeRow({
          ...(read === undefined ? {} : { read: Math.max(read, this.row.read) }),
          ...(muted === undefined ? {} : { muted }),
          ...(hidden === undefined ? {} : { hidden }),
        });
        return Response.json({ row: this.row });
      }
      default:
        return refused("not_found");
    }
  }

  /** A full device's nudge (rule 25): `fresh`, `true`, alone, naming no chat, which the object only asks the backend again on; undefined for any other `set`. */
  #nudged(body: unknown): Response | undefined {
    if (typeof body !== "object" || body === null || !("fresh" in body)) {
      return undefined;
    }
    if (body.fresh !== true || Object.keys(body).length !== 1) {
      return refused("invalid_request");
    }
    this.nudges += 1;
    return Response.json({});
  }

  #isGood(pass: string | undefined): boolean {
    return (this.#passes.get(pass ?? "") ?? 0) > Date.now();
  }

  #chat(name: string, route: string, pass: string | null, query: URLSearchParams, body: unknown): Response {
    if (name !== this.world.pair.chat || !this.#isGood(pass ?? undefined)) {
      return refused("no_pass");
    }
    const after = Number(query.get("after") ?? 0);
    if (body !== undefined && (route === "messages" || route === "log" || route === "removals")) {
      const said = body as Readonly<Record<string, unknown>>;
      this.posted.push({ route, body: said });
      const take = {
        messages: (posted: typeof said) => this.#send(posted),
        log: (posted: typeof said) => this.#putEntries(posted),
        removals: (posted: typeof said) => this.#remove(posted),
      };
      return take[route](said);
    }
    switch (route) {
      case "messages":
        return Response.json({ messages: this.#pageOf(this.world.rows, ({ seq }) => seq, query).map(asRow), now: this.#now() });
      case "log":
        return Response.json({ entries: this.world.entries.slice(after).map(b64u), newest: this.#log() });
      case "keys":
        return Response.json({ sets: this.#pageOf(this.sets, ({ epoch }) => epoch, query) });
      case "removals": {
        const removals = this.world.removals.filter(({ n }) => n > after).slice(0, CHAT_PAGE);
        return Response.json({ removals: removals.map((each) => ({ ...each, id: b64u(each.id), removal: b64u(each.removal) })) });
      }
      case "unopened": {
        const { epoch } = body as { readonly epoch: number };
        const at = this.sets.findIndex((each) => each.epoch === epoch);
        this.sets.splice(at, 1, { ...(this.sets[at] as ChatSetRow), unopened: true });
        this.#tell({ type: "unopened", epoch });
        return Response.json({});
      }
      default:
        return refused("not_found");
    }
  }

  /** A message, as rule 9 has its checks, in their order. */
  #send(body: Readonly<Record<string, unknown>>): Response {
    const { world } = this;
    const id = String(body.id);
    const known = this.#taken.get(id);
    if (known !== undefined) {
      return Response.json(known);
    }
    const stops = this.#stops();
    if (stops !== undefined) {
      return refused(stops);
    }
    const card = body.card as { readonly rotations: number; readonly n: number };
    const [count, epoch, log] = [Number(body.count), Number(body.epoch), Number(body.log)];
    if (log > world.entries.length) {
      return refused("invalid_request");
    }
    if (card.rotations !== world.me.card.rotations || card.n !== world.me.card.n) {
      return refused("old_card");
    }
    const set = this.#setOf(body, epoch);
    if (set !== undefined) {
      return set;
    }
    const last = world.rows.filter(({ from }) => b64u(from) === b64u(world.me.account)).at(-1);
    if (count !== (last?.count ?? 0) + 1) {
      return Response.json({ error: "out_of_step", count: last?.count ?? 0, hash: b64u(last?.hash ?? new Uint8Array(32)) }, { status: 409 });
    }
    const envelope = bytesOf(String(body.envelope));
    const row = world.takeSealed({
      ...{ id: bytesOf(id), from: world.me.account, card: { rotations: card.rotations, n: card.n }, count, epoch },
      ...{ log: this.rowLog?.(log) ?? log, envelope },
    });
    this.#tell({ type: "message", ...asRow(row) });
    this.#changeRow({});
    const taken = { seq: row.seq, at: row.at, run: b64u(row.run) };
    this.#taken.set(id, taken);
    return Response.json(taken);
  }

  /** What stops every message here now, by rules 7, 17, 26 and 27. */
  #stops(): "read_only" | "gone" | "closed" | Exclude<ChatState, null> | undefined {
    if (this.can === "read") {
      return "read_only";
    }
    if (this.isGone || this.isClosed) {
      return this.isGone ? "gone" : "closed";
    }
    return this.state ?? undefined;
  }

  /** Takes the set a message brings, by rule 11; or what the message is refused with for its epoch. */
  #setOf(body: Readonly<Record<string, unknown>>, epoch: number): Response | undefined {
    const newest = this.sets.at(-1)?.epoch ?? 0;
    if (typeof body.set !== "string") {
      return epoch !== newest || this.#isDue() ? refused("old_set") : undefined;
    }
    if (!this.#isDue() || epoch !== newest + 1) {
      return refused(this.#isDue() ? "old_set" : "not_due");
    }
    const set = { epoch, set: body.set, unopened: false };
    this.sets.push(set);
    this.isSetDue = false;
    this.#tell({ type: "set", ...set });
    return;
  }

  /** Whether a key set is due: there is none, the newest isn't for both people's newest cards, or the other person said theirs didn't open (rule 11). */
  #isDue(): boolean {
    const newest = this.sets.at(-1);
    if (newest === undefined || this.isSetDue || newest.unopened) {
      return true;
    }
    const read = this.world.core.decodeObject("chat-keys", bytesOf(newest.set));
    const to = read.ok ? (read.object.to as readonly { readonly account: Uint8Array; readonly rotations: number; readonly n: number }[]) : [];
    return [this.world.me, this.world.other].some(
      ({ account, card }) => !to.some((name) => b64u(name.account) === b64u(account) && Number(name.rotations) === card.rotations && Number(name.n) === card.n),
    );
  }

  /** Card entries, as the log's next: its own checks of them are the core's, which the phone that reads them back runs (rule 13). */
  #putEntries(body: Readonly<Record<string, unknown>>): Response {
    const entries = (body.entries as readonly string[]).map(bytesOf);
    const first = entries[0] === undefined ? undefined : this.world.core.decodeObject("chat-card", entries[0]);
    const { n, id } = this.#log();
    if (first?.ok !== true || Number(first.object.n) !== n + 1) {
      return Response.json({ error: "log_moved", n, id }, { status: 409 });
    }
    if (this.dropsEntries) {
      return Response.json({});
    }
    this.world.put(entries);
    this.#tell({ type: "entries", n: n + 1, entries: entries.map(b64u) });
    const wait = this.cardWait;
    const isMet = entries.some((entry) => {
      const read = this.world.core.decodeObject("chat-card", entry);
      const card = read.ok && read.object.card instanceof Uint8Array ? this.world.core.decodeObject("talk-card", read.object.card) : undefined;
      return (
        wait !== undefined &&
        read.ok &&
        b64u(bytesIn(read.object.of)) === b64u(wait.account) &&
        card?.ok === true &&
        Number(card.object.rotations) >= wait.rotations
      );
    });
    if (isMet) {
      this.cardWait = undefined;
      this.stand(null);
    }
    return Response.json({});
  }

  /** A removal of one of the person's own messages (rule 24). */
  #remove(body: Readonly<Record<string, unknown>>): Response {
    const removal = bytesOf(String(body.removal));
    const read = this.world.core.decodeObject("chat-removal", removal);
    const id = read.ok ? b64u(bytesIn(read.object.id)) : "";
    const row = this.world.rows.find((each) => b64u(each.id) === id);
    if (row === undefined || b64u(row.from) !== b64u(this.world.me.account)) {
      return Response.json({ error: "bad_removal", detail: row === undefined ? "unknown_message" : "wrong_account" }, { status: 400 });
    }
    if (row.removal === undefined) {
      this.world.removeWith(row.seq, removal);
      const last = this.world.removals.at(-1);
      if (last !== undefined) {
        this.#tell({ type: "removal", n: last.n, seq: row.seq, id, removal: b64u(removal) });
      }
    }
    return Response.json({});
  }

  /** A page after a number, before one, or the newest. */
  #pageOf<T>(all: readonly T[], numberOf: (each: T) => number, query: URLSearchParams): readonly T[] {
    const limit = Math.min(this.page, Number(query.get("limit") ?? CHAT_PAGE));
    const after = query.get("after");
    if (after !== null) {
      return all.filter((each) => numberOf(each) > Number(after)).slice(0, limit);
    }
    const before = Number(query.get("before") ?? Number.POSITIVE_INFINITY);
    return all.filter((each) => numberOf(each) < before).slice(-limit);
  }

  #log(): { readonly n: number; readonly id: string } {
    const { n, id } = this.world.log;
    return { n, id: b64u(id) };
  }

  #now() {
    const { newest, removed } = this.world;
    return {
      newest: { seq: newest.seq, run: b64u(newest.run) },
      log: this.#log(),
      epoch: this.sets.at(-1)?.epoch ?? 0,
      removals: removed,
      ...{ state: this.state, gone: this.isGone, closed: this.isClosed },
    };
  }

  #keepSet(by: Person): ChatSetRow {
    const epoch = this.world.secrets.length;
    const set = { epoch, set: b64u(this.world.set(epoch, by, [this.world.me, this.world.other])), unopened: false };
    this.sets.push(set);
    return set;
  }

  #hear(from: FakeSocket, data: string): void {
    const [ping, pong] = from.kind === "list" ? [PING_WIRE, PONG_WIRE] : [CHAT_PING, CHAT_PONG];
    if (data === ping) {
      from.gives(pong);
    } else {
      from.ends(chatCloseCodes.notTaken);
    }
  }

  #tell(frame: ChatFrame | (Omit<Extract<ChatFrame, { readonly type: "removal" }>, "n"> & { readonly n: number })): void {
    this.#give("chat", JSON.stringify(frame));
  }

  #give(kind: "chat" | "list", text: string): void {
    for (const socket of this.live.filter((each) => each.kind === kind)) {
      for (let times = this.isTwice ? 2 : 1; times > 0; times -= 1) {
        socket.gives(text);
      }
    }
  }

  /** The row as it is after a change, or after a message. */
  #changeRow(change: Partial<ChatListRow>): void {
    const { rows, pair } = this.world;
    const last = rows.at(-1);
    const row = { ...this.row, ...change, rev: this.row.rev + 1 };
    const isMine = ({ from }: Row): boolean => b64u(from) === b64u(pair.me);
    this.row = {
      ...row,
      newest: last === undefined ? null : { seq: last.seq, at: last.at, mine: isMine(last) },
      unread: rows.filter((each) => !isMine(each) && each.seq > row.read).length,
    };
    this.#give("list", JSON.stringify({ type: "row", ...this.row }));
  }
}

function refused(error: keyof typeof chatRefusals | keyof typeof ownChatRefusals): Response {
  return Response.json({ error }, { status: { ...ownChatRefusals, ...chatRefusals }[error] });
}

/** A refusal with this code, for `answer`. */
export const refusal = refused;

/** A test's talk secrets: what it opened and signed, and the newest card it was told is the account's, which it holds the card given against. */
export interface TestTalk extends OpenTalk {
  drop(): void;
  isDropped: boolean;
  /** What it signed or sealed, by kind, in order: `set 2`, `message`, `removal`, `entries`, `alert`. */
  readonly made: string[];
  /** The chat secrets it made or opened, by epoch: what another phone of the same tests learns of a set it opens. */
  readonly secrets: Map<number, Uint8Array>;
}

/** A person's talk secrets as the crypto core holds them, for the keys of the card they have now. Like the core's own, they sign only under that card. */
export function talkOf(core: SyloCrypto, person: Person): TestTalk {
  const { account, card } = person;
  const read = core.decodeObject("talk-card", card.bytes);
  if (!read.ok) {
    throw new Error("a card of the tests' own is refused");
  }
  const { pk, spk, apk } = read.object;
  const keys: TalkPublic = { rotations: card.rotations, n: card.n, pk: bytesIn(pk), spk: bytesIn(spk), apk: bytesIn(apk) };
  const secrets = new Map<number, Uint8Array>();
  const made: string[] = [];
  const signer = { account, rotations: card.rotations, n: card.n };
  const card8 = { rotations: card.rotations, n: card.n };
  /** Whose a card is. */
  const accountOf = (bytes: Uint8Array): Uint8Array => {
    const said = core.decodeObject("talk-card", bytes);
    return said.ok ? bytesIn(said.object.account) : new Uint8Array();
  };
  /** The core refuses to sign under any card but the newest it is shown, and under one that isn't these keys'. */
  const isNewest = (newest: Uint8Array): boolean => b64u(newest) === b64u(card.bytes);
  const Unknown = { ok: false as const, code: "unknown_key" };
  let drawn = 0;
  const random = (what: string, length: number): Uint8Array => {
    drawn += 1;
    return make32(`${b64u(card.talk)} ${what} ${drawn}`, length);
  };
  return {
    keys,
    isDropped: false,
    made,
    secrets,
    drop() {
      this.isDropped = true;
      secrets.clear();
    },
    async makeKeySet({ newest, chat, epoch, others, log, at }) {
      if (!isNewest(newest)) {
        return Unknown;
      }
      const secret = random(`epoch ${epoch}`, 32);
      const cards = [card.bytes, ...others].toSorted((one, two) => compareBytes(accountOf(one), accountOf(two)));
      const said = { chat, epoch, secret, by: signer, cards, log: { n: log.n, id: log.id }, at, talk: card.talk, random: random("set", 128) };
      const outcome = core.runVector(TALK, "make_key_set", said);
      if (!outcome.ok) {
        return outcome;
      }
      secrets.set(epoch, secret);
      made.push(`set ${epoch}`);
      return { ok: true, set: bytesIn(outcome.outputs.set) };
    },
    async sealMessage({ newest, chat, epoch, id, count, prev, words, reply, seen, log, at }) {
      const secret = secrets.get(epoch);
      if (!isNewest(newest)) {
        return Unknown;
      }
      if (secret === undefined) {
        return { ok: false, code: "wrong_recipient" };
      }
      const said = {
        ...{ chat, epoch, from: account, card: card8, id, count, prev, words, ...(reply === undefined ? {} : { reply }) },
        ...{ seen: { seq: seen.seq, run: seen.run }, log: { n: log.n, id: log.id }, at, secret, talk: card.talk, random: random("seal", 64) },
      };
      const outcome = core.runVector(TALK, "seal_chat_message", said);
      if (!outcome.ok) {
        return outcome;
      }
      made.push("message");
      return { ok: true, id, envelope: bytesIn(outcome.outputs.envelope), hash: bytesIn(outcome.outputs.hash) };
    },
    async makeRemoval({ newest, chat, id, at }) {
      if (!isNewest(newest)) {
        return Unknown;
      }
      const outcome = core.runVector(TALK, "make_removal", { chat, from: account, card: card8, id, at, talk: card.talk });
      made.push("removal");
      return outcome.ok ? { ok: true, removal: bytesIn(outcome.outputs.removal) } : outcome;
    },
    async makeCardEntries({ newest, chat, log, brings, line, cut, other, at }) {
      if (!isNewest(newest)) {
        return Unknown;
      }
      const said = {
        ...{ chat, n: log.n + 1, prev: log.id, step: brings === null ? "own" : "brought", of: brings === null ? account : accountOf(brings) },
        ...{ line: [...line], at, signer, talk: card.talk, card: brings ?? card.bytes, cut: { seq: cut.seq, run: cut.run } },
        ...(other === undefined ? {} : { other }),
      };
      const outcome = core.runVector(TALK, "make_card_entry", said);
      made.push(brings === null ? "own entry" : "brought entry");
      return outcome.ok ? { ok: true, entries: [bytesIn(outcome.outputs.entry)] } : outcome;
    },
    async makeAlert({ newest, chat, id, words, to, at }) {
      if (!isNewest(newest)) {
        return Unknown;
      }
      const outcome = core.runVector(TALK, "make_alert", { chat, id, words, card: card.bytes, to, at, talk: card.talk, random: random("alert", 640) });
      return outcome.ok ? { ok: true, alert: bytesIn(outcome.outputs.alert) } : outcome;
    },
    async sealAlertKeys({ newest, alertPk, people }) {
      if (!isNewest(newest)) {
        return Unknown;
      }
      // the tests' stand-in for the item, refused as the core refuses one (rule 382): someone twice or a name no card has, and more than 1000
      const accounts = people.map((each) => b64u(each.account));
      if (new Set(accounts).size !== accounts.length || people.some((each) => !isAlertName(each.name))) {
        return { ok: false, code: "invalid_object" };
      }
      if (people.length > 1000) {
        return { ok: false, code: "too_large" };
      }
      made.push("alert keys");
      const item = { to: b64u(alertPk), card: b64u(card.bytes), people: people.map((each) => [b64u(each.account), each.rotations, each.n, each.name]) };
      return { ok: true, sealed: new TextEncoder().encode(JSON.stringify(item)) };
    },
    async openKeySet({ chat, epoch, set, card: maker }) {
      const { rotations, n, talk } = card;
      const opened = core.runVector(TALK, "open_key_set", { chat, epoch, set, card: maker, account, rotations, n, talk });
      if (opened.ok) {
        secrets.set(epoch, bytesIn(opened.outputs.secret));
      }
      return opened.ok ? { ok: true } : { ok: false, code: opened.code };
    },
    async openMessage({ chat, epoch, from, id, envelope, card: sender }) {
      const secret = secrets.get(epoch);
      if (secret === undefined) {
        throw new Error("no set of that epoch was opened");
      }
      const opened = core.runVector(TALK, "open_chat_message", { chat, epoch, from, id, envelope, secret, card: sender });
      // the vectors' runner gives no signed message: a stand-in that names this one, which the engine only keeps and hands to a report
      const signed = new TextEncoder().encode(`signed ${encodeBase64url(id)}`);
      return opened.ok
        ? { ok: true, message: opened.outputs as unknown as Extract<ReturnType<OpenTalk["openMessage"]>, { ok: true }>["message"], signed }
        : opened;
    },
  };
}

export const bytesOf = (text: string): Uint8Array => decodeBase64url(text) ?? new Uint8Array();
export { make };

/**
 * For tests only: the person's chats with several contacts, each its own `ChatServer` over one person `me`, behind one edge. The person's own object
 * lists every chat's row, and hands out a pass of the chat that is asked for; each chat answers for itself.
 */
export class ChatServers {
  readonly chats: readonly ChatServer[];
  /** The most chats with a socket open at one moment. */
  most = 0;

  constructor(chats: readonly ChatServer[]) {
    this.chats = chats;
  }

  /** The chat with `other`, by account. */
  with(other: Uint8Array | string): ChatServer {
    const account = typeof other === "string" ? other : b64u(other);
    const found = this.chats.find(({ world }) => b64u(world.pair.other) === account);
    if (found === undefined) {
      throw new Error("no such chat");
    }
    return found;
  }

  /** Every chat's sockets that are open now, of one kind. */
  live(kind: "chat" | "list"): number {
    return this.chats.reduce((count, chat) => count + chat.live.filter((each) => each.kind === kind).length, 0);
  }

  readonly fetch: FetchFn = async (url, init) => {
    const { pathname } = new URL(url);
    const [, object = "", name = "", route = ""] = pathname.split("/");
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    if (object === "chats") {
      if (route.startsWith("list")) {
        const first = this.chats[0];
        const answer = first === undefined ? undefined : await first.fetch(url, init);
        return answer?.ok === true ? Response.json({ chats: this.chats.map(({ row }) => row) }) : (answer ?? Response.error());
      }
      const said = (body ?? {}) as { readonly with?: string; readonly chat?: string };
      const chat = this.chats.find(({ world }) => b64u(world.pair.other) === said.with || world.pair.chat === said.chat);
      return chat === undefined ? refused("not_found") : await chat.fetch(url, init);
    }
    const chat = this.chats.find(({ world }) => world.pair.chat === name);
    return chat === undefined ? refused("no_pass") : await chat.fetch(url, init);
  };

  readonly open: OpenSocket = (ask: SocketAsk) => {
    const { pathname } = new URL(ask.url);
    const [, , name = ""] = pathname.split("/");
    const chat = pathname.startsWith("/chats/") ? this.chats[0] : this.chats.find(({ world }) => world.pair.chat === name);
    const socket = (chat ?? (this.chats[0] as ChatServer)).open(ask);
    // after the chat's own turn, which opens it
    void Promise.resolve().then(() => {
      this.most = Math.max(this.most, this.live("chat"));
    });
    return socket;
  };
}
