// For tests only: two people and their chat as an honest object holds it, made by the crypto core's test build with fixed keys and times, so the same calls
// give the same bytes every time. What a phone makes with a talk key (cards, entries, sets, messages, removals) comes from the core's vector operations.
import type { KnownLine, SyloCrypto, TapeMap, TapeValue } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { ChatRow } from "@sylo/protocol/chat";
import type { TalkNumber } from "../people/talk-keys.ts";
import { sha256 } from "../platform/sha256.ts";
import { nothing } from "./bytes.ts";
import type { ChatLines, ChatPair } from "./chat-log.ts";
import type { ChatOpener, OpenAnswer } from "./held-chat.ts";

const TALK = "crypto-objects-talk";
const PEERS = "crypto-objects-peers";
/** When everything here happens: 24 December 2026, noon. */
const NOON = 1_798_113_600_000;

const hex = (digits: string): Uint8Array => Uint8Array.from(digits.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));
// biome-ignore-start lint/security/noSecrets: a key made up for these tests
/** The P-256 key that both people's line statements are signed with: a phone's own, held here in the clear. */
const LINE_KEY = {
  pk: hex("04c881e049b463bd3091e009d7407f71d1e48737e4a45dc7c6b0e4c0a6f933068277571d7bfbd905ddb23b9d56ccbbf7477c06bc9c61a4b75c96055f1afe25e763"),
  secret: hex("42bc22c85de0f994029e8d544d25cf6cfce01fe5c031c21b153500d854fa3793"),
};
// biome-ignore-end lint/security/noSecrets: a key made up for these tests

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
/** Bytes that look random and are the same for the same label. */
export const made = (label: string, length = 32): Uint8Array =>
  Uint8Array.from({ length }, (_, at) => sha256(text(`${label}/${Math.floor(at / 32)}`))[at % 32] ?? 0);
export const b64u = (data: Uint8Array): string => encodeBase64url(data);

/** One vector operation of the core, which these tests expect to be taken. */
export function make(core: SyloCrypto, spec: string, operation: string, inputs: TapeMap): TapeMap {
  const outcome = core.runVector(spec, operation, inputs);
  if (!outcome.ok) {
    throw new Error(`${operation} was refused: ${outcome.code}`);
  }
  return outcome.outputs;
}

export function bytesIn(value: TapeValue | undefined): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new TypeError("not bytes");
  }
  return value;
}

interface Statement {
  readonly n: number;
  readonly id: Uint8Array;
  readonly bytes: Uint8Array;
}

export interface MadeCard extends TalkNumber {
  readonly talk: Uint8Array;
  readonly bytes: Uint8Array;
  /** The card's alert secret, which opens the alerts sealed to it. */
  readonly alert?: Uint8Array;
}

/** What anybody sees of a person whose keys a phone holds for real, which nothing here can sign for: their line, and the talk card they published. */
export type Published = Pick<Person, "account" | "line" | "rotations"> & { readonly card: Omit<MadeCard, "talk"> };

/** One person: their root key, their line and their newest talk card. */
export class Person {
  readonly account: Uint8Array;
  readonly #core: SyloCrypto;
  readonly #name: string;
  #ark: Uint8Array;
  #head: Uint8Array;
  #made = 0;
  line: readonly Statement[] = [];
  rotations = 0;
  card: MadeCard;

  constructor(core: SyloCrypto, name: string, was?: Person) {
    this.#core = core;
    this.#name = name;
    this.account = was?.account ?? made(`${name} account`);
    this.#ark = was === undefined ? made(`${name} ark`) : was.#ark;
    this.#head = was === undefined ? this.account : was.#head;
    this.line = was?.line ?? [];
    this.rotations = was?.rotations ?? 0;
    if (was === undefined) {
      this.#state("first");
    }
    this.card = was?.card ?? this.#makeCard(1);
  }

  get #identity(): Uint8Array {
    return bytesIn(make(this.#core, "crypto-objects", "derive_account", { ark: this.#ark }).identity);
  }

  /** Their identity key now, as a pin of theirs would hold it. */
  get identity(): Uint8Array {
    return this.#identity;
  }

  #label(what: string): string {
    this.#made += 1;
    return `${this.#name} ${what} ${this.#made}`;
  }

