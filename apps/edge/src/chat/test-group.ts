// A group and its people's phones, for the tests of a group's object (docs/specs/chats/v1.md, rules 38 to 53): member entries, a group's key sets, its sealed
// names and its alerts come from the crypto module's test build and its vector dispatcher, as ./test-chat.ts's do. `GroupChat` keeps what an honest device would
// know of the group, so a test says only what it changes.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { TapeMap } from "@sylo/crypto";
import { CHAT_PASS_HEADER, CHAT_PASS_MS } from "@sylo/protocol/chat";
import { bytesOf, vector } from "../test-peers.ts";
import type { Chat } from "./chat-object.ts";
import { type ChatEnv, chatStub } from "./chat-stub.ts";
import type { ChatApi, ChatCloseApi, PassKind } from "./own-object.ts";
import { chatRoute } from "./routes.ts";
import { type Answer, ask, b64u, ChatPerson, idOf, type Live, ownObject, random, zero } from "./test-chat.ts";
import type { NoteSaid, OwnTold } from "./test-own-object.ts";

const TALK = "crypto-objects-talk";
const GROUPS = "crypto-objects-groups";

const bound = env as unknown as Required<ChatEnv>;

export interface GroupPass {
  readonly bytes: Uint8Array;
  readonly hash: Uint8Array;
  readonly device: string;
}

/** What a test changes of a member entry: its members over the honest ones. */
export type MemberChanges = Readonly<Record<string, unknown>> & { readonly n?: number; readonly prev?: Uint8Array; readonly at?: number };

/** What a test changes of a group's key set. */
export interface GroupSetChanges {
  readonly epoch?: number;
  readonly to?: readonly ChatPerson[];
  readonly out?: readonly { readonly account: Uint8Array; readonly n: number; readonly id: Uint8Array }[];
  readonly missed?: readonly { readonly account: Uint8Array; readonly epoch: number }[];
  readonly log?: { readonly n: number; readonly id: Uint8Array };
}

export interface GroupMessage {
  readonly id: Uint8Array;
  readonly body: Record<string, unknown>;
  readonly envelope: Uint8Array;
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data.slice().buffer));
}

function compare(a: Uint8Array, b: Uint8Array): number {
  const at = a.findIndex((byte, index) => byte !== b[index]);
  return at === -1 ? 0 : (a[at] ?? 0) - (b[at] ?? 0);
}

const byAccount = (people: readonly ChatPerson[]): ChatPerson[] => [...people].sort((one, two) => compare(one.account, two.account));

/** The id a member entry or a card entry has, as the next one names it. */
export function entryIdOf(person: ChatPerson, entry: Uint8Array): Uint8Array {
  const read = person.phone.decodeObject("chat-member", entry);
  return read.ok ? read.id : idOf(person.phone, entry);
}

export class GroupChat {
  readonly chat: string;
  readonly people: readonly ChatPerson[];
  /** The group as the honest devices know it. */
  log: { readonly n: number; readonly id: Uint8Array } = { n: 0, id: zero() };
  newest: { readonly seq: number; readonly run: Uint8Array } = { seq: 0, run: zero() };
  epoch = 0;
  /** The members, as the log makes them. */
  members: ChatPerson[] = [];
  /** The number of the newest `make` or `rename`. */
  named = 0;
  readonly #secrets = new Map<number, Uint8Array>();
  readonly #sent = new Map<string, { readonly count: number; readonly hash: Uint8Array }>();
  readonly #carried = new Map<string, { readonly first: string; readonly count: number }>();

  private constructor(people: readonly ChatPerson[]) {
    this.chat = `g.${b64u(random(16))}`;
    this.people = people;
  }

  /** `count` people whose own objects answer the group. */
  static async make(count = 3): Promise<GroupChat> {
    const people: ChatPerson[] = [];
    for (let at = 0; at < count; at += 1) {
      people.push(await ChatPerson.make());
    }
    const group = new GroupChat(people);
    for (const person of people) {
      await group.says(person);
    }
    return group;
  }

