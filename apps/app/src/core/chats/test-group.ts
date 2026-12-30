// For tests only: a group and its people's phones (the chats spec, rules 38 to 53). What a phone makes with its talk keys in a group (member entries, the
// group's sets with their names, the invite's box, mentions) comes from the crypto core's vector operations, over the secrets these tests hold in the clear. The
// group's object here does what the spec asks of it, checking each body with the core, and can lose a request or its answer, so a test sees the phone take up
// each step where it stopped.
import type { ChatLog, SyloCrypto, TapeMap } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_PASS_HEADER, CHATS_PROOF_HEADER, chatRefusals, ownChatRefusals } from "@sylo/protocol/chat";
import type { GroupFrameRead } from "@sylo/protocol/chat-read";
import type { FetchFn } from "../device/enroll.ts";
import type { TalkGroupSeals } from "../device/phone-chats.ts";
import { sha256 } from "../platform/sha256.ts";
import { nothing, sameBytes } from "./bytes.ts";
import { chatCalls, groupCalls, ownGroupCalls } from "./chat-calls.ts";
import type { GroupCore } from "./group-log.ts";
import { groupCards } from "./group-log.ts";
import { PhoneGroups } from "./groups.ts";
import type { KeptChats } from "./kept-chats.ts";
import { KnownLines } from "./known-lines.ts";
import type { OpenSocket } from "./live-socket.ts";
import { OpenGroup } from "./open-group.ts";
import { ChatPasses } from "./passes.ts";
import { TalkSecrets } from "./talk-secrets.ts";
import { chainOf, Presence } from "./test-phone.ts";
import { EDGE, FakeSocket, type TestTalk, talkOf } from "./test-server.ts";
import { MemoryShelf, storeOn } from "./test-store.ts";
import { b64u, bytesIn, compareBytes, made, Person } from "./test-world.ts";

const GROUPS = "crypto-objects-groups";
const INVITE_MS = 2_592_000_000;

/** A test's talk secrets with a group's calls. */
export type GroupTalk = TestTalk & { readonly group: TalkGroupSeals };

function vector(core: SyloCrypto, operation: string, inputs: TapeMap): TapeMap | { readonly code: string } {
  const outcome = core.runVector(GROUPS, operation, inputs);
  return outcome.ok ? outcome.outputs : { code: outcome.code };
}

/** The hash a `make` or `rename` holds of the group's name (crypto objects spec, rule 384). */
export function namedHash(core: SyloCrypto, chat: string, salt: Uint8Array, name: string): Uint8Array {
  const encoded = core.encodeCbor(["sylo/v1/group-name", chat, salt, name]);
  if (!encoded.ok) {
    throw new Error("a name that doesn't encode");
  }
  return sha256(encoded.bytes);
}

