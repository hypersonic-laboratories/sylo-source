// Two people and their phones, for the tests of a chat's object: what only a native device makes (cards, entries, key sets, sealed messages, removals) comes
// from the crypto module's test build and its vector dispatcher, as in ../test-peers.ts. `ChatPair` keeps what an honest device would know of the chat, so a
// test says only what it changes.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { SyloCrypto, TapeMap } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_ALERT_BYTES, CHAT_PASS_HEADER, CHAT_PASS_MS, CHAT_PONG, type ChatFrame, type ChatRefusal, chatRefusals } from "@sylo/protocol/chat";
import { expect, vi } from "vitest";
import type { TestPerson } from "../test-backend.ts";
import { arkOf, bytesOf, type LineKey, lineKey, native, vector } from "../test-peers.ts";
import { type ChatEnv, chatFromSylo, chatStub } from "./chat-stub.ts";
import type { AccountSaid, ChatApi, LineStatement, PassKind } from "./own-object.ts";
import { chatRoute } from "./routes.ts";
import type { OwnTold, TestOwnObject } from "./test-own-object.ts";

const TALK = "crypto-objects-talk";
const PEERS = "crypto-objects-peers";

/** The tests' bindings that aren't a deployment's every one (vitest.config.ts). */
const bound = env as unknown as Required<ChatEnv> & { readonly CHAT_PEOPLE: DurableObjectNamespace<TestOwnObject> };

export const random = (length: number): Uint8Array => crypto.getRandomValues(new Uint8Array(length));
export const zero = (): Uint8Array => new Uint8Array(32);
export const b64u = (data: Uint8Array): string => encodeBase64url(data);

const DAY = 86_400_000;

/**
 * Sets the clock to tomorrow's noon, UTC, and leaves it running on the timers' real time: no test runs into the end of a day, and an alarm set by this clock is
 * always still to come by the platform's own, so it never fires by itself. A test that waits for one moves the clock (`later`) and runs it.
 */
export function atNoon(): void {
  vi.useFakeTimers({ toFake: ["Date"], now: (Math.floor(Date.now() / DAY) + 1) * DAY + DAY / 2 });
}

export function later(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}

/** Waits until `check` passes. Unlike `vi.waitFor` it never moves the clock of a test that set one. */
export async function eventually(check: () => unknown): Promise<void> {
  const until = performance.now() + 5000;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (performance.now() > until) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
}

/** A signed object with one bit of its signature changed: its bytes start with the signature, after 7 of its map's. */
export function forged(signed: Uint8Array): Uint8Array {
  return signed.map((byte, at) => (at === 20 ? byte ^ 1 : byte));
}

/** An answer is this refusal, with the status the spec gives it and this beside the code. */
export function expectRefused(answer: Answer, code: ChatRefusal, says: Readonly<Record<string, unknown>> = {}): void {
  expect([answer.status, answer.body]).toEqual([chatRefusals[code], { error: code, ...says }]);
}

export function expectTaken(answer: Answer): void {
  expect([answer.status, answer.body.error]).toEqual([200, undefined]);
}

async function sha256(...parts: readonly Uint8Array[]): Promise<Uint8Array> {
  const joined = await new Blob(parts.map((part) => part.slice().buffer)).arrayBuffer();
  return new Uint8Array(await crypto.subtle.digest("SHA-256", joined));
}

/** How a statement names a rotation head, or the account before the first (the crypto objects spec, rule 356): a hash of `["sylo/v1/peer-line-head", id]`. */
function headHash(id: Uint8Array): Promise<Uint8Array> {
  const tag = new TextEncoder().encode("sylo/v1/peer-line-head");
  return sha256(new Uint8Array([0x82, 0x60 + tag.length]), tag, new Uint8Array([0x58, 0x20]), id);
}

interface Statement extends LineStatement {
  readonly bytes: Uint8Array;
}

interface Keys {
  readonly ark: Uint8Array;
  readonly identity: Uint8Array;
  readonly head: Uint8Array;
}