  /** A group of these people, whose own objects are the real ones (./own-joint.test.ts) or answer the group already. */
  static of(people: readonly ChatPerson[]): GroupChat {
    return new GroupChat(people);
  }

  /** A group its first person made, with a sending pass, and the others invited and joined, each with a sending pass. */
  static async joined(count = 3): Promise<{ readonly group: GroupChat; readonly passes: GroupPass[] }> {
    const group = await GroupChat.make(count);
    const [maker, ...others] = group.people;
    if (maker === undefined) {
      throw new Error("a group of nobody");
    }
    const passes = [await group.pass(maker, { make: true })];
    group.expectOk(await group.begin(passes[0] as GroupPass, maker), "the group was made");
    for (const person of others) {
      group.expectOk(await group.invite(passes[0] as GroupPass, maker, person), "the invite");
      const invited = await group.pass(person);
      group.expectOk(await group.join(invited, person), "the join");
      passes.push(await group.pass(person));
    }
    return { group, passes };
  }

  expectOk(answer: Answer, what: string): void {
    if (answer.status !== 200) {
      throw new Error(`${what} was refused: ${JSON.stringify(answer.body)}`);
    }
  }

  get api(): ChatApi & ChatCloseApi {
    return chatStub(bound.CHAT, env.SYLO_ENV, this.chat) as unknown as ChatApi & ChatCloseApi;
  }

  get stub(): DurableObjectStub<Chat> {
    return chatStub(bound.CHAT, env.SYLO_ENV, this.chat);
  }

  rows(sql: string, ...values: SqlStorageValue[]): Promise<Record<string, SqlStorageValue>[]> {
    return runInDurableObject(this.stub, (_chat, state) => state.storage.sql.exec(sql, ...values).toArray());
  }

  async says(person: ChatPerson, said = person.said): Promise<void> {
    await ownObject(person).says(said);
  }

  async told<W extends OwnTold["what"]>(person: ChatPerson, what: W): Promise<Extract<OwnTold, { readonly what: W }>[]> {
    const told = (await ownObject(person).told()) as readonly OwnTold[];
    return told.filter((each): each is Extract<OwnTold, { readonly what: W }> => each.what === what);
  }

  async joins(person: ChatPerson, ok: boolean): Promise<void> {
    await ownObject(person).joins(ok);
  }

  async notes(person: ChatPerson, said: NoteSaid): Promise<void> {
    await ownObject(person).notes(said);
  }

  async pass(person: ChatPerson, options: { readonly kind?: PassKind; readonly make?: boolean } = {}): Promise<GroupPass> {
    const bytes = random(32);
    const hash = await sha256(bytes);
    const device = b64u(random(16));
    const make = options.make === true ? { make: true } : {};
    const heard = await this.api.placePass({
      hash,
      account: person.id,
      chat: this.chat,
      device,
      kind: options.kind ?? "send",
      until: Date.now() + CHAT_PASS_MS,
      ...make,
    });
    if (!heard.ok) {
      throw new Error(`the pass was refused: ${heard.code}`);
    }
    return { bytes, hash, device };
  }

  /** A pass as the own object would place it, and what the chat answered. */
  placed(person: ChatPerson, make = false): ReturnType<ChatApi["placePass"]> {
    return this.api.placePass({
      hash: random(32),
      account: person.id,
      chat: this.chat,
      device: b64u(random(16)),
      kind: "send",
      until: Date.now() + CHAT_PASS_MS,
      ...(make ? { make: true } : {}),
    });
  }