/** `person`'s talk record as these tests hold it, with a group's calls made by the core's vectors. */
export function groupTalkOf(core: SyloCrypto, person: Person): GroupTalk {
  const base = talkOf(core, person);
  const { account, card } = person;
  const { secrets } = base;
  const joins = new Map<string, Uint8Array>();
  const signer = { account, rotations: card.rotations, n: card.n };
  let drawn = 0;
  const random = (length: number): Uint8Array => {
    drawn += 1;
    return made(`${b64u(card.talk)} group ${drawn}`, length);
  };
  const isNewest = (newest: Uint8Array): boolean => sameBytes(newest, card.bytes);
  const fail = (code: unknown) => ({ ok: false as const, code: String(code) });
  const idOf = (entry: Uint8Array): Uint8Array => {
    const member = core.decodeObject("chat-member", entry);
    if (member.ok) {
      return member.id;
    }
    const read = core.decodeObject("chat-card", entry);
    return read.ok ? read.id : nothing();
  };
  const seal = (chat: string, n: number, name: string, secret: Uint8Array) => {
    const salt = random(16);
    const sealed = vector(core, "seal_member_name", { chat, account, n, name, salt, secret, random: random(64) });
    return "code" in sealed ? undefined : { salt, me: bytesIn(sealed.me), self: bytesIn(sealed.sealed) };
  };
  const member = (said: TapeMap) => {
    const entry = vector(core, "make_member_entry", { ...said, signer, talk: card.talk });
    return "code" in entry ? undefined : bytesIn(entry.entry);
  };
  type MemberInput = Parameters<TalkGroupSeals["makeMemberEntry"]>[0];
  /** The members of an invite of its kind's own: the first id, the box and the epoch, its join key drawn from that epoch's secret (rule 387). */
  const inviteOwn = ({ chat, log, of, epoch, first, card: theirs, group: named }: MemberInput) => {
    const n = log.n + 1;
    const secret = epoch === undefined ? undefined : secrets.get(epoch);
    if (secret === undefined || named?.salt === undefined || theirs === undefined || first === undefined) {
      return { code: "wrong_recipient" };
    }
    const join = vector(core, "join_key", { chat, n, secret });
    if ("code" in join) {
      return { code: String(join.code) };
    }
    const sealed = { chat, invite: n, account: of, card: theirs, join: bytesIn(join.join), name: named.name, salt: named.salt, n: named.n, random: random(64) };
    const box = vector(core, "seal_group_name", sealed);
    return "code" in box ? { code: String(box.code) } : { said: { first, box: bytesIn(box.sealed), epoch: epoch as number }, salt: null };
  };
  /** A join's or a name's own: the name, sealed to the invite's join key or under the epoch's secret. */
  const selfOwn = ({ chat, log, kind, epoch, me, invite }: MemberInput) => {
    const secret = kind === "join" ? joins.get(String(invite)) : secrets.get(epoch ?? 0);
    const self = secret === undefined || me === undefined ? undefined : seal(chat, log.n + 1, me, secret);
    if (self === undefined) {
      return { code: "wrong_recipient" };
    }
    return { said: { me: self.me, self: self.self, ...(kind === "name" ? { epoch: epoch as number } : {}) }, salt: self.salt };
  };
  const kindsOwn = (input: MemberInput): { readonly said: TapeMap; readonly salt: Uint8Array | null } | { readonly code: string } => {
    if (input.kind === "invite") {
      return inviteOwn(input);
    }
    if (input.kind === "join" || input.kind === "name") {
      return selfOwn(input);
    }
    if (input.kind !== "rename") {
      return { said: {}, salt: null };
    }
    if (input.group === undefined) {
      return { code: "invalid_object" };
    }
    const salt = random(16);
    return { said: { named: namedHash(core, input.chat, salt, input.group.name) }, salt };
  };
  const group: TalkGroupSeals = {
    async makeGroup({ newest, chat, line, name, me, at }) {
      if (!isNewest(newest)) {
        return fail("unknown_key");
      }
      const own = await base.makeCardEntries({ newest, chat, log: { n: 0, id: nothing() }, brings: null, line, cut: { seq: 0, run: nothing() }, at });
      if (!own.ok) {
        return own;
      }
      const n = own.entries.length + 1;
      const secret = random(32);
      const salt = random(16);
      const self = seal(chat, n, me, secret);
      const named = namedHash(core, chat, salt, name);
      const make =
        self === undefined
          ? undefined
          : member({ chat, n, prev: idOf(own.entries.at(-1) as Uint8Array), of: account, at, kind: "make", named, me: self.me, self: self.self });
      if (self === undefined || make === undefined) {
        return fail("invalid_object");
      }
      const names = { name, salt, n, people: [{ account, name: me, salt: self.salt, n }] };
      const set = vector(core, "make_key_set", {
        ...{ chat, epoch: 1, secret, by: signer, cards: [card.bytes], log: { n, id: idOf(make) }, at, talk: card.talk, random: random(512), names },
      });
      if ("code" in set) {
        return fail(set.code);
      }
      secrets.set(1, secret);
      base.made.push("make");
      return { ok: true, entries: [...own.entries, make], set: bytesIn(set.set), salt, meSalt: self.salt };
    },
    async makeMemberEntry(input) {
      if (!isNewest(input.newest)) {
        return fail("unknown_key");
      }
      const { chat, log, kind, of, at } = input;
      const extra = kindsOwn(input);
      if ("code" in extra) {
        return fail(extra.code);
      }
      const entry = member({ chat, n: log.n + 1, prev: log.id, of, at, kind, ...extra.said });
      base.made.push(kind);
      return entry === undefined ? fail("invalid_object") : { ok: true, entry, salt: extra.salt };
    },
    async makeGroupKeySet({ newest, chat, epoch, others, log, at, group: { out, missed, names } }) {
      if (!isNewest(newest)) {
        return fail("unknown_key");
      }
      const accountOf = (bytes: Uint8Array): Uint8Array => {
        const read = core.decodeObject("talk-card", bytes);
        return read.ok ? bytesIn(read.object.account) : nothing();
      };
      const secret = random(32);
      const cards = [card.bytes, ...others].toSorted((one, two) => compareBytes(accountOf(one), accountOf(two)));
      const handed = missed.map(({ account: to, epoch: of }) => ({ account: to, epoch: of, secret: secrets.get(of) ?? random(32) }));
      const set = vector(core, "make_key_set", {
        ...{ chat, epoch, secret, by: signer, cards, log: { n: log.n, id: log.id }, at, talk: card.talk, random: random(512) },
        names: { name: names.name, salt: names.salt, n: names.n, people: names.people.map((each) => ({ ...each })) },
        ...(out.length === 0 ? {} : { out: out.map((each) => ({ ...each })) }),
        ...(handed.length === 0 ? {} : { missed: handed }),
      });
      if ("code" in set) {
        return fail(set.code);
      }
      secrets.set(epoch, secret);
      base.made.push(`set ${epoch}`);
      return { ok: true, set: bytesIn(set.set) };
    },
    async openGroupKeySet({ chat, epoch, set, card: maker, checks }) {
      const opened = vector(core, "open_key_set", {
        ...{ chat, epoch, set, card: maker, account, rotations: card.rotations, n: card.n, talk: card.talk },
        checks: checks.map((each) => ({ ...each })),
      });
      if ("code" in opened) {
        return fail(opened.code);
      }
      secrets.set(epoch, bytesIn(opened.secret));
      for (const each of (opened.missed ?? []) as readonly TapeMap[]) {
        secrets.set(Number(each.epoch), bytesIn(each.secret));
      }
      return { ok: true };
    },
    async makeGroupAlert({ newest, chat, id, words, to, at }) {
      if (!isNewest(newest)) {
        return fail("unknown_key");
      }
      const alerted = vector(core, "make_group_alert", { chat, id, words, card: card.bytes, to: [...to], at, talk: card.talk, random: random(4096) });
      if ("code" in alerted) {
        return fail(alerted.code);
      }
      const parts = (alerted.parts as readonly TapeMap[]).map((each) => ({ account: bytesIn(each.account), part: bytesIn(each.part) }));
      base.made.push("group alert");
      return { ok: true, body: bytesIn(alerted.body), parts };
    },
    async sealGroupMessage({ newest, chat, epoch, id, count, prev, words, reply, seen, log, at, mentions }) {
      const secret = secrets.get(epoch);
      if (!isNewest(newest)) {
        return fail("unknown_key");
      }
      if (secret === undefined) {
        return fail("wrong_recipient");
      }
      const sealed = vector(core, "seal_chat_message", {
        ...{ chat, epoch, from: account, card: { rotations: card.rotations, n: card.n }, id, count, prev, words },
        ...{ seen: { seq: seen.seq, run: seen.run }, log: { n: log.n, id: log.id }, at, secret, talk: card.talk, random: random(64) },
        ...(reply === undefined ? {} : { reply }),
        ...(mentions === undefined || mentions.length === 0 ? {} : { mentions: [...mentions] }),
      });
      if ("code" in sealed) {
        return fail(sealed.code);
      }
      base.made.push("message");
      return { ok: true, id, envelope: bytesIn(sealed.envelope), hash: bytesIn(sealed.hash) };
    },
    async openInvite({ chat, invite, box, named }) {
      const opened = vector(core, "open_group_name", {
        ...{ chat, invite, sealed: box, named: { n: named.n, named: named.hash } },
        reader: { account, rotations: card.rotations, n: card.n },
        talk: card.talk,
      });
      if ("code" in opened) {
        return fail(opened.code);
      }
      joins.set(String(invite), bytesIn(opened.join));
      return { ok: true, name: String(opened.name), salt: bytesIn(opened.salt), n: Number(opened.n) };
    },
    async openGroupName({ chat, epoch, set, card: maker, named, people }) {
      const secret = secrets.get(epoch);
      if (secret === undefined) {
        return fail("wrong_recipient");
      }
      const opened = vector(core, "open_group_name", {
        ...{ chat, epoch, set, card: maker, secret, named: { n: named.n, named: named.hash } },
        people: people.map(({ account: of, name }) => ({ account: of, n: name.n, me: name.hash })),
      });
      if ("code" in opened) {
        return fail(opened.code);
      }
      const read = (each: TapeMap) => ({ name: String(each.name), salt: bytesIn(each.salt), n: Number(each.n) });
      return {
        ok: true,
        ...read(opened),
        people: ((opened.people ?? []) as readonly TapeMap[]).map((each) => ({ ...read(each), account: bytesIn(each.account) })),
      };
    },
    async openMemberName({ chat, account: of, n, sealed, me, epoch, invite }) {
      const secret = invite === undefined ? secrets.get(epoch) : joins.get(String(invite));
      if (secret === undefined) {
        return fail("wrong_recipient");
      }
      const opened = vector(core, "open_member_name", { chat, account: of, n, sealed, me, secret });
      return "code" in opened ? fail(opened.code) : { ok: true, name: String(opened.name), salt: bytesIn(opened.salt) };
    },
  };
  return Object.assign(base, { group });
}

