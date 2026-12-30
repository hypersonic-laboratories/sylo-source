// One person's own object's side of their chats (./own-chats.ts) over a real object's storage, for its tests: the pinned chain, the backend, the chats and the clock
// are the test's, so a test can put any two things in any order. The real ones together are in ./own-joint.test.ts.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_PASS_MS, type ChatGroupListRow, type ChatListRow } from "@sylo/protocol/chat";
import type { BackendAnswer } from "../sylo-backend.ts";
import { OwnChats, type OwnChatsHost } from "./own-chats.ts";
import type { ChatApi, ChatBell, ChatHeard, GroupStanding, PlacedPass } from "./own-object.ts";
import type { SelfBody } from "./own-self.ts";
import { b64u, random } from "./test-chat.ts";
import type { TestOwnObject } from "./test-own-object.ts";

const people = (env as unknown as { readonly CHAT_PEOPLE: DurableObjectNamespace<TestOwnObject> }).CHAT_PEOPLE;

type Told = Parameters<ChatApi["tellLine"]>[0];

/** A chat as the own object calls it: it keeps what it was told and answers what the test says. */
export class FakeChat implements ChatApi {
  readonly passes: PlacedPass[] = [];
  readonly ended: (string | undefined)[] = [];
  readonly lines: Told[] = [];
  /** What it heard, in order. */
  readonly heard: string[] = [];
  readonly pauses: { readonly paused: boolean; readonly head: number }[] = [];
  gone = 0;
  /** How many calls came, those that failed too. */
  calls = 0;
  /** What every call is answered with: an error, as when the chat is out of reach. */
  answer: ChatHeard | "fails" = { ok: true };
  /** Runs while a call is out, once the chat heard it. */
  meanwhile: ((what: "pass" | "end" | "line" | "pause" | "gone") => unknown) | undefined;

  async #answered(what: "pass" | "end" | "line" | "pause" | "gone", keep: () => void): Promise<ChatHeard> {
    this.calls += 1;
    if (this.answer === "fails") {
      throw new Error("out of reach");
    }
    keep();
    this.heard.push(what);
    await this.meanwhile?.(what);
    return this.answer;
  }

  placePass(pass: PlacedPass): Promise<ChatHeard> {
    return this.#answered("pass", () => this.passes.push(pass));
  }

  endPasses({ device }: { readonly device?: string }): Promise<ChatHeard> {
    return this.#answered("end", () => this.ended.push(device));
  }

  tellLine(told: Told): Promise<ChatHeard> {
    return this.#answered("line", () => this.lines.push(told));
  }

  tellPaused({ paused, head }: { readonly paused: boolean; readonly head: number }): Promise<ChatHeard> {
    return this.#answered("pause", () => this.pauses.push({ paused, head }));
  }

  tellGone(): Promise<ChatHeard> {
    return this.#answered("gone", () => {
      this.gone += 1;
    });
  }
}

export interface Contact {
  readonly id: string;
  readonly account: Uint8Array;
  readonly chat: string;
}

export class OwnRig {
  readonly #storage: DurableObjectStorage;
  readonly account = random(32);
  readonly id = b64u(this.account);
  now = Date.UTC(2026, 11, 1, 12);
  /** The pinned chain: undefined for an object that holds none. */
  chain: { seq: number; home: Uint8Array | null; rotations: number; devices: string[] } | undefined = { seq: 3, home: null, rotations: 0, devices: [] };
  /** The backend holds no such account. */
  unknown: boolean = false;
  readonly self: {
    contacts: string[] | undefined;
    blocks: string[];
    restricted: boolean;
    terms: boolean;
    first?: Uint8Array;
    tip?: { n: number; id: Uint8Array };
  } = {
    contacts: [],
    blocks: [],
    restricted: false,
    terms: true,
    first: random(32),
    tip: { n: 0, id: random(32) },
  };
  selfFails: boolean = false;
  /** The account's own line as the backend serves it to the account (`get_person`): its statements from number 0, or an answer that fails with this status. */
  line: Uint8Array[] | number = [random(40)];
  /** Each `n` the account's own record was asked from. */
  readonly lineAsks: number[] = [];
  /** The device whose proof passes, whatever is sent for one; undefined for a proof that doesn't. */
  proves: string | undefined;
  /** When the backend was asked about the account. */
  readonly asks: number[] = [];
  /** Runs while an ask is out, once the backend made its answer. */
  selfMeanwhile: (() => unknown) | undefined;
  readonly alerts: string[] = [];
  /** What the next asks for a notification are answered with, `ok` past the last. */
  readonly alertAnswers: number[] = [];
  /** The backend answers an alert once this ends. */
  alertHeld: Promise<void> = Promise.resolve();
  readonly muted = new Set<string>();
  readonly chats = new Map<string, FakeChat>();
  readonly sockets: { readonly tags: readonly string[]; readonly socket: WebSocket }[] = [];
  readonly logs: string[] = [];
  relay = false;
  /** The web devices among the chain's, each with its entry's `until` (from 1.7). */
  readonly web = new Map<string, number>();
  /** The web devices whose retire this object recorded. */
  readonly retiredDevices = new Set<string>();
  #works: Promise<void>[] = [];
  own: OwnChats;