interface Card {
  readonly rotations: number;
  readonly n: number;
  readonly talk: Uint8Array;
  readonly bytes: Uint8Array;
}

/** The root key and the identity of an account after the rotation head `head`, or its first ones, with the account's own id. */
async function newKeys(phone: SyloCrypto, head: Uint8Array, ark: Uint8Array = random(32)): Promise<Keys> {
  return { ark, identity: bytesOf(vector(phone, "crypto-objects", "derive_account", { ark }).identity, "the identity"), head: await headHash(head) };
}

/** One person's full device: the root key, the line, and the talk card in use. */
export class ChatPerson {
  readonly phone: SyloCrypto;
  readonly account: Uint8Array;
  readonly #signer: LineKey;
  #keys: Keys;
  line: readonly Statement[];
  rotations: number;
  card: Card;

  /** With `was`, a device that has everything another one has; without, a new account with its line's first statement and its first card. */
  private constructor(phone: SyloCrypto, account: Uint8Array, signer: LineKey, keys: Keys, was?: Pick<ChatPerson, "line" | "rotations" | "card">) {
    this.phone = phone;
    this.account = account;
    this.#signer = signer;
    this.#keys = keys;
    this.line = was?.line ?? [];
    this.rotations = was?.rotations ?? 0;
    if (was === undefined) {
      this.#state("first");
    }
    this.card = was?.card ?? this.#makeCard(1);
  }

  static async make(): Promise<ChatPerson> {
    const phone = native();
    const account = random(32);
    return new ChatPerson(phone, account, await lineKey(phone), await newKeys(phone, account));
  }

  /** The phone of a person whose chain and Sylo are real (../test-backend.ts): their account and its root key. */
  static async of(person: TestPerson): Promise<ChatPerson> {
    const phone = native();
    return new ChatPerson(phone, person.account, await lineKey(phone), await newKeys(phone, person.account, arkOf(person.device)));
  }

  get id(): string {
    return b64u(this.account);
  }

  /** What this person's own object says once the backend answered it (rule 15), of a Sylo that never moved to a computer. */
  get said(): Extract<AccountSaid, { readonly gone: false }> {
    const [first] = this.line;
    const tip = this.line.at(-1);
    return {
      gone: false,
      paused: false,
      head: 0,
      rotations: this.rotations,
      ...(first === undefined ? {} : { first: first.id }),
      ...(tip === undefined ? {} : { tip: { n: tip.n, id: tip.id } }),
    };
  }