interface Row {
  readonly seq: number;
  readonly at: number;
  readonly run: Uint8Array;
  readonly id: Uint8Array;
  readonly from: Uint8Array;
  readonly card: { readonly rotations: number; readonly n: number };
  readonly count: number;
  readonly epoch: number;
  readonly log: number;
  readonly hash: Uint8Array;
  readonly envelope: Uint8Array;
  readonly mentions: readonly string[];
  readonly parts: number;
  /** The alert as the send carried it (rule 50): the body once, and each receiver's account and part. */
  readonly alert: { readonly body: Uint8Array; readonly parts: readonly { readonly account: string; readonly part: Uint8Array }[] };
  removal?: Uint8Array;
}

const answer = (body: unknown): Response => Response.json(body);
function refused(error: keyof typeof chatRefusals | keyof typeof ownChatRefusals, more: object = {}): Response {
  return Response.json({ error, ...more }, { status: { ...ownChatRefusals, ...chatRefusals }[error] });
}
const decode = (text: string): Uint8Array => decodeBase64url(text) ?? new Uint8Array();

/** The edge's own rule for a number in a query (apps/edge/src/chat/chat-object.ts). */
const DECIMAL = /^(?:0|[1-9][0-9]{0,15})$/;
/** The numbers each read takes, as the edge has them. */
const NUMBERS: Readonly<Record<string, readonly string[]>> = {
  messages: ["before", "after", "limit"],
  keys: ["before", "after", "limit"],
  removals: ["after"],
  log: ["after"],
  notes: [],
};

/** Whether the edge takes a read's query: only its own numbers, each once and in decimal, and a page of 1 to 100, never before and after both. */
function queryTaken(route: string, query: URLSearchParams): boolean {
  const names = NUMBERS[route];
  if (names === undefined) {
    return true;
  }
  const seen = new Set<string>();
  for (const [key, value] of query) {
    if (!names.includes(key) || seen.has(key) || !DECIMAL.test(value) || !Number.isSafeInteger(Number(value))) {
      return false;
    }
    seen.add(key);
  }
  const limit = Number(query.get("limit") ?? "100");
  return !(query.has("before") && query.has("after")) && limit >= 1 && limit <= 100;
}

/** A group's object and its people's own objects, as honest ones answer, with a clock that can be off from the phones'. */
export class GroupServer {
  readonly core: SyloCrypto;
  /** The group's name: one given, or the one the first `make` pass named. */
  chat: string;
  entries: Uint8Array[] = [];
  log: ChatLog | null = null;
  /** A reviewer closed the group (rule 46): its pages say so. */
  closed = false;
  readonly sets: { readonly epoch: number; readonly set: Uint8Array }[] = [];
  readonly rows: Row[] = [];
  /** Each pass, by its text: whose it is, and whether it was given for a `make`. */
  readonly #passes = new Map<string, { readonly account: string; readonly make: boolean }>();
  /** The `seq` each account's newest invite came at: none is served at or before it (rule 42). */
  readonly #floors = new Map<string, number>();
  readonly unopened: { readonly account: string; readonly epoch: number }[] = [];
  /** What the phones asked, in order. */
  readonly asked: string[] = [];
  /** Requests whose answer is lost after they were taken, by route; and requests that fail before anything is done. */
  readonly lost: string[] = [];
  readonly failed: string[] = [];
  /** The object's clock less the phones'. */
  skew = 0;
  /** Whether its pages carry its clock as `at` (rule 10): an object from before they did doesn't. */
  givesClock: boolean = true;
  /** How many member entries it refused for their time (rule 39). */
  wrongTimes = 0;
  /** The most messages or sets a page holds, as a page cut at its bytes would. */
  pageCut = 100;
  /** What the object answers a request with instead, by `METHOD route`: `times` of them, or every one with none. */
  readonly refusing = new Map<string, { readonly error: keyof typeof chatRefusals; readonly more?: object; times?: number }>();
  /** The epochs whose sets somebody said didn't open for them. */
  readonly unopenedSets = new Set<number>();
  /** Whether a message's set is held to rule 45 as the edge holds it: one that isn't due is refused `not_due`. */
  strictDue: boolean = false;
  /** The line notes it serves. */
  notes: { readonly account: string; readonly statements: readonly string[] }[] = [];
  /** What every person's own object answers a pass with, instead of one. */
  passRefusal: keyof typeof ownChatRefusals | undefined;
  readonly #rows = new Map<string, number>();
  /** Each person's alerts for the group, as they set them (rule 50). */
  readonly #alerts = new Map<string, string>();
  #rev = 0;