  private constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
    this.own = new OwnChats(this.#host());
  }

  /** Runs a test in an object of its own. */
  static async run(test: (rig: OwnRig) => Promise<void>): Promise<void> {
    await runInDurableObject(people.get(people.idFromName(crypto.randomUUID())), async (_object, state) => {
      await test(new OwnRig(state.storage));
    });
  }

  get storage(): DurableObjectStorage {
    return this.#storage;
  }

  #host(): OwnChatsHost {
    const chained = () => this.chain;
    return {
      storage: this.#storage,
      keys: {
        account: this.account,
        get accountUnknown() {
          return false;
        },
        loadChain: () => Promise.resolve(chained() !== undefined),
        directChat: (other) => this.chatWith(other),
        fullDevice: (device) => chained()?.devices.includes(b64u(device)) === true && !this.web.has(b64u(device)),
        listedDevices: () => (chained()?.devices ?? []).map((device) => decodeBase64url(device) ?? new Uint8Array()),
        pin: () => {
          const chain = chained();
          return chain === undefined ? undefined : { seq: chain.seq, id: "" };
        },
        rotations: () => chained()?.rotations,
        webEntry: (device) => {
          const until = chained()?.devices.includes(b64u(device)) === true ? this.web.get(b64u(device)) : undefined;
          return until === undefined ? undefined : { until };
        },
        verifyRequestProof: () => {
          const device = this.proves === undefined ? undefined : decodeBase64url(this.proves);
          return device === undefined ? { ok: false, code: "no_chain" } : { ok: true, device, role: "background", at: this.now, nonce: random(16) };
        },
      },
      backend: { peopleSelf: () => this.#peopleSelf(), notifyChat: (alert) => this.#notify(alert), person: (_account, n) => this.#person(n) },
      heads: () => () => Promise.resolve([]),
      chat: (name) => this.chat(name),
      retired: (device) => this.retiredDevices.has(device),
      relay: this.relay,
      muted: (account) => this.muted.has(b64u(account)),
      mute: (account, muted) => {
        if (muted) {
          this.muted.add(account);
        } else {
          this.muted.delete(account);
        }
        this.own.changed({ list: "muted", op: muted ? "add" : "remove", account, forget: false });
        return Promise.resolve(true);
      },
      sockets: (tag) => this.sockets.filter(({ tags, socket }) => tags.includes(tag) && socket.readyState === WebSocket.OPEN).map(({ socket }) => socket),
      accept: (socket, tags) => {
        socket.accept();
        this.sockets.push({ socket, tags });
      },
      wake: () => undefined,
      keepAlive: (work) => void this.#works.push(work),
      wait: (ms) => {
        this.now += ms;
        return Promise.resolve();
      },
      now: () => this.now,
      log: (event, fields) => void this.logs.push(JSON.stringify({ event, ...fields })),
    };
  }