  #state(step: "first" | "set" | "rotate", was?: Uint8Array): void {
    const tag = text("sylo/v1/peer-line-head");
    const said = make(this.#core, PEERS, "make_line_statement", {
      account: this.account,
      at: NOON + this.#made + this.line.length * 1000,
      n: this.line.length,
      step,
      prev: this.line.at(-1)?.id ?? this.account,
      rotations: this.rotations,
      identity: this.#identity,
      floor: 0,
      head: sha256(new Uint8Array([0x82, 0x60 + tag.length, ...tag, 0x58, 0x20, ...this.#head])),
      ...(was === undefined ? {} : { was }),
      set: [this.#core.keyId("es256", LINE_KEY.pk)],
      key: { pk: LINE_KEY.pk, alg: "es256" },
      secret: LINE_KEY.secret,
    });
    this.line = [...this.line, { n: this.line.length, id: bytesIn(said.id), bytes: bytesIn(said.statement) }];
  }

  #makeCard(n: number): MadeCard {
    const talk = made(this.#label("talk"));
    const said = { account: this.account, rotations: this.rotations, n, talk, alert: made(this.#label("alert")), ark: this.#ark, at: NOON };
    return { rotations: this.rotations, n, talk, alert: said.alert, bytes: bytesIn(make(this.#core, TALK, "make_talk_card", said).card) };
  }

  /** The next card under the same identity. */
  nextCard(): void {
    this.card = this.#makeCard(this.card.n + 1);
  }

  /** One more statement on the line, as a newly trusted key leaves one. */
  restate(): void {
    this.#made += 1;
    this.#state("set");
  }

  /** A lock-out: another root key, a statement that hands the line over, and the new identity's first card. */
  lockOut(): void {
    this.rotate();
    this.firstCard();
  }

  /** A lock-out by a build that makes no talk card: another root key and the statement that hands the line over, and the card as it was. */
  rotate(): void {
    const was = this.#identity;
    this.#ark = made(this.#label("ark"));
    this.#head = made(this.#label("head"));
    this.rotations += 1;
    this.#state("rotate", was);
  }

  /** The first card of the identity there is now, as the next device of theirs that makes talk keys makes it. */
  firstCard(): void {
    this.card = this.#makeCard(1);
  }

  /** The line started over: another statement 0, and the next card. */
  startOver(): void {
    this.lineOver();
    this.nextCard();
  }

  /**
   * Another statement 0 and the card as it was: where the backend held no line, the moment between the new statement and the next card, which goes right
   * after it (crypto objects spec, rule 357; the chats spec, rule 18).
   */
  lineOver(): void {
    this.#made += 1;
    this.line = [];
    this.#state("first");
  }

  static published(core: SyloCrypto, { account, line, rotations, card }: Published): Person {
    const person = new Person(core, "a phone's own");
    return Object.assign(person, { account, line, rotations, card: { ...card, talk: nothing() } });
  }

  /** Another who holds all that this one does now, and goes on alone: a phone about to be locked out, or whoever has its keys. */
  twin(name: string): Person {
    return new Person(this.#core, name, this);
  }

  /** This person's line as a device knows it: to its statement `to`, the newest one unless said, or null for its first id alone; and with the statements. */
  known(to: number | null = this.line.length - 1, walked = true): KnownLine {
    const [first] = this.line;
    const statement = to === null ? undefined : this.line[to];
    const line = statement === undefined || !walked ? {} : { line: this.line.slice(0, statement.n + 1).map(({ bytes }) => bytes) };
    return {
      account: this.account,
      id: first?.id ?? nothing(),
      statement: statement === undefined ? null : { n: statement.n, id: statement.id },
      ...line,
    };
  }
}

/** A row of the chat's object with its bytes as they are. */
export interface Row {
  readonly seq: number;
  readonly at: number;
  readonly run: Uint8Array;
  readonly id: Uint8Array;
  readonly from: Uint8Array;
  readonly card: TalkNumber;
  readonly count: number;
  readonly epoch: number;
  readonly log: number;
  readonly size: number;
  readonly hash: Uint8Array;
  readonly envelope?: Uint8Array;
  readonly removal?: Uint8Array;
}

export const asRow = ({ run, id, from, hash, envelope, removal, ...rest }: Row): ChatRow => ({
  ...rest,
  run: b64u(run),
  id: b64u(id),
  from: b64u(from),
  hash: b64u(hash),
  ...(envelope === undefined ? {} : { envelope: b64u(envelope) }),
  ...(removal === undefined ? {} : { removal: b64u(removal) }),
});

export interface Secret {
  readonly epoch: number;
  readonly secret: Uint8Array;
}

/** Opens messages with the epochs' secrets given, by the core's own check. */
export function openerOf(core: SyloCrypto, chat: string, secrets: readonly Secret[]): ChatOpener {
  return {
    open: async ({ epoch, from, id, envelope, card }) => {
      const secret = secrets.find((each) => each.epoch === epoch)?.secret;
      if (secret === undefined) {
        return { ok: false, code: "no_set" };
      }
      const opened = core.runVector(TALK, "open_chat_message", { chat, epoch, from, id, envelope, secret, card });
      return opened.ok ? { ok: true, message: opened.outputs as unknown as Extract<OpenAnswer, { ok: true }>["message"] } : opened;
    },
  };
}

interface EntryChanges {
  /** The other person's device writes it, as `brought`. */
  readonly by?: Person;
  readonly cut?: { readonly seq: number; readonly run: Uint8Array };
  readonly other?: Uint8Array;
  /** Split over this many entries, all but the last with `more`. */
  readonly parts?: number;
}

interface MessageChanges {
  readonly count?: number;
  readonly prev?: Uint8Array;
  readonly seen?: { readonly seq: number; readonly run: Uint8Array };
  /** The log entry the message is signed to name, where that isn't the newest. */
  readonly signed?: { readonly n: number; readonly id: Uint8Array };
  /** Signed with this key and not the card's. */
  readonly talk?: Uint8Array;
  readonly reply?: Uint8Array;
  readonly secret?: Uint8Array;
}

/** The chat as an honest object holds it. */
export class World {
  readonly core: SyloCrypto;
  readonly me: Person;
  readonly other: Person;
  readonly pair: ChatPair;
  readonly entries: Uint8Array[] = [];
  readonly rows: Row[] = [];
  /** The removals, each at its number: the first is 1. */
  readonly removals: { readonly n: number; readonly seq: number; readonly id: Uint8Array; readonly removal: Uint8Array }[] = [];
  readonly secrets: Secret[] = [];
  readonly #carried = new Map<string, { readonly first: string; readonly count: number }>();
  readonly #said = new Map<string, { readonly count: number; readonly hash: Uint8Array }>();

  /** `me` may be one person shared by several chats, each with another `other`, named so that each has an account of their own. */
  constructor(core: SyloCrypto, me?: Published | Person, other = "Ben") {
    this.core = core;
    const given = me instanceof Person || me === undefined ? me : Person.published(core, me);
    this.me = given ?? new Person(core, "Ana");
    this.other = new Person(core, other);
    const named = core.directChat(this.me.account, this.other.account);
    if (!named.ok) {
      throw new Error("no chat of these two");
    }
    this.pair = { chat: named.chat, me: this.me.account, other: this.other.account };
  }

  /** Two people whose entries are both in, as this device's own opened the chat, with a key set. */
  static open(core: SyloCrypto, me?: Person, other?: string): World {
    const world = new World(core, me, other);
    world.enter(world.me, { other: world.other.line[0]?.id ?? nothing() });
    world.enter(world.other, { by: world.me });
    world.renew();
    return world;
  }

  get newest(): { readonly seq: number; readonly run: Uint8Array } {
    const last = this.rows.at(-1);
    return last === undefined ? { seq: 0, run: nothing() } : { seq: last.seq, run: last.run };
  }

  get log(): { readonly n: number; readonly id: Uint8Array } {
    const last = this.entries.at(-1);
    return { n: this.entries.length, id: last === undefined ? nothing() : this.entryId(last) };
  }

  /** The newest removal, as the object says where the chat stands. */
  get removed(): { readonly n: number; readonly id?: string } {
    const last = this.removals.at(-1);
    return last === undefined ? { n: 0 } : { n: last.n, id: b64u(last.id) };
  }

  entryId(entry: Uint8Array): Uint8Array {
    const read = this.core.decodeObject("chat-card", entry);
    if (!read.ok) {
      throw new Error(`an entry of the tests' own is refused: ${read.code}`);
    }
    return read.id;
  }

  /** The same chat, opened by the other person, with one whose keys a phone holds for real. */
  static openedWith(core: SyloCrypto, me: Published): World {
    const world = new World(core, me);
    world.enter(world.other, { other: world.me.line[0]?.id ?? nothing() });
    world.enter(world.me, { by: world.other });
    world.renew();
    return world;
  }

  /** What this device knows of the two lines when it is up to date. */
  get lines(): ChatLines {
    return { own: [this.me.known()], rotations: this.me.rotations, pins: [this.other.known()] };
  }

  get opener(): ChatOpener {
    return openerOf(this.core, this.pair.chat, this.secrets);
  }

  /** The statements of `of`'s line that the log hasn't got: all of them, for one that started over. */
  #untold(of: Person): readonly Uint8Array[] {
    const carried = this.#carried.get(b64u(of.account));
    const count = carried?.first === b64u(of.line[0]?.id ?? nothing()) ? carried.count : 0;
    return of.line.slice(count).map(({ bytes }) => bytes);
  }

  /** The next entry about `of`, which isn't in the log yet. */
  entry(of: Person, { by, cut = this.newest, other, parts = 1 }: EntryChanges = {}): readonly Uint8Array[] {
    const statements = this.#untold(of);
    const signer = by ?? of;
    const last = { card: of.card.bytes, cut: { seq: cut.seq, run: cut.run }, ...(other === undefined ? {} : { other }) };
    const entries: Uint8Array[] = [];
    let { id: prev } = this.log;
    for (let part = 1; part <= parts; part += 1) {
      const said = {
        chat: this.pair.chat,
        n: this.entries.length + part,
        prev,
        step: by === undefined ? "own" : "brought",
        of: of.account,
        line: statements.slice(part - 1, part === parts ? undefined : part),
        at: NOON + 60_000 * (this.entries.length + part),
        signer: { account: signer.account, rotations: signer.card.rotations, n: signer.card.n },
        talk: signer.card.talk,
        ...(part === parts ? last : { more: true }),
      };
      const entry = bytesIn(make(this.core, TALK, "make_card_entry", said).entry);
      entries.push(entry);
      prev = this.entryId(entry);
    }
    return entries;
  }

  /** Puts the next entry about `of` in the log. */
  enter(of: Person, changes: EntryChanges = {}): void {
    this.entries.push(...this.entry(of, changes));
    this.#carried.set(b64u(of.account), { first: b64u(of.line[0]?.id ?? nothing()), count: of.line.length });
  }

  /** The chat's next epoch. */
  renew(): void {
    const epoch = this.secrets.length + 1;
    this.secrets.push({ epoch, secret: made(`epoch ${epoch}`) });
  }

  /** The key set of `epoch`, by `by`, for these cards. */
  set(epoch: number, by: Person, cards: readonly Person[]): Uint8Array {
    const order = cards.toSorted((one, two) => compareBytes(one.account, two.account));
    const said = {
      chat: this.pair.chat,
      epoch,
      secret: made(`epoch ${epoch}`),
      by: { account: by.account, rotations: by.card.rotations, n: by.card.n },
      cards: order.map(({ card }) => card.bytes),
      log: { ...this.log },
      at: NOON,
      talk: by.card.talk,
      random: made(`set ${epoch} ${b64u(by.card.talk)}`, 128),
    };
    return bytesIn(make(this.core, TALK, "make_key_set", said).set);
  }

  /** What `from`'s device signs and seals next, as the row it becomes; it isn't in the chat yet. */
  message(from: Person, words: string, changes: MessageChanges = {}): Row {
    const { count, hash } = this.#said.get(b64u(from.account)) ?? { count: 0, hash: nothing() };
    const seq = this.newest.seq + 1;
    const epoch = this.secrets.length;
    const id = made(`message ${seq} ${words}`, 16);
    const { rotations, n } = from.card;
    const log = changes.signed ?? this.log;
    const sealed = make(this.core, TALK, "seal_chat_message", {
      chat: this.pair.chat,
      epoch,
      from: from.account,
      card: { rotations, n },
      id,
      count: changes.count ?? count + 1,
      prev: changes.prev ?? hash,
      words,
      ...(changes.reply === undefined ? {} : { reply: changes.reply }),
      seen: { ...(changes.seen ?? this.newest) },
      log: { n: log.n, id: log.id },
      at: NOON + 1000 * seq,
      secret: changes.secret ?? this.secrets.at(-1)?.secret,
      talk: changes.talk ?? from.card.talk,
      random: made(`seal ${seq} ${words}`, 64),
    });
    const envelope = bytesIn(sealed.envelope);
    const row = { id, from: from.account, card: { rotations, n }, count: changes.count ?? count + 1, epoch, log: this.entries.length, envelope };
    return this.#placed(row);
  }

  #placed(row: Omit<Row, "seq" | "at" | "run" | "size" | "hash"> & { readonly envelope: Uint8Array }): Row {
    const seq = this.newest.seq + 1;
    const hash = sha256(row.envelope);
    const { chat } = this.pair;
    const after = this.core.chatRun({ chat, before: this.newest.run, seq, hash });
    if (!after.ok) {
      throw new Error("no running hash");
    }
    return { ...row, seq, at: NOON + 1000 * seq + 40, run: after.run, size: row.envelope.length, hash };
  }

  /** Takes a row as the chat's next. An honest device's next message follows it, unless `aside` says nobody's does. */
  take(row: Row, aside = false): Row {
    this.rows.push(row);
    if (!aside) {
      this.#said.set(b64u(row.from), { count: row.count, hash: row.hash });
    }
    return row;
  }

  /** `from` writes, and the chat takes it. */
  say(from: Person, words: string, changes: MessageChanges = {}): Row {
    return this.take(this.message(from, words, changes));
  }

  /** The next message with something else in its place: `payload` sealed as a message of `from`'s, which opens and is of no form known here. */
  strange(from: Person, payload: string): Row {
    const { rotations, n } = from.card;
    const { count } = this.#said.get(b64u(from.account)) ?? { count: 0 };
    const [seq, epoch] = [this.newest.seq + 1, this.secrets.length];
    const id = made(`message ${seq} ${payload}`, 16);
    const { pk, auth_key } = make(this.core, "crypto-objects", "derive_recipient", { kem: 32, secret: this.secrets.at(-1)?.secret });
    const { envelope } = make(this.core, "crypto-objects", "seal", {
      kem: 32,
      pk,
      auth_key,
      ctx: { use: "chat-message", chat: this.pair.chat, epoch, from: from.account, id },
      plaintext: text(payload),
      file_key: made(`file ${seq}`),
      ikm_e: made(`ikm ${seq}`),
    });
    return this.#placed({
      ...{ id, from: from.account, card: { rotations, n }, count: count + 1, epoch, log: this.entries.length },
      envelope: bytesIn(envelope),
    });
  }

  /** A message a phone sealed itself, as the chat takes it next. */
  takeSealed(row: Omit<Row, "seq" | "at" | "run" | "size" | "hash"> & { readonly envelope: Uint8Array }): Row {
    return this.take(this.#placed(row));
  }

  /** Entries a phone put in, as they came: the statements they carry count as told. */
  put(entries: readonly Uint8Array[]): void {
    for (const entry of entries) {
      const read = this.core.decodeObject("chat-card", entry);
      const person = read.ok ? [this.me, this.other].find((each) => b64u(each.account) === b64u(bytesIn(read.object.of))) : undefined;
      const line = read.ok ? (read.object.line as readonly Uint8Array[]) : [];
      const last = line.at(-1);
      const said = last === undefined ? undefined : this.core.decodeObject("peer-line", last);
      if (person !== undefined && said?.ok === true) {
        this.#carried.set(b64u(person.account), { first: b64u(person.line[0]?.id ?? nothing()), count: Number(said.object.n) + 1 });
      }
      this.entries.push(entry);
    }
  }

  /** A removal a phone signed, of the message at `seq`: the object gives it the next number, and forgets the envelope. */
  removeWith(seq: number, removal: Uint8Array): void {
    const { id } = this.at(seq);
    this.forget(seq, removal);
    this.removals.push({ n: this.removals.length + 1, seq, id, removal });
  }

  /** `from`'s signed removal of the message `id`. */
  removal(from: Person, id: Uint8Array): Uint8Array {
    const { rotations, n, talk } = from.card;
    const said = { chat: this.pair.chat, from: from.account, card: { rotations, n }, id, at: NOON, talk };
    return bytesIn(make(this.core, TALK, "make_removal", said).removal);
  }

  /** `from` takes back the message at `seq`: the object gives the removal the next number, and forgets the envelope. */
  takeBack(from: Person, seq: number): void {
    const { id } = this.at(seq);
    const removal = this.removal(from, id);
    this.forget(seq, removal);
    this.removals.push({ n: this.removals.length + 1, seq, id, removal });
  }

  /** The object forgets the envelope of the message at `seq`, with a removal or without one. */
  forget(seq: number, removal?: Uint8Array): void {
    this.rows.splice(seq - 1, 1, without(this.at(seq), removal));
  }

  at(seq: number): Row {
    const row = this.rows[seq - 1];
    if (row === undefined) {
      throw new Error(`no message ${seq}`);
    }
    return row;
  }
}

/** A row whose envelope is gone. */
export function without({ envelope: _, ...row }: Row, removal?: Uint8Array): Row {
  return { ...row, ...(removal === undefined ? {} : { removal }) };
}

export function compareBytes(one: Uint8Array, two: Uint8Array): number {
  const at = one.findIndex((byte, index) => byte !== two[index]);
  return at === -1 ? 0 : (one[at] ?? 0) - (two[at] ?? 0);
}