  constructor(core: SyloCrypto, chat = `g.${b64u(made("a group", 16))}`) {
    this.core = core;
    this.chat = chat;
  }

  get now(): number {
    return Date.now() + this.skew;
  }

  get group(): NonNullable<ChatLog["group"]> | undefined {
    return this.log?.group ?? undefined;
  }

  #standing(account: string): "member" | "invited" | undefined {
    const bytes = decode(account);
    if (this.group?.members.some((each) => sameBytes(each.account, bytes)) === true) {
      return "member";
    }
    const invite = this.group?.invited.find((each) => sameBytes(each.account, bytes));
    return invite !== undefined && this.now - invite.at < INVITE_MS ? "invited" : undefined;
  }

  readonly fetch: FetchFn = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    const [, object = "", name = "", route = ""] = pathname.split("/");
    const what = `${init.method ?? "GET"} ${route}`;
    this.asked.push(what);
    const refusing = this.refusing.get(what);
    if (refusing !== undefined) {
      if (refusing.times !== undefined) {
        refusing.times -= 1;
        if (refusing.times <= 0) {
          this.refusing.delete(what);
        }
      }
      return refused(refusing.error, refusing.more ?? {});
    }
    const failed = this.failed.indexOf(what);
    if (failed !== -1) {
      this.failed.splice(failed, 1);
      return Response.error();
    }
    const body: Record<string, unknown> = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    if (object === "chat" && (init.method ?? "GET") === "GET" && !queryTaken(route, searchParams)) {
      return refused("invalid_request");
    }
    const headers = new Headers(init.headers);
    const response =
      object === "chats"
        ? this.#own(name, route, headers.get(CHATS_PROOF_HEADER), body)
        : this.#object(route, headers.get(CHAT_PASS_HEADER), searchParams, body);
    const lost = this.lost.indexOf(what);
    if (lost !== -1) {
      this.lost.splice(lost, 1);
      return Response.error();
    }
    return response;
  };

  /** Whether its sockets stay open, to be told frames (`tell`); otherwise each ends as it opens, and the phones read on their own. */
  live: boolean = false;
  readonly #sockets: FakeSocket[] = [];

  readonly open: OpenSocket = () => {
    const socket = new FakeSocket("chat", undefined, () => undefined);
    if (this.live) {
      this.#sockets.push(socket);
      void Promise.resolve().then(() => socket.opens());
    } else {
      void Promise.resolve().then(() => socket.ends());
    }
    return socket;
  };

  /** A frame to every socket open (rule 43). */
  tell(frame: GroupFrameRead): void {
    for (const socket of this.#sockets) {
      socket.gives(JSON.stringify(frame));
    }
  }

  #own(account: string, route: string, proof: string | null, body: Record<string, unknown>): Response {
    if (proof === null) {
      return refused("unauthenticated");
    }
    if (route === "pass") {
      return this.#pass(account, body);
    }
    if (route.startsWith("list")) {
      const state = this.#standing(account);
      const rows = state === undefined ? [] : [this.row(account, state)];
      return answer({ chats: rows });
    }
    if (route === "set") {
      if (typeof body.alerts === "string") {
        this.#alerts.set(account, body.alerts);
      }
      return answer({ row: this.row(account, this.#standing(account) ?? "left") });
    }
    return refused("not_found");
  }

  /** A pass for a member or someone invited, and one for the group's name with no log yet, given for its `make` (rule 38). */
  #pass(account: string, body: Record<string, unknown>): Response {
    if (this.passRefusal !== undefined) {
      return refused(this.passRefusal);
    }
    const make = body.make === true;
    if (make && this.log === null && this.#passes.size === 0 && typeof body.chat === "string") {
      this.chat = body.chat;
    }
    const isGiven = this.log === null ? make : this.#standing(account) !== undefined;
    if (body.chat !== this.chat || !isGiven) {
      return refused("not_found");
    }
    const pass = b64u(made(`pass ${this.#passes.size}`, 32));
    this.#passes.set(pass, { account, make: this.log === null });
    return answer({ chat: this.chat, pass, can: "send", until: Date.now() + 600_000 });
  }

  row(account: string, state: string): Record<string, unknown> {
    // a row's `rev` goes up only when something in it changes: an invited person's row, as the edge keeps it, only with their own standing (rule 29)
    const invite = this.group?.invited.find((each) => b64u(each.account) === account);
    this.#rev =
      state === "invited" && invite !== undefined
        ? invite.invite * 10 + 1
        : (this.log?.n ?? 0) * 100_000 + this.rows.length * 10 + ["invited", "member"].indexOf(state) + 1;
    const newest = this.rows.at(-1);
    return {
      chat: this.chat,
      kind: "group",
      newest: newest === undefined ? null : { seq: newest.seq, at: newest.at, mine: b64u(newest.from) === account },
      read: this.#rows.get(account) ?? 0,
      unread: 0,
      hidden: false,
      state,
      ...(invite === undefined ? {} : { by: b64u(invite.by) }),
      alerts: this.#alerts.get(account) ?? "all",
      rev: this.#rev + (this.#alerts.has(account) ? 1 : 0),
    };
  }

  #object(route: string, pass: string | null, query: URLSearchParams, body: Record<string, unknown>): Response {
    const held = pass === null ? undefined : this.#passes.get(pass);
    if (held === undefined) {
      return refused("no_pass");
    }
    const standing = this.#standing(held.account);
    if (this.log === null && !(route === "log" && held.make && body.entries !== undefined)) {
      // a name with no log takes the `make` and nothing else; a request before it wipes it (rule 38)
      return refused("not_found");
    }
    if (route === "log" && body.entries === undefined) {
      return this.#logPage(query);
    }
    if (route === "log") {
      return this.#put(held.account, body);
    }
    if (standing !== "member") {
      return refused(standing === "invited" ? "not_member" : "not_found");
    }
    return this.#member(held.account, route, query, body);
  }

  /** What a member's pass asks beside the log. */
  #member(account: string, route: string, query: URLSearchParams, body: Record<string, unknown>): Response {
    switch (route) {
      case "keys": {
        const after = Number(query.get("after") ?? "0");
        return answer({
          sets: this.sets
            .filter((each) => each.epoch > after)
            .slice(0, this.pageCut)
            .map((each) => ({ epoch: each.epoch, set: b64u(each.set), unopened: this.unopenedSets.has(each.epoch) })),
        });
      }
      case "messages":
        return body.envelope === undefined ? this.#page(account, query) : this.#send(account, body);
      case "removals":
        return body.removal === undefined ? this.#removalsAfter(query) : this.#remove(account, decode(String(body.removal)));
      case "notes":
        return answer({ notes: this.notes });
      case "unopened": {
        // as the edge counts it (group-rules.ts `groupUnopened`): none while the newest set leaves the account out, and otherwise it marks the newest set's row
        const newest = this.sets.at(-1);
        const read = newest === undefined ? undefined : this.core.decodeObject("chat-keys", newest.set);
        const out = read?.ok === true ? ((read.object.out ?? []) as readonly TapeMap[]).map((each) => b64u(bytesIn(each.account))) : [];
        if (out.includes(account)) {
          return refused("not_due");
        }
        this.unopened.push({ account, epoch: Number(body.epoch) });
        if (newest !== undefined) {
          this.unopenedSets.add(newest.epoch);
        }
        return answer({});
      }
      default:
        return refused("not_found");
    }
  }

  #put(account: string, body: Record<string, unknown>): Response {
    const entries = (body.entries as readonly string[]).map(decode);
    if (this.#numberOf(entries[0] as Uint8Array) !== (this.log?.n ?? 0) + 1) {
      return refused("log_moved", { n: this.log?.n ?? 0, id: b64u(this.log?.id ?? nothing()) });
    }
    const refusal = entries.map((entry) => this.#memberRefused(account, entry)).find((each) => each !== undefined) ?? this.#bodyRefused(entries);
    if (refusal !== undefined) {
      return refusal;
    }
    const checked = this.core.verifyGroupLog({ chat: this.chat, entries, from: this.log, first: [] });
    if (!checked.ok) {
      return refused("bad_entry", { detail: checked.code });
    }
    const before = this.group;
    const was = this.log;
    this.log = checked.log;
    if (typeof body.set === "string" && !this.#namesMembers(decode(body.set))) {
      this.log = was;
      return refused("bad_set", { detail: "wrong_members" });
    }
    this.entries.push(...entries);
    for (const invited of this.group?.invited ?? []) {
      if (!before?.invited.some((each) => each.invite === invited.invite)) {
        this.#floors.set(b64u(invited.account), this.rows.length);
      }
    }
    if (typeof body.set === "string") {
      this.sets.push({ epoch: (this.sets.at(-1)?.epoch ?? 0) + 1, set: decode(body.set) });
    }
    return answer({});
  }

  #numberOf(entry: Uint8Array): number {
    const member = this.core.decodeObject("chat-member", entry);
    const card = this.core.decodeObject("chat-card", entry);
    return Number((member.ok ? member.object.n : undefined) ?? (card.ok ? card.object.n : 0));
  }

  /** The object's own checks of a member entry (rule 39): its time by the object's clock, and its signer the pass's account. */
  #memberRefused(account: string, entry: Uint8Array): Response | undefined {
    const member = this.core.decodeObject("chat-member", entry);
    if (member.ok && Math.abs(Number(member.object.at) - this.now) > 600_000) {
      this.wrongTimes += 1;
      return refused("bad_entry", { detail: "wrong_time", at: this.now });
    }
    if (member.ok && !sameBytes(bytesIn((member.object.by as TapeMap).account), decode(account))) {
      return refused("bad_entry", { detail: "not_allowed" });
    }
    return;
  }

  /**
   * The edge's checks of a body's cuts (rule 13's step 4): a `brought` card entry is cut at the chat's newest message; an `own` one leaves out no message of its
   * person's under an earlier card.
   */
  #bodyRefused(entries: readonly Uint8Array[]): Response | undefined {
    const runs = entries.flatMap((entry) => {
      const card = this.core.decodeObject("chat-card", entry);
      return card.ok && card.object.more !== true ? [card.object] : [];
    });
    return runs.map((card) => this.#cutRefused(card)).find((each) => each !== undefined);
  }

  /** Rule 13's step 4 for the last entry of a run of card entries: its cut a place of the chat's, and none of its person's messages left out. */
  #cutRefused(entry: TapeMap): Response | undefined {
    const cut = entry.cut as TapeMap;
    const seq = Number(cut.seq);
    const run = seq === 0 ? nothing() : this.rows.find((row) => row.seq === seq)?.run;
    if (run === undefined || !sameBytes(run, bytesIn(cut.run))) {
      return refused("bad_entry", { detail: "wrong_cut" });
    }
    const newest = this.rows.at(-1);
    const of = bytesIn(entry.of);
    const number = this.core.decodeObject("talk-card", bytesIn(entry.card));
    const card = number.ok ? { rotations: Number(number.object.rotations), n: Number(number.object.n) } : { rotations: 0, n: 0 };
    const isEarlier = (row: Row): boolean => row.card.rotations < card.rotations || (row.card.rotations === card.rotations && row.card.n < card.n);
    const earlier = this.rows.filter((row) => sameBytes(row.from, of) && row.removal === undefined && isEarlier(row));
    const isBehind = entry.step === "brought" ? seq !== (newest?.seq ?? 0) : seq < Math.max(0, ...earlier.map((row) => row.seq));
    return isBehind ? refused("behind", { seq: newest?.seq ?? 0, run: b64u(newest?.run ?? nothing()) }) : undefined;
  }

  /**
   * Rule 45 as the edge counts it (apps/edge/src/chat/group-rules.ts `groupSetDue`): no set yet; the newest set said not to have opened, or lacked; an entry
   * that changed who is in, or the name, after the one the newest set names; or a member whose newest card in the log isn't the one the newest set is for.
   */
  #setDue(): boolean {
    const newest = this.sets.at(-1);
    if (newest === undefined || this.unopenedSets.has(newest.epoch)) {
      return true;
    }
    const read = this.core.decodeObject("chat-keys", newest.set);
    if (!read.ok) {
      return true;
    }
    const named = Number((read.object.log as TapeMap).n);
    const changed = this.entries.some((entry) => {
      const member = this.core.decodeObject("chat-member", entry);
      return member.ok && ["invite", "join", "leave", "remove", "rename"].includes(String(member.object.kind)) && Number(member.object.n) > named;
    });
    const to = (read.object.to as readonly TapeMap[]).map((each) => ({
      account: b64u(bytesIn(each.account)),
      rotations: Number(each.rotations),
      n: Number(each.n),
    }));
    const cards = groupCards(this.core, this.log);
    const stale = to.some((each) => {
      const mine = cards.filter((card) => b64u(card.account) === each.account).at(-1);
      return mine !== undefined && (mine.rotations !== each.rotations || mine.n !== each.n);
    });
    return changed || stale;
  }

  /** Whether a set names exactly the members, in `to` or in `out` (rule 45). */
  #namesMembers(set: Uint8Array): boolean {
    const read = this.core.decodeObject("chat-keys", set);
    if (!read.ok) {
      return false;
    }
    const named = [...(read.object.to as readonly TapeMap[]), ...((read.object.out ?? []) as readonly TapeMap[])].map((each) => b64u(bytesIn(each.account)));
    const members = (this.group?.members ?? []).map((each) => b64u(each.account));
    return named.length === members.length && members.every((each) => named.includes(each));
  }

  /** The removals taken, in order, each its number, the message's place and id, and the removal. */
  readonly removals: { readonly n: number; readonly seq: number; readonly id: Uint8Array; readonly removal: Uint8Array }[] = [];

  #removalsAfter(query: URLSearchParams): Response {
    const after = Number(query.get("after") ?? "0");
    return answer({
      removals: this.removals.filter((each) => each.n > after).map((each) => ({ n: each.n, seq: each.seq, id: b64u(each.id), removal: b64u(each.removal) })),
    });
  }

  /** A removal of one of the account's own messages, signed by a card of theirs in the log (rule 24). */
  #remove(account: string, removal: Uint8Array): Response {
    const cards = groupCards(this.core, this.log).filter((each) => b64u(each.account) === account);
    const checked = cards
      .map((card) => this.core.verifyChatRemoval({ removal, chat: this.chat, sender: decode(account), card: card.card }))
      .find((each) => each.ok);
    const row = checked?.ok === true ? this.rows.find((each) => sameBytes(each.id, checked.id) && b64u(each.from) === account) : undefined;
    if (row === undefined) {
      return refused("bad_removal", { detail: "unknown_message" });
    }
    this.force(row.seq, removal);
    return answer({});
  }

  /** Puts a set in as the next epoch's, whoever signed it: what a dishonest object could do. */
  forceSet(set: Uint8Array): void {
    this.sets.push({ epoch: (this.sets.at(-1)?.epoch ?? 0) + 1, set });
  }

  /** Puts a removal on a message as it is, whoever signed it: what a dishonest object could do. */
  force(seq: number, removal: Uint8Array): void {
    const row = this.rows.find((each) => each.seq === seq);
    if (row !== undefined) {
      row.removal = removal;
      this.removals.push({ n: this.removals.length + 1, seq, id: row.id, removal });
    }
  }

  /** Puts a message in as it is, whatever it is signed under: what a dishonest object could do. */
  inject(
    from: Uint8Array,
    message: {
      readonly card: Row["card"];
      readonly count: number;
      readonly epoch: number;
      readonly envelope: Uint8Array;
      readonly id: Uint8Array;
      readonly log?: number;
    },
  ): void {
    const before = this.rows.at(-1);
    const hash = sha256(message.envelope);
    const run = this.core.chatRun({ chat: this.chat, before: before?.run ?? nothing(), seq: (before?.seq ?? 0) + 1, hash });
    if (!run.ok) {
      throw new Error("no running hash");
    }
    this.rows.push({
      ...message,
      seq: (before?.seq ?? 0) + 1,
      at: this.now,
      run: run.run,
      from,
      log: message.log ?? this.log?.n ?? 0,
      hash,
      mentions: [],
      parts: 0,
      alert: { body: new Uint8Array(1), parts: [] },
    });
  }

  /** A page of the log from the number after `after`, with the object's clock where it gives it (rule 10). */
  #logPage(query: URLSearchParams): Response {
    const after = Number(query.get("after") ?? "0");
    const newest = { n: this.log?.n ?? 0, id: b64u(this.log?.id ?? nothing()) };
    return answer({ entries: this.entries.slice(after).map(b64u), newest, ...(this.givesClock ? { at: this.now } : {}) });
  }

  #page(account: string, query: URLSearchParams): Response {
    const floor = this.#floors.get(account) ?? 0;
    // as the edge does: after a number, the ones after it, oldest first; with none, the newest ones; never one at or before the floor; and a page cut short
    const limit = Math.min(Number(query.get("limit") ?? "100"), this.pageCut);
    const asked = query.get("after");
    const served = this.rows.filter((row) => row.seq > Math.max(floor, Number(asked ?? floor)));
    const page = asked === null ? served.slice(-limit) : served.slice(0, limit);
    const newest = this.rows.at(-1);
    return answer({
      messages: page.map((row) => ({
        ...{ seq: row.seq, at: row.at, run: b64u(row.run), id: b64u(row.id), from: b64u(row.from), card: row.card, count: row.count },
        ...{ epoch: row.epoch, log: row.log, size: row.envelope.length, hash: b64u(row.hash) },
        ...(row.removal === undefined ? { envelope: b64u(row.envelope) } : { removal: b64u(row.removal) }),
      })),
      now: {
        newest: { seq: newest?.seq ?? 0, run: b64u(newest?.run ?? nothing()) },
        log: { n: this.log?.n ?? 0, id: b64u(this.log?.id ?? nothing()) },
        epoch: this.sets.at(-1)?.epoch ?? 0,
        state: null,
        gone: false,
        closed: this.closed,
        removals: this.removals.length === 0 ? { n: 0 } : { n: this.removals.length, id: b64u((this.removals.at(-1) as { id: Uint8Array }).id) },
        marks: [],
        ...(this.givesClock ? { at: this.now } : {}),
      },
    });
  }

  #send(account: string, body: Record<string, unknown>): Response {
    const epoch = Number(body.epoch);
    const newestEpoch = this.sets.at(-1)?.epoch ?? 0;
    if (typeof body.set === "string" ? epoch !== newestEpoch + 1 : epoch !== newestEpoch) {
      return refused("old_set");
    }
    if (typeof body.set === "string" && this.strictDue && !this.#setDue()) {
      return refused("not_due");
    }
    if (typeof body.set === "string") {
      if (!this.#namesMembers(decode(body.set))) {
        return refused("bad_set", { detail: "wrong_members" });
      }
      this.sets.push({ epoch, set: decode(body.set) });
    }
    const envelope = decode(String(body.envelope));
    const hash = sha256(envelope);
    const before = this.rows.at(-1);
    const run = this.core.chatRun({ chat: this.chat, before: before?.run ?? nothing(), seq: (before?.seq ?? 0) + 1, hash });
    if (!run.ok) {
      return refused("invalid_request");
    }
    const alert = body.alert as { readonly body: string; readonly parts: readonly { readonly account: string; readonly part: string }[] };
    const row: Row = {
      seq: (before?.seq ?? 0) + 1,
      at: this.now,
      run: run.run,
      id: decode(String(body.id)),
      from: decode(account),
      card: body.card as Row["card"],
      count: Number(body.count),
      epoch,
      log: Number(body.log),
      hash,
      envelope,
      mentions: (body.mentions as readonly string[] | undefined) ?? [],
      parts: alert.parts.length,
      alert: { body: decode(alert.body), parts: alert.parts.map((each) => ({ account: each.account, part: decode(each.part) })) },
    };
    this.rows.push(row);
    return answer({ seq: row.seq, at: row.at, run: b64u(row.run) });
  }
}