  #untold(of: ChatPerson): readonly Uint8Array[] {
    const carried = this.#carried.get(of.id);
    const first = b64u(of.line[0]?.id ?? zero());
    return of.line.slice(carried?.first === first ? carried.count : 0).map(({ bytes }) => bytes);
  }

  /** The card entry about `of` that comes next at `n`, by its own device or `by`'s. */
  card(
    of: ChatPerson,
    n: number,
    prev: Uint8Array,
    changes: { readonly by?: ChatPerson; readonly cut?: { readonly seq: number; readonly run: Uint8Array } } = {},
  ): Uint8Array {
    const signer = changes.by ?? of;
    const said = {
      chat: this.chat,
      n,
      prev,
      step: changes.by === undefined ? "own" : "brought",
      of: of.account,
      line: [...this.#untold(of)],
      at: Date.now() - 500,
      signer: { account: signer.account, rotations: signer.card.rotations, n: signer.card.n },
      talk: signer.card.talk,
      card: of.card.bytes,
      cut: changes.cut ?? { ...this.newest },
    };
    return bytesOf(vector(of.phone, TALK, "make_card_entry", said).entry, "the card entry");
  }

  /** A member entry of `kind` that `signer` signs at the log's next place, of `of` (the signer by default). */
  member(signer: ChatPerson, kind: string, changes: MemberChanges = {}): Uint8Array {
    const { n = this.log.n + 1, prev = this.log.id, at = Date.now() - 400, ...rest } = changes;
    const said: TapeMap = {
      chat: this.chat,
      n,
      prev,
      of: signer.account,
      at,
      kind,
      ...(rest as TapeMap),
      signer: { account: signer.account, rotations: signer.card.rotations, n: signer.card.n },
      talk: signer.card.talk,
    };
    return bytesOf(vector(signer.phone, GROUPS, "make_member_entry", said).entry, "the member entry");
  }

  /** A member's own name, sealed, and its salted hash (rule 48). */
  self(person: ChatPerson, n: number): { readonly me: Uint8Array; readonly self: Uint8Array } {
    const said = { chat: this.chat, account: person.account, n, name: "Sam", salt: random(16), secret: random(32), random: random(64) };
    const sealed = vector(person.phone, GROUPS, "seal_member_name", said);
    return { me: bytesOf(sealed.me, "the hash"), self: bytesOf(sealed.sealed, "the name") };
  }

  /** An invite's box for `invitee`, at the invite's number `n`. */
  box(admin: ChatPerson, invitee: ChatPerson, n: number): Uint8Array {
    const said = {
      chat: this.chat,
      invite: n,
      account: invitee.account,
      card: invitee.card.bytes,
      join: random(32),
      name: "Book club",
      salt: random(16),
      n: this.named,
      random: random(64),
    };
    return bytesOf(vector(admin.phone, GROUPS, "seal_group_name", said).sealed, "the box");
  }

  /** The group's next key set, sealed by `by` to the members (or `to`), naming the log's newest entry. */
  set(by: ChatPerson, changes: GroupSetChanges = {}): { readonly set: Uint8Array; readonly secret: Uint8Array; readonly epoch: number } {
    const secret = random(32);
    const epoch = changes.epoch ?? this.epoch + 1;
    const to = byAccount(changes.to ?? this.members);
    const missed = (changes.missed ?? []).map(({ account, epoch: of }) => ({ account, epoch: of, secret: this.#secrets.get(of) ?? random(32) }));
    const said = {
      chat: this.chat,
      epoch,
      secret,
      by: { account: by.account, rotations: by.card.rotations, n: by.card.n },
      cards: to.map(({ card }) => card.bytes),
      log: { ...(changes.log ?? this.log) },
      at: Date.now() - 400,
      talk: by.card.talk,
      random: random(512),
      names: { name: "Book club", salt: random(16), n: Math.max(this.named, 2), people: [] },
      ...(changes.out === undefined ? {} : { out: changes.out.map((each) => ({ ...each })) }),
      ...(missed.length === 0 ? {} : { missed }),
    };
    return { set: bytesOf(vector(by.phone, GROUPS, "make_key_set", said).set, "the key set"), secret, epoch };
  }

  /** The log took these entries, the last of them by `last`'s phone. */
  logged(entries: readonly { readonly entry: Uint8Array; readonly by: ChatPerson; readonly card?: ChatPerson }[]): void {
    for (const { entry, by, card } of entries) {
      this.log = { n: this.log.n + 1, id: entryIdOf(by, entry) };
      if (card !== undefined) {
        this.#carried.set(card.id, { first: b64u(card.line[0]?.id ?? zero()), count: card.line.length });
      }
    }
  }

  putLog(pass: GroupPass, entries: readonly Uint8Array[], set?: Uint8Array): Promise<Answer> {
    return ask(this.chat, "POST", "log", { pass: pass.bytes, body: { entries: entries.map(b64u), ...(set === undefined ? {} : { set: b64u(set) }) } });
  }

  /** Puts entries in with a set or none, and when taken knows them, and the set's secret, from here on. */
  async put(
    pass: GroupPass,
    entries: readonly { readonly entry: Uint8Array; readonly by: ChatPerson; readonly card?: ChatPerson }[],
    set?: { readonly set: Uint8Array; readonly secret: Uint8Array; readonly epoch: number },
  ): Promise<Answer> {
    const answer = await this.putLog(
      pass,
      entries.map(({ entry }) => entry),
      set?.set,
    );
    if (answer.status === 200) {
      this.logged(entries);
      if (set !== undefined) {
        this.epoch = set.epoch;
        this.#secrets.set(set.epoch, set.secret);
      }
    }
    return answer;
  }

  /** Rule 39's first request: the maker's card, `make`, and epoch 1 sealed to the maker alone. */
  async begin(pass: GroupPass, maker: ChatPerson, changes: MemberChanges = {}): Promise<Answer> {
    const card = this.card(maker, 1, zero());
    const named = this.self(maker, 2);
    const make = this.member(maker, "make", { n: 2, prev: idOf(maker.phone, card), named: random(32), ...named, ...changes });
    const log = { n: 2, id: entryIdOf(maker, make) };
    const set = this.set(maker, { epoch: 1, to: [maker], log });
    const answer = await this.put(
      pass,
      [
        { entry: card, by: maker, card: maker },
        { entry: make, by: maker },
      ],
      set,
    );
    if (answer.status === 200) {
      this.members = [maker];
      this.named = 2;
    }
    return answer;
  }

  /** An admin's invite of `invitee`, with the `brought` card entry when the log has none of theirs. */
  async invite(pass: GroupPass, admin: ChatPerson, invitee: ChatPerson, changes: MemberChanges & { readonly bring?: boolean } = {}): Promise<Answer> {
    const { bring = !this.#carried.has(invitee.id), ...rest } = changes;
    const n = this.log.n + 1;
    const invite = this.member(admin, "invite", {
      of: invitee.account,
      first: invitee.line[0]?.id ?? zero(),
      box: this.box(admin, invitee, n),
      epoch: this.epoch,
      ...rest,
    });
    const entries: { readonly entry: Uint8Array; readonly by: ChatPerson; readonly card?: ChatPerson }[] = [{ entry: invite, by: admin }];
    if (bring) {
      entries.push({ entry: this.card(invitee, n + 1, entryIdOf(admin, invite), { by: admin }), by: admin, card: invitee });
    }
    return await this.put(pass, entries);
  }

  /** The invited person's `join`, with their own card entry after it. */
  async join(pass: GroupPass, person: ChatPerson, changes: MemberChanges = {}): Promise<Answer> {
    const n = this.log.n + 1;
    const join = this.member(person, "join", { ...this.self(person, n), ...changes });
    // A joiner wrote nothing here yet: their cut is none, and never above the brought card's (rule 19).
    const own = this.card(person, n + 1, entryIdOf(person, join), { cut: { seq: 0, run: zero() } });
    const answer = await this.put(pass, [
      { entry: join, by: person },
      { entry: own, by: person, card: person },
    ]);
    if (answer.status === 200) {
      this.members = [...this.members, person];
    }
    return answer;
  }

  /** One member entry alone, or with a set, and the members after it as the test says. */
  async entry(pass: GroupPass, signer: ChatPerson, kind: string, changes: MemberChanges = {}, set?: ReturnType<GroupChat["set"]>): Promise<Answer> {
    return await this.put(pass, [{ entry: this.member(signer, kind, changes), by: signer }], set);
  }

  /** A message as `from`'s device signs and seals it now, and the body it goes in, with a part of the alert for each of the set's other people. */
  message(
    from: ChatPerson,
    changes: { readonly set?: Uint8Array; readonly epoch?: number; readonly to?: readonly ChatPerson[]; readonly mentions?: readonly ChatPerson[] } & Readonly<
      Record<string, unknown>
    > = {},
  ): GroupMessage {
    const { set, epoch = this.epoch, to = this.members, mentions, ...body } = changes;
    const { count, hash } = this.#sent.get(from.id) ?? { count: 0, hash: zero() };
    const id = random(16);
    const sealed = vector(from.phone, GROUPS, "seal_chat_message", {
      chat: this.chat,
      epoch,
      from: from.account,
      card: { rotations: from.card.rotations, n: from.card.n },
      id,
      count: count + 1,
      prev: count === 0 ? zero() : hash,
      words: "Tuesday?",
      seen: { ...this.newest },
      log: { ...this.log },
      at: Date.now() - 300,
      secret: this.#secrets.get(epoch) ?? random(32),
      talk: from.card.talk,
      random: random(64),
      ...(mentions === undefined ? {} : { mentions: byAccount(mentions).map(({ account }) => account) }),
    });
    const envelope = bytesOf(sealed.envelope, "the envelope");
    const parts = byAccount(to)
      .filter((person) => person.id !== from.id)
      .map((person) => ({ account: person.id, part: b64u(random(700)) }));
    return {
      id,
      envelope,
      body: {
        id: b64u(id),
        card: { rotations: from.card.rotations, n: from.card.n },
        count: count + 1,
        epoch,
        log: Math.max(1, this.log.n),
        envelope: b64u(envelope),
        alert: { body: b64u(random(900)), parts },
        ...(mentions === undefined ? {} : { mentions: byAccount(mentions).map(({ id: account }) => account) }),
        ...(set === undefined ? {} : { set: b64u(set) }),
        ...body,
      },
    };
  }

  /** Sends `message`, and when it was taken knows it from here on. */
  async send(pass: GroupPass, from: ChatPerson, message: GroupMessage): Promise<Answer> {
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

  /** Sends what an honest device would, with the next key set when `renew` says so. */
  async say(
    pass: GroupPass,
    from: ChatPerson,
    changes: { readonly renew?: boolean; readonly mentions?: readonly ChatPerson[]; readonly set?: GroupSetChanges } = {},
  ): Promise<Answer> {
    const next = changes.renew === true ? this.set(from, changes.set) : undefined;
    const to = changes.set?.to ?? this.members;
    const message = this.message(from, {
      ...(next === undefined ? {} : { set: next.set, epoch: next.epoch }),
      to,
      ...(changes.mentions === undefined ? {} : { mentions: changes.mentions }),
    });
    if (next !== undefined) {
      this.#secrets.set(next.epoch, next.secret);
    }
    const answer = await this.send(pass, from, message);
    if (answer.status === 200 && next !== undefined) {
      this.epoch = next.epoch;
    }
    return answer;
  }

  get(pass: GroupPass, path: string): Promise<Answer> {
    return ask(this.chat, "GET", path, { pass: pass.bytes });
  }

  post(pass: GroupPass, path: string, body: unknown): Promise<Answer> {
    return ask(this.chat, "POST", path, { pass: pass.bytes, body });
  }

  /** The group's live socket, open under this pass, once its first frame came. */
  async live(pass: GroupPass): Promise<Live> {
    const headers = { upgrade: "websocket", [CHAT_PASS_HEADER]: b64u(pass.bytes) };
    const response = await chatRoute(new Request(`https://edge.test/chat/${this.chat}/live`, { headers }), env);
    const socket = response.webSocket;
    if (socket === null) {
      throw new Error(`no socket: ${response.status}`);
    }
    const frames: Live["frames"] = [];
    let code: number | undefined;
    socket.addEventListener("message", (event) => {
      frames.push(JSON.parse(String(event.data)) as Live["frames"][number]);
    });
    socket.addEventListener("close", (event) => {
      ({ code } = event);
    });
    socket.accept();
    const until = performance.now() + 5000;
    while (frames.length === 0 && performance.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return { frames, pongs: () => 0, socket, closed: () => code };
  }
}
