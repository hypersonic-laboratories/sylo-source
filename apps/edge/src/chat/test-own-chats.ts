// One person's own object's side of their chats (./own-chats.ts) over a real object's storage, for its tests: the pinned chain, the backend, the chats and the clock
// are the test's, so a test can put any two things in any order. The real ones together are in ./own-joint.test.ts.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_PASS_MS, type ChatListRow } from "@sylo/protocol/chat";
import type { BackendAnswer } from "../sylo-backend.ts";
import { OwnChats, type OwnChatsHost } from "./own-chats.ts";
import type { ChatApi, ChatBell, ChatHeard, PlacedPass } from "./own-object.ts";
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
        fullDevice: (device) => chained()?.devices.includes(b64u(device)) === true,
        listedDevices: () => (chained()?.devices ?? []).map((device) => decodeBase64url(device) ?? new Uint8Array()),
        home: () => chained()?.home ?? null,
        pin: () => {
          const chain = chained();
          return chain === undefined ? undefined : { seq: chain.seq, id: "" };
        },
        rotations: () => chained()?.rotations,
        verifyRequestProof: () => {
          const device = this.proves === undefined ? undefined : decodeBase64url(this.proves);
          return device === undefined ? { ok: false, code: "no_chain" } : { ok: true, device, role: "background", at: this.now, nonce: random(16) };
        },
      },
      backend: { peopleSelf: () => this.#peopleSelf(), notifyChat: (alert) => this.#notify(alert) },
      heads: () => () => Promise.resolve([]),
      chat: (name) => this.chat(name),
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
    return this.own.list(undefined)?.chats ?? [];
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