/** One person's phone, holding the group: their talk record, store and passes, and a group open on it. */
export class GroupPhone {
  readonly person: Person;
  /** The talk records the vault holds, one for each card the person had: the newest last. */
  readonly talks: GroupTalk[];
  readonly shelf: MemoryShelf;
  readonly kept: KeptChats;
  readonly presence = new Presence();
  readonly group: OpenGroup;
  /** The contacts this phone keeps, by account: whom the person may invite, and whose lines the check is given. */
  readonly contacts: Person[];
  /** The marks the person read up to. */
  readonly reads: number[] = [];
  /** Whom the person blocked. */
  readonly blocked = new Set<string>();
  /** The accounts whose lines were read again from the backend, in order. */
  readonly linesRead: string[] = [];
  /** The contacts whose pins this phone holds without the statements that lead to them. */
  readonly unwalked = new Set<string>();

  readonly #core: SyloCrypto;

  /** The newest talk record. */
  get talk(): GroupTalk {
    return this.talks.at(-1) as GroupTalk;
  }

  /** The person's next card under the same identity, and its record, as a lock-out or a new card leaves them (rule 18). */
  nextCard(): void {
    this.person.nextCard();
    this.talks.push(groupTalkOf(this.#core, this.person));
  }

  /** The record of the first card a lock-out made (`Person.lockOut`): the account's newest card, under a new identity. */
  nextCardAfterLockOut(): void {
    this.talks.push(groupTalkOf(this.#core, this.person));
  }

  /** The group's check answers `stale_line`, as for a contact whose line moved past what this phone bears out. */
  isStale: boolean = false;

  /** Whether this run of the app has read the account's own line: until it has, `ownLine` gives what the store kept, here nothing. */
  ownLineRead: boolean;
  /** How many times the group asked for the account's own line to be read. */
  ownLineReads = 0;

  constructor(
    core: SyloCrypto,
    server: GroupServer,
    person: Person,
    contacts: readonly Person[] = [],
    shelf = new MemoryShelf(),
    options: {
      readonly lineRead?: boolean;
      /** The talk secrets as another device holds them: a browser's, in its key page (./web-chats.ts), in place of the vault's records on this phone. */
      readonly secrets?: TalkSecrets;
    } = {},
  ) {
    this.#core = core;
    this.ownLineRead = options.lineRead ?? true;
    const checks: GroupCore = {
      chatCardGood: (input) => core.chatCardGood(input),
      chatRun: (input) => core.chatRun(input),
      checkChatKeySet: (input) => core.checkChatKeySet(input),
      decodeObject: (type, data) => core.decodeObject(type, data),
      verifyChatRemoval: (input) => core.verifyChatRemoval(input),
      decodeCbor: (data, limit) => core.decodeCbor(data, limit),
      verifyPerson: (input) => core.verifyPerson(input),
      verifyGroupLog: (input) => (this.isStale ? { ok: false, code: "stale_line" } : core.verifyGroupLog(input)),
    };
    this.person = person;
    this.talks = [groupTalkOf(core, person)];
    this.shelf = shelf;
    this.kept = storeOn(shelf);
    this.contacts = [...contacts];
    const target = { edgeOrigin: EDGE, fetch: server.fetch };
    const own = ownGroupCalls(target, async () => ({ account: () => person.account, requestProof: async () => new Uint8Array(3) }));
    const place = this.kept.groupPlace(server.chat);
    const isMaking = (): boolean => (place.head()?.log ?? null) === null && place.steps()[0]?.kind === "make";
    const pinsOf = (account: Uint8Array) =>
      this.contacts.filter((each) => sameBytes(each.account, account)).map((each) => each.known(undefined, !this.unwalked.has(b64u(each.account))));
    const lines = new KnownLines({
      core,
      chain: chainOf(person),
      kept: this.kept,
      read: async (account) => [person, ...this.contacts].find((each) => sameBytes(each.account, account))?.line.map(({ bytes }) => bytes),
      pins: async (account) => pinsOf(account),
    });
    const secrets =
      options.secrets ??
      new TalkSecrets({
        records: async () => this.talks.map((_, at) => ({ id: `talk-${at}`, version: 1, envelope: new Uint8Array() })),
        openTalk: async ({ id }) => this.talks[Number(id.slice("talk-".length))],
      });
    this.group = new OpenGroup({
      core: checks,
      chat: server.chat,
      me: person.account,
      place,
      kept: this.kept,
      calls: chatCalls(target, server.chat),
      group: groupCalls(target, server.chat),
      passes: new ChatPasses(server.chat, () => own.pass(server.chat, isMaking())),
      secrets,
      // the account's own line as this run of the app last read it (readOwnLine), as the app's are given: after a lock-out it ends before the handoff until read
      lines: async (accounts) => {
        const ownLine = chainOf(person).bornOut(lines.ownLine);
        return ownLine === undefined ? undefined : [ownLine, ...accounts.flatMap((account) => pinsOf(account))];
      },
      ownLine: () => (this.ownLineRead ? person.line.map(({ bytes }) => bytes) : []),
      readOwnLine: async (again) => {
        this.ownLineReads += 1;
        this.ownLineRead = true;
        if (again === true || !lines.isOwnRead) {
          await lines.readOwn();
        }
      },
      ownCard: async () => ({ card: person.card.bytes, keys: this.talk.keys }),
      contact: async (account) => {
        // the newest pin of the contact
        const contact = this.contacts.findLast((each) => sameBytes(each.account, account));
        return contact === undefined
          ? "none"
          : { first: contact.line[0]?.id ?? nothing(), line: contact.line.map(({ bytes }) => bytes), card: contact.card.bytes };
      },
      open: server.open,
      presence: this.presence,
      row: () => undefined,
      onRead: (seq) => this.reads.push(seq),
      onClosed: () => undefined,
      blocked: () => this.blocked,
      readLines: async (accounts) => {
        this.linesRead.push(...accounts.map(b64u));
      },
      isContact: async (account) => pinsOf(account).length > 0,
    });
  }
}

export { Person };

/** One person's groups on their phone (./groups.ts), at `server`, with their contacts and whom they blocked. */
export function groupsOf(
  core: SyloCrypto,
  server: GroupServer,
  person: Person,
  contacts: readonly Person[],
  blocked: ReadonlySet<string> = new Set(),
): { readonly groups: PhoneGroups; readonly kept: KeptChats; readonly talk: GroupTalk; readonly nextCardAfterLockOut: () => void } {
  // the talk records the vault holds, the newest last: a lock-out's first card adds one (`nextCardAfterLockOut`)
  const talks = [groupTalkOf(core, person)];
  const talk = talks[0] as GroupTalk;
  const kept = storeOn(new MemoryShelf());
  const target = { edgeOrigin: EDGE, fetch: server.fetch };
  const pinsOf = (account: Uint8Array) => contacts.filter((each) => sameBytes(each.account, account)).map((each) => each.known());
  const groups = new PhoneGroups({
    core,
    me: person.account,
    target,
    own: ownGroupCalls(target, async () => ({ account: () => person.account, requestProof: async () => new Uint8Array(3) })),
    kept,
    secrets: new TalkSecrets({
      records: async () => talks.map((_, at) => ({ id: `talk-${at}`, version: 1, envelope: new Uint8Array() })),
      openTalk: async ({ id }) => talks[Number(id.slice("talk-".length))],
    }),
    open: server.open,
    presence: new Presence(),
    lines: async (accounts) => {
      const own = chainOf(person).bornOut(person.line.map(({ bytes }) => bytes));
      return own === undefined ? undefined : [own, ...accounts.flatMap((account) => pinsOf(account))];
    },
    ownLine: () => person.line.map(({ bytes }) => bytes),
    ownCard: async () => ({ card: person.card.bytes, keys: (talks.at(-1) as GroupTalk).keys }),
    contact: async (account) => {
      const contact = contacts.find((each) => sameBytes(each.account, account));
      return contact === undefined
        ? "none"
        : { first: contact.line[0]?.id ?? nothing(), line: contact.line.map(({ bytes }) => bytes), card: contact.card.bytes };
    },
    isContact: async (account) => pinsOf(account).length > 0,
    blocked: () => blocked,
    onClosed: () => undefined,
  });
  return { groups, kept, talk, nextCardAfterLockOut: () => talks.push(groupTalkOf(core, person)) };
}