  async #peopleSelf(): Promise<BackendAnswer<SelfBody>> {
    this.asks.push(this.now);
    const { contacts, blocks, restricted, terms, first, tip } = this.self;
    const body: SelfBody = {
      blocks: [...blocks],
      restricted,
      terms_ok: terms,
      ...(contacts === undefined ? {} : { contacts: [...contacts] }),
      ...(first === undefined ? {} : { first: b64u(first) }),
      ...(tip === undefined ? {} : { tip: { n: tip.n, id: b64u(tip.id) } }),
    };
    const failed = this.selfFails;
    const { unknown } = this;
    await this.selfMeanwhile?.();
    if (unknown) {
      return { ok: false, status: 404, code: "unknown_account" };
    }
    return failed ? { ok: false, status: 503, code: "unavailable" } : { ok: true, body };
  }

  /** The account's own record, from statement `n`, two statements a page, as the backend serves at most 256. */
  #person(n: number): ReturnType<NonNullable<OwnChatsHost["backend"]>["person"]> {
    this.lineAsks.push(n);
    const { line } = this;
    if (typeof line === "number") {
      return Promise.resolve({ ok: false, status: line, code: line === 404 ? "person_unknown" : "unavailable" });
    }
    const page = line.slice(n, n + 2).map(b64u);
    const more = n + 2 < line.length ? { more: true as const } : {};
    return Promise.resolve({ ok: true, body: { account: this.id, ...(line.length === 0 ? {} : { first: b64u(line[0] ?? random(1)), line: page }), ...more } });
  }

  async #notify(alert: string): ReturnType<NonNullable<OwnChatsHost["backend"]>["notifyChat"]> {
    this.alerts.push(alert);
    const status = this.alertAnswers.shift();
    await this.alertHeld;
    return status === undefined ? { ok: true, body: { tokens: 1, sent: 1 } } : { ok: false, status, code: "refused" };
  }

  chatWith(other: Uint8Array): string {
    return `d.${b64u(other.map((byte, at) => byte ^ (this.account[at] ?? 0)))}`;
  }

  chat(name: string): FakeChat {
    const chat = this.chats.get(name) ?? new FakeChat();
    this.chats.set(name, chat);
    return chat;
  }

  /** Another person, whom the backend names as a contact unless `linked` is false. */
  contact(linked = true): Contact {
    const account = random(32);
    const id = b64u(account);
    if (linked) {
      this.self.contacts?.push(id);
    }
    return { id, account, chat: this.chatWith(account) };
  }

  /** One more full device of the account. */
  device(): string {
    const device = b64u(random(16));
    this.chain?.devices.push(device);
    return device;
  }

  /** One more web device of the account, its entry good until `until` (from 1.7). */
  webDevice(until: number = this.now + 2_592_000_000): string {
    const device = this.device();
    this.web.set(device, until);
    return device;
  }

  /** The object records the web device's retire, and ends what rests on it. */
  retire(device: string): void {
    this.retiredDevices.add(device);
    this.own.retired();
  }

  /** The account's newest head has these changes. */
  head(changes: Partial<NonNullable<OwnRig["chain"]>>): void {
    if (this.chain !== undefined) {
      this.chain = { ...this.chain, seq: this.chain.seq + 1, ...changes };
      this.own.pinned();
    }
  }

  /** A pass, asked for by a proof that is checked now. */
  pass(device: string, other: string): ReturnType<OwnChats["pass"]> {
    return this.own.pass({ device, rotations: this.chain?.rotations }, other);
  }

  asked(contact: Contact, again = false): ReturnType<OwnChats["chatAsks"]> {
    return this.own.chatAsks({ chat: contact.chat, account: this.id, other: contact.id, again });
  }

  /** A contact whose chat has asked, so that it is in the list. */
  async chatted(linked = true): Promise<Contact> {
    const contact = this.contact(linked);
    this.now += 10_000;
    await this.asked(contact);
    await this.settled();
    return contact;
  }

  /** A bell of the chat's, for the `seq`th message, the `count`th of the other person's. */
  bell(contact: Contact, seq: number, count: number = seq, changes: Partial<ChatBell> = {}): ChatBell {
    const alert = random(32);
    return { chat: contact.chat, account: this.id, seq, sender: contact.id, id: b64u(random(16)), at: this.now, alert, open: false, count, ...changes };
  }

  async rings(contact: Contact, seq: number, count?: number, changes?: Partial<ChatBell>): Promise<void> {
    await this.own.chatRings(this.bell(contact, seq, count, changes));
    await this.settled();
  }

  row(contact: Contact): ChatListRow {
    const row = this.rows().find(({ chat }) => chat === contact.chat);
    if (row === undefined) {
      throw new Error("no row of this chat");
    }
    return row;
  }

  rows(): readonly ChatListRow[] {
    return (this.own.list(undefined)?.chats ?? []) as readonly ChatListRow[];
  }

  // Groups.

  /** A group's name, of 16 random bytes. */
  group(): string {
    return `g.${b64u(random(16))}`;
  }

  /** The log number of the newest invite to each group the test told of, which a group's object tells with every word, and the last number given. */
  readonly #invites = new Map<string, number>();
  #logged = 0;

  /** The log number of the newest invite to the group that the test told of. */
  inviteOf(chat: string): number | undefined {
    return this.#invites.get(chat);
  }

  /**
   * What a group's object tells: where the person stands in it now, by the newest invite the test told of unless `word` names one. `invited` with no number is a
   * new invite, with the next number, at now and by somebody unless `word` says.
   */
  async stands(
    chat: string,
    standing: GroupStanding,
    word: { readonly by?: string; readonly at?: number; readonly invite?: number | undefined } = {},
  ): Promise<void> {
    const fresh = standing === "invited" && word.invite === undefined;
    if (fresh) {
      this.#logged += 1;
    }
    const invite = fresh ? this.#logged : (word.invite ?? this.#invites.get(chat));
    if (invite !== undefined && invite > (this.#invites.get(chat) ?? 0)) {
      this.#invites.set(chat, invite);
    }
    const invited = standing === "invited" ? { by: word.by ?? b64u(random(32)), at: word.at ?? this.now } : {};
    await this.own.groupStands({ chat, account: this.id, standing, ...invited, ...(invite === undefined ? {} : { invite }) });
    await this.settled();
  }

  /** The person invited to a group by `by` now, and with `join` a member of it. */
  async inGroup(join = true, by = b64u(random(32))): Promise<string> {
    const chat = this.group();
    await this.stands(chat, "invited", { by, at: this.now });
    if (join) {
      await this.stands(chat, "member");
    }
    return chat;
  }

  groupPass(device: string, chat: string, make = false): ReturnType<OwnChats["groupPass"]> {
    return this.own.groupPass({ device, rotations: this.chain?.rotations }, chat, make);
  }

  joins(chat: string): ReturnType<OwnChats["groupJoins"]> {
    return this.own.groupJoins({ chat, account: this.id });
  }

  /** A bell of a group's, for the `seq`th message, from `sender`. */
  async ringsIn(chat: string, seq: number, changes: Partial<ChatBell> = {}): Promise<void> {
    const sender = b64u(random(32));
    await this.own.chatRings({ chat, account: this.id, seq, sender, id: b64u(random(16)), at: this.now, alert: random(32), open: false, count: 1, ...changes });
    await this.settled();
  }

  /** The group's row, as a device that knows groups reads it; undefined for none. */
  groupRow(chat: string): ChatGroupListRow | undefined {
    const rows = this.own.list(undefined, true)?.chats ?? [];
    return rows.find((row): row is ChatGroupListRow => row.chat === chat && "kind" in row);
  }

  /** Waits for everything the object began, and what that began. */
  async settled(): Promise<void> {
    while (this.#works.length > 0) {
      await Promise.all(this.#works.splice(0));
    }
  }

  /** The alarm, when it is due and nothing before: how much later that is. */
  async alarm(): Promise<number> {
    const due = this.own.due();
    if (due === undefined) {
      throw new Error("no alarm is due");
    }
    const waited = Math.max(0, due - this.now);
    this.now += waited;
    await this.own.run();
    await this.settled();
    return waited;
  }

  /** The object ends as it is and starts again over what it stored. What it had out is lost. */
  restart(relay: boolean = this.relay): void {
    this.relay = relay;
    this.#works = [];
    this.own = new OwnChats(this.#host());
    this.own.wake();
  }

  /** Lets the passes given so far end by themselves. */
  passesEnd(): void {
    this.now += CHAT_PASS_MS;
  }
}