  #state(step: "first" | "set" | "rotate", extra: TapeMap = {}): void {
    const said = vector(this.phone, PEERS, "make_line_statement", {
      account: this.account,
      at: Date.now() - 1000 + this.line.length,
      n: this.line.length,
      step,
      prev: this.line.at(-1)?.id ?? this.account,
      rotations: this.rotations,
      identity: this.#keys.identity,
      floor: 0,
      head: this.#keys.head,
      ...extra,
      set: [this.#signer.kid],
      key: { pk: this.#signer.pk, alg: "es256" },
      secret: this.#signer.secret,
    });
    this.line = [...this.line, { n: this.line.length, bytes: bytesOf(said.statement, "a statement"), id: bytesOf(said.id, "its id") }];
  }

  #makeCard(n: number): Card {
    const talk = random(32);
    const members = { account: this.account, rotations: this.rotations, n, talk, alert: random(32), ark: this.#keys.ark, at: Date.now() - 1000 };
    return { rotations: this.rotations, n, talk, bytes: bytesOf(vector(this.phone, TALK, "make_talk_card", members).card, "the card") };
  }

  /** The next talk card under the same identity. */
  nextCard(): void {
    this.card = this.#makeCard(this.card.n + 1);
  }

  /** One more statement under the same identity, as a newly trusted key leaves one. A time of its own makes it another than a twin's. */
  restate(at: number = Date.now() - 900): void {
    this.#state("set", { at });
  }

  /** A lock-out: another root key, a handoff on the line, and a card of the new identity. */
  async lockOut(): Promise<void> {
    const was = this.#keys.identity;
    this.#keys = await newKeys(this.phone, random(32));
    this.rotations += 1;
    this.#state("rotate", { was });
    this.card = this.#makeCard(1);
  }

  /** The line started over: another statement 0, and the next card. */
  startOver(): void {
    this.line = [];
    this.#state("first", { at: Date.now() - 500 });
    this.nextCard();
  }

  /** Another phone that has everything this one has now, and goes its own way from here: the one about to be locked out. */
  twin(): ChatPerson {
    return new ChatPerson(this.phone, this.account, this.#signer, this.#keys, this);
  }
}

export interface EntryChanges {
  /** The other person's device writes it, as `brought`. */
  readonly by?: ChatPerson;
  readonly cut?: { readonly seq: number; readonly run: Uint8Array };
  /** Split into this many entries, all but the last with `more` and one statement each. */
  readonly parts?: number;
  readonly n?: number;
  readonly prev?: Uint8Array;
  readonly chat?: string;
  readonly other?: Uint8Array;
}

export interface MessageChanges {
  readonly id?: Uint8Array;
  readonly count?: number;
  readonly epoch?: number;
  readonly secret?: Uint8Array;
  readonly words?: string;
  readonly chat?: string;
  readonly card?: { readonly rotations: number; readonly n: number };
  /** Members of the body, over what the envelope says. */
  readonly body?: Readonly<Record<string, unknown>>;
  readonly set?: Uint8Array;
  readonly entries?: readonly Uint8Array[];
}

export interface Message {
  readonly id: Uint8Array;
  readonly body: Readonly<Record<string, unknown>>;
  readonly envelope: Uint8Array;
}

export interface Answer {
  readonly status: number;
  readonly headers: Headers;
  // biome-ignore lint/suspicious/noExplicitAny: an answer as it came, whose members each test checks.
  readonly body: any;
}

/** A pass in a device's hands. */
export interface Pass {
  readonly bytes: Uint8Array;
  readonly hash: Uint8Array;
  readonly device: string;
}

/** The stand-in for a person's own object. */
export function ownObject(person: Pick<ChatPerson, "id">): DurableObjectStub<TestOwnObject> {
  return bound.CHAT_PEOPLE.get(bound.CHAT_PEOPLE.idFromName(`${person.id}.main`));
}

export interface AskInit {
  readonly pass?: Uint8Array;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

/** A request as a device sends it, through the Worker's route. */
export async function ask(chat: string, method: string, path: string, init: AskInit = {}): Promise<Answer> {
  const headers = new Headers(init.headers);
  if (init.pass !== undefined) {
    headers.set(CHAT_PASS_HEADER, b64u(init.pass));
  }
  const body = init.body === undefined ? {} : { body: typeof init.body === "string" ? init.body : JSON.stringify(init.body) };
  const response = await chatRoute(new Request(`https://edge.test/chat/${chat}/${path}`, { method, headers, ...body }), env);
  return { status: response.status, headers: response.headers, body: await response.json() };
}

/** A device's socket, with every frame it got. */
export interface Live {
  readonly frames: ChatFrame[];
  /** How many of its pings were answered. */
  readonly pongs: () => number;
  readonly socket: WebSocket;
  readonly closed: () => number | undefined;
}

export class ChatPair {
  readonly a: ChatPerson;
  readonly b: ChatPerson;
  readonly chat: string;
  /** The chat as the honest devices know it. */
  log: { readonly n: number; readonly id: Uint8Array } = { n: 0, id: zero() };
  newest: { readonly seq: number; readonly run: Uint8Array } = { seq: 0, run: zero() };
  epoch = 0;
  secret: Uint8Array = zero();
  readonly #sent = new Map<string, { readonly count: number; readonly hash: Uint8Array }>();
  /** How many statements of each line the log has, and of which line. */
  readonly #carried = new Map<string, { readonly first: string; readonly count: number }>();

  constructor(a: ChatPerson, b: ChatPerson) {
    const named = a.phone.directChat(a.account, b.account);
    if (!named.ok) {
      throw new Error("no chat of these two");
    }
    this.a = a;
    this.b = b;
    this.chat = named.chat;
  }

  /** Two people whose own objects answer the chat. */
  static async make(): Promise<ChatPair> {
    const pair = new ChatPair(await ChatPerson.make(), await ChatPerson.make());
    await pair.says(pair.a);
    await pair.says(pair.b);
    return pair;
  }

  /** Two people with a sending pass each, both of whose entries are in, and the first message, sent by `a`. */
  static async open(): Promise<{ readonly chat: ChatPair; readonly a: Pass; readonly b: Pass }> {
    const chat = await ChatPair.make();
    const [a, b] = [await chat.pass(chat.a), await chat.pass(chat.b)];
    await chat.enter(a);
    const said = await chat.say(a, chat.a);
    if (said.status !== 200) {
      throw new Error(`the first message was refused: ${JSON.stringify(said.body)}`);
    }
    return { chat, a, b };
  }

  get api(): ChatApi {
    return chatFromSylo(bound.CHAT, env.SYLO_ENV, this.chat);
  }

  get stub(): ReturnType<typeof chatStub> {
    return chatStub(bound.CHAT, env.SYLO_ENV, this.chat);
  }

  /** What the chat's object has stored: one query of its own database. */
  rows(sql: string, ...values: SqlStorageValue[]): Promise<Record<string, SqlStorageValue>[]> {
    return runInDurableObject(this.stub, (_chat, state) => state.storage.sql.exec(sql, ...values).toArray());
  }

  otherThan(person: ChatPerson): ChatPerson {
    return person.id === this.a.id ? this.b : this.a;
  }

  /** The person's own object says this from here on: where their line is now, unless something else is given. */
  async says(person: ChatPerson, said: AccountSaid = person.said): Promise<void> {
    await ownObject(person).says(said);
  }

  async told<W extends OwnTold["what"]>(person: ChatPerson, what: W): Promise<Extract<OwnTold, { readonly what: W }>[]> {
    const told = (await ownObject(person).told()) as readonly OwnTold[];
    return told.filter((each): each is Extract<OwnTold, { readonly what: W }> => each.what === what);
  }

  async pass(person: ChatPerson, kind: PassKind = "send", device: string = b64u(random(16))): Promise<Pass> {
    const bytes = random(32);
    const hash = await sha256(bytes);
    const heard = await this.api.placePass({ hash, account: person.id, other: this.otherThan(person).id, device, kind, until: Date.now() + CHAT_PASS_MS });
    if (!heard.ok) {
      throw new Error(`the pass was refused: ${heard.code}`);
    }
    return { bytes, hash, device };
  }

  /** The statements of a line that the log hasn't got: all of them, for one that started over. */
  #untold(of: ChatPerson): readonly Uint8Array[] {
    const carried = this.#carried.get(of.id);
    return of.line.slice(carried?.first === firstOf(of) ? carried.count : 0).map(({ bytes }) => bytes);
  }

  /** The entry that comes next in the log for `of`, or the run of them. It isn't in the log until `logged` says so. */
  entry(of: ChatPerson, changes: EntryChanges = {}): readonly Uint8Array[] {
    const { by, parts = 1 } = changes;
    const statements = this.#untold(of);
    const signer = by ?? of;
    const entries: Uint8Array[] = [];
    let place = { n: changes.n ?? this.log.n + 1, prev: changes.prev ?? this.log.id };
    for (let part = 1; part <= parts; part += 1) {
      const ends = part === parts;
      const said = {
        chat: changes.chat ?? this.chat,
        ...place,
        step: by === undefined ? "own" : "brought",
        of: of.account,
        line: ends ? statements.slice(part - 1) : statements.slice(part - 1, part),
        at: Date.now() - 500,
        signer: { account: signer.account, rotations: signer.card.rotations, n: signer.card.n },
        talk: signer.card.talk,
        ...(ends ? { card: of.card.bytes, cut: changes.cut ?? { ...this.newest } } : { more: true }),
        ...(ends && changes.other !== undefined ? { other: changes.other } : {}),
      };
      const entry = bytesOf(vector(of.phone, TALK, "make_card_entry", said).entry, "the entry");
      entries.push(entry);
      place = { n: place.n + 1, prev: idOf(of.phone, entry) };
    }
    return entries;
  }

  /** The log took these entries about `of`. */
  logged(of: ChatPerson, entries: readonly Uint8Array[]): void {
    const last = entries.at(-1);
    if (last !== undefined) {
      this.log = { n: this.log.n + entries.length, id: idOf(of.phone, last) };
      this.#carried.set(of.id, { first: firstOf(of), count: of.line.length });
    }
  }

  putLog(pass: Pass, entries: readonly Uint8Array[]): Promise<Answer> {
    return ask(this.chat, "POST", "log", { pass: pass.bytes, body: { entries: entries.map(b64u) } });
  }

  /** Puts the next entry about `of` in, and keeps it when it was taken. */
  async put(pass: Pass, of: ChatPerson, changes: EntryChanges = {}): Promise<Answer> {
    const entries = this.entry(of, changes);
    const answer = await this.putLog(pass, entries);
    if (answer.status === 200) {
      this.logged(of, entries);
    }
    return answer;
  }

  /** Both people's entries, as the first device to open the chat writes them (rule 14): `a`'s own, and `b`'s as brought. */
  async enter(pass: Pass): Promise<void> {
    const own = await this.put(pass, this.a);
    const brought = await this.put(pass, this.b, { by: this.a });
    if (own.status !== 200 || brought.status !== 200) {
      throw new Error(`an entry was refused: ${JSON.stringify([own.body, brought.body])}`);
    }
  }

  /** The key set of the chat's next epoch, sealed to both people's cards, and its secret. */
  set(by: ChatPerson, changes: SetChanges = {}): { readonly set: Uint8Array; readonly secret: Uint8Array; readonly epoch: number } {
    const secret = random(32);
    const epoch = changes.epoch ?? this.epoch + 1;
    const people = [this.a, this.b].sort((one, two) => compare(one.account, two.account));
    const said = {
      chat: changes.chat ?? this.chat,
      epoch,
      secret,
      by: { account: by.account, rotations: by.card.rotations, n: by.card.n },
      cards: [...(changes.cards ?? people.map(({ card }) => card.bytes))],
      log: { ...(changes.log ?? this.log) },
      at: Date.now() - 400,
      talk: by.card.talk,
      random: random(128),
    };
    return { set: bytesOf(vector(by.phone, TALK, "make_key_set", said).set, "the key set"), secret, epoch };
  }

  /** A message as `from`'s device signs and seals it now, and the body it goes in. */
  message(from: ChatPerson, changes: MessageChanges = {}): Message {
    const { count, hash } = this.#sent.get(from.id) ?? { count: 0, hash: zero() };
    const said = {
      chat: changes.chat ?? this.chat,
      epoch: changes.epoch ?? this.epoch,
      from: from.account,
      card: changes.card ?? { rotations: from.card.rotations, n: from.card.n },
      id: changes.id ?? random(16),
      count: changes.count ?? count + 1,
    };
    const sealed = vector(from.phone, TALK, "seal_chat_message", {
      ...said,
      prev: said.count === 1 ? zero() : hash,
      words: changes.words ?? "See you at 7?",
      seen: { ...this.newest },
      // Before any entry is in there is none to name: a device that sends all the same makes one up.
      log: this.log.n === 0 ? { n: 1, id: random(32) } : { ...this.log },
      at: Date.now() - 300,
      secret: changes.secret ?? this.secret,
      talk: from.card.talk,
      random: random(64),
    });
    const envelope = bytesOf(sealed.envelope, "the envelope");
    const body = {
      id: b64u(said.id),
      card: said.card,
      count: said.count,
      epoch: said.epoch,
      log: Math.max(1, this.log.n),
      envelope: b64u(envelope),
      alert: b64u(random(CHAT_ALERT_BYTES)),
      ...(changes.set === undefined ? {} : { set: b64u(changes.set) }),
      ...(changes.entries === undefined ? {} : { entries: changes.entries.map(b64u) }),
      ...changes.body,
    };
    return { id: said.id, body, envelope };
  }

  /** Sends `message`, and when it was taken knows it from here on. */
  async send(pass: Pass, from: ChatPerson, message: Message): Promise<Answer> {
    const answer = await ask(this.chat, "POST", "messages", { pass: pass.bytes, body: message.body });
    if (answer.status === 200 && answer.body.seq === this.newest.seq + 1) {
      const hash = await sha256(message.envelope);
      const run = from.phone.chatRun({ chat: this.chat, before: this.newest.run, seq: answer.body.seq, hash });
      if (!run.ok || b64u(run.run) !== answer.body.run) {
        throw new Error("the running hash isn't the one a device works out");
      }
      this.#sent.set(from.id, { count: message.body.count as number, hash });
      this.newest = { seq: answer.body.seq, run: run.run };
    }
    return answer;
  }

  /** Sends what an honest device would, with the next key set when `renew` says so or there is none yet. */
  async say(pass: Pass, from: ChatPerson, changes: MessageChanges & { readonly renew?: boolean } = {}): Promise<Answer> {
    const { renew = this.epoch === 0, ...rest } = changes;
    const next = renew ? this.set(from) : undefined;
    const answer = await this.send(pass, from, this.message(from, { ...next, ...rest }));
    if (answer.status === 200 && next !== undefined) {
      this.epoch = next.epoch;
      this.secret = next.secret;
    }
    return answer;
  }

  /** A signed removal of the message `id` by `from`. */
  removal(from: ChatPerson, id: Uint8Array, chat: string = this.chat): Uint8Array {
    const card = { rotations: from.card.rotations, n: from.card.n };
    const said = { chat, from: from.account, card, id, at: Date.now() - 200, talk: from.card.talk };
    return bytesOf(vector(from.phone, TALK, "make_removal", said).removal, "the removal");
  }

  remove(pass: Pass, removal: Uint8Array): Promise<Answer> {
    return ask(this.chat, "POST", "removals", { pass: pass.bytes, body: { removal: b64u(removal) } });
  }

  get(pass: Pass, path: string): Promise<Answer> {
    return ask(this.chat, "GET", path, { pass: pass.bytes });
  }

  /** The chat's live socket, open under this pass, once its first frame came. */
  async live(pass: Pass): Promise<Live> {
    const headers = { upgrade: "websocket", [CHAT_PASS_HEADER]: b64u(pass.bytes) };
    const response = await chatRoute(new Request(`https://edge.test/chat/${this.chat}/live`, { headers }), env);
    const socket = response.webSocket;
    if (socket === null) {
      throw new Error(`no socket: ${response.status}`);
    }
    const frames: ChatFrame[] = [];
    let code: number | undefined;
    let pongs = 0;
    socket.addEventListener("message", (event) => {
      if (event.data === CHAT_PONG) {
        pongs += 1;
      } else {
        frames.push(JSON.parse(String(event.data)) as ChatFrame);
      }
    });
    socket.addEventListener("close", (event) => {
      ({ code } = event);
    });
    socket.accept();
    await eventually(() => expect(frames).not.toHaveLength(0));
    return { frames, pongs: () => pongs, socket, closed: () => code };
  }
}

export interface SetChanges {
  readonly epoch?: number;
  readonly chat?: string;
  readonly log?: { readonly n: number; readonly id: Uint8Array };
  readonly cards?: readonly Uint8Array[];
}

const firstOf = (person: ChatPerson): string => b64u(person.line[0]?.id ?? zero());

/** An entry's id, as the next one names it. */
export function idOf(phone: SyloCrypto, entry: Uint8Array): Uint8Array {
  const read = phone.decodeObject("chat-card", entry);
  if (!read.ok) {
    throw new Error(`an entry of the tests' own is refused: ${read.code}`);
  }
  return read.id;
}

function compare(a: Uint8Array, b: Uint8Array): number {
  const at = a.findIndex((byte, index) => byte !== b[index]);
  return at === -1 ? 0 : (a[at] ?? 0) - (b[at] ?? 0);
}
