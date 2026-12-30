// For tests only: a browser's key page as the app's page meets it over `postMessage` (client protocol rule 1176; the real one is apps/keys/src/page/chats.ts).
// It holds the person's talk secret `t` in its talk handles, opens and makes with them, seals the store of chats under a key of its own, and answers each
// chat op with what it opened or made, as base64url, built member by member as the real page builds it. Every message that crosses, both ways, is kept as
// the text it would be on the wire, for what a test looks for in it.
import type { ChatMessage, GroupName, GroupNames } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { GroupTalk } from "./test-group.ts";
import type { TestTalk } from "./test-server.ts";
import { made, type Person } from "./test-world.ts";

/** A message as a window delivers it. */
interface Delivered {
  readonly data: unknown;
  readonly origin: string;
  readonly source: unknown;
}

type Plain = Readonly<Record<string, unknown>>;
type Talk = TestTalk & Partial<Pick<GroupTalk, "group">>;

const b64 = encodeBase64url;
const bytes = (value: unknown): Uint8Array => decodeBase64url(typeof value === "string" ? value : "") ?? new Uint8Array();
const at = (value: unknown, name: string): unknown => (typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined);
const log = (value: unknown) => ({ n: at(value, "n") as number, id: bytes(at(value, "id")) });
const run = (value: unknown) => ({ seq: at(value, "seq") as number, run: bytes(at(value, "run")) });
const named = (value: unknown) => ({ n: at(value, "n") as number, hash: bytes(at(value, "hash")) });
const VAULT = made("the key page's vault key", 32);
const SEALED = "sealed under vault ";

function wireMessage(message: ChatMessage): Plain {
  return {
    ...{ chat: message.chat, epoch: message.epoch, from: b64(message.from), card: { rotations: message.card.rotations, n: message.card.n } },
    ...{ id: b64(message.id), count: message.count, prev: b64(message.prev), words: message.words },
    ...(message.reply === undefined ? {} : { reply: b64(message.reply) }),
    ...{ seen: { seq: message.seen.seq, run: b64(message.seen.run) }, log: { n: message.log.n, id: b64(message.log.id) }, at: message.at },
    ...(message.mentions === undefined ? {} : { mentions: message.mentions.map(b64) }),
  };
}

const wireName = (name: GroupName): Plain => ({ name: name.name, salt: b64(name.salt), n: name.n });
const wireNames = (names: GroupNames): Plain => ({ ...wireName(names), people: names.people.map((one) => ({ ...wireName(one), account: b64(one.account) })) });

/** `plaintext` under the page's own key, for `slot` alone: what lies in the app's store is never the plaintext. */
function seal(slot: string, plaintext: Uint8Array): Uint8Array {
  const head = new TextEncoder().encode(`${SEALED}${slot}|`);
  return Uint8Array.from([...head, ...plaintext.map((byte, n) => byte ^ (VAULT[n % VAULT.length] ?? 0))]);
}

function open(slot: string, envelope: Uint8Array): Uint8Array | undefined {
  const head = new TextEncoder().encode(`${SEALED}${slot}|`);
  if (envelope.length < head.length || head.some((byte, n) => envelope[n] !== byte)) {
    return undefined;
  }
  return envelope.slice(head.length).map((byte, n) => byte ^ (VAULT[n % VAULT.length] ?? 0));
}

export class StandInKeyPage {
  readonly origin = "https://keys.example.com";
  readonly device = made("the browser's web device", 16);
  readonly person: Person;
  readonly talks: Talk[];
  /** Every message that crossed, both ways, as JSON. */
  readonly traffic: string[] = [];
  /** The ops asked, in order. */
  readonly ops: string[] = [];
  /** Each proof made for the app: the method and the target. */
  readonly proofs: string[] = [];
  state: "empty" | "locked" | "unlocked" = "unlocked";
  /** Whether it holds talk secrets: `no_chats` to every chat op otherwise. A test sets it. */
  holds: boolean = true;
  /** What it says to a chat op while it holds none: `no_chats`, or what an older or rolled-back page says, `bad_request` or `unsupported`. */
  refusal: string = "no_chats";
  /** What it answers a `talk_open` with in place of its own opens, as a page that misbehaves would: the list as it is posted. */
  answerOpens: ((items: readonly unknown[]) => readonly unknown[]) | undefined;
  /** It takes the chat ops and answers none of them. */
  isSilent = false;
  #listener: ((message: Delivered) => void) | undefined;
  readonly frame = { postMessage: (message: unknown) => void this.#take(message) };
  readonly hub = {
    listen: (handler: (message: Delivered) => void): (() => void) => {
      this.#listener = handler;
      return () => {
        this.#listener = undefined;
      };
    },
  };

  constructor(person: Person, talks: readonly Talk[]) {
    this.person = person;
    this.talks = [...talks];
  }

  /** Locks or unlocks, and says so as the page pushes its state. */
  goes(state: "locked" | "unlocked" | "empty"): void {
    this.state = state;
    this.#send({ v: 1, event: "state", state });
  }

  #send(data: Plain): void {
    this.traffic.push(JSON.stringify(data));
    this.#listener?.({ data, origin: this.origin, source: this.frame });
  }

  #take(message: unknown): void {
    this.traffic.push(JSON.stringify(message));
    const op = at(message, "op");
    const id = at(message, "id");
    this.ops.push(String(op));
    if (op !== "status" && this.isSilent) {
      return;
    }
    queueMicrotask(async () => {
      const answered = await this.#answer(String(op), message as Plain).catch(() => ({ code: "damaged" }));
      this.#send(
        "code" in answered
          ? { v: 1, id, ok: false, code: answered.code }
          : { v: 1, id, ok: true, result: { state: this.state, ...(this.state === "empty" ? {} : { device: b64(this.device) }), ...answered } },
      );
    });
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one answer to each op of the key page's list, as its own page answers them.
  async #answer(op: string, asked: Plain): Promise<Plain | { readonly code: string }> {
    if (op === "status") {
      return {};
    }
    if (this.state !== "unlocked") {
      return { code: this.state === "empty" ? "no_chats" : "locked" };
    }
    if (!this.holds) {
      return { code: this.refusal };
    }
    switch (op) {
      case "talk_numbers":
        return { chats: { numbers: this.talks.map(({ keys }) => ({ rotations: keys.rotations, n: keys.n, pk: b64(keys.pk), spk: b64(keys.spk) })) } };
      case "talk_open": {
        if (this.answerOpens !== undefined) {
          return { chats: { opened: this.answerOpens(asked.items as unknown[]) } };
        }
        const number = asked.talk;
        const talk = this.talks.find(({ keys }) => keys.rotations === at(number, "rotations") && keys.n === at(number, "n"));
        if (talk === undefined) {
          return { chats: { refused: "unknown_key" } };
        }
        const items = asked.items as unknown[];
        return { chats: { opened: await Promise.all(items.map((item) => this.#open(talk, item as Plain).catch(() => ({ ok: false, code: "refused" })))) } };
      }
      case "talk_make": {
        const talk = this.talks.at(-1) as Talk;
        const got = await this.#make(talk, bytes(asked.card), asked.make as Plain);
        return { chats: got.ok ? { made: got.made } : { refused: got.code } };
      }
      case "chats_seal":
        return { chats: { sealed: b64(seal(String(asked.slot), bytes(asked.plaintext))) } };
      case "chats_open": {
        const plaintext = open(String(asked.slot), bytes(asked.envelope));
        return { chats: plaintext === undefined ? { refused: "wrong_context" } : { plaintext: b64(plaintext) } };
      }
      case "chat_proof": {
        const target = String(asked.target);
        if (!target.startsWith(`/chats/${b64(this.person.account)}/`)) {
          return { code: "bad_request" };
        }
        this.proofs.push(`${String(asked.method)} ${target}`);
        return { chats: { proof: b64(new Uint8Array(3)) } };
      }
      default:
        return { code: "bad_request" };
    }
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one open of each kind of the key page's list, as its own reader has them.
  async #open(talk: Talk, item: Plain): Promise<Plain> {
    const refused = (code: string): Plain => ({ ok: false, code });
    const { chat, epoch } = item as { chat: string; epoch: number };
    switch (item.kind) {
      case "key_set": {
        const input = { chat, epoch, set: bytes(item.set), card: bytes(item.card) };
        const checks = item.checks as readonly Plain[] | undefined;
        const opened =
          checks === undefined || talk.group === undefined
            ? await talk.openKeySet(input)
            : await talk.group.openGroupKeySet({ ...input, checks: checks.map((each) => ({ epoch: each.epoch as number, check: bytes(each.check) })) });
        return opened.ok ? { ok: true, kind: "key_set" } : refused(opened.code);
      }
      case "message": {
        const opened = await talk.openMessage({
          ...{ chat, epoch, from: bytes(item.from), id: bytes(item.id), envelope: bytes(item.envelope), card: bytes(item.card) },
        });
        return opened.ok
          ? { ok: true, kind: "message", message: wireMessage(opened.message), signed: b64(opened.signed ?? new Uint8Array()), hash: b64(new Uint8Array(32)) }
          : refused(opened.code);
      }
      case "invite": {
        const opened = await talk.group?.openInvite({ chat, invite: item.invite as number, box: bytes(item.box), named: named(item.named) });
        return opened?.ok === true ? { ok: true, kind: "invite", ...wireName(opened) } : refused(opened?.code ?? "unsupported");
      }
      case "group_name": {
        const people = (item.people as readonly Plain[]).map((each) => ({ account: bytes(each.account), name: named(each.name) }));
        const opened = await talk.group?.openGroupName({ chat, epoch, set: bytes(item.set), card: bytes(item.card), named: named(item.named), people });
        return opened?.ok === true ? { ok: true, kind: "group_name", ...wireNames(opened) } : refused(opened?.code ?? "unsupported");
      }
      case "member_name": {
        const opened = await talk.group?.openMemberName({
          ...{ chat, account: bytes(item.account), n: item.n as number, sealed: bytes(item.sealed), me: bytes(item.me), epoch },
          ...(item.invite === undefined ? {} : { invite: item.invite as number }),
        });
        return opened?.ok === true ? { ok: true, kind: "member_name", name: opened.name, salt: b64(opened.salt) } : refused(opened?.code ?? "unsupported");
      }
      default:
        return refused("invalid_object");
    }
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one make of each kind of the key page's list, as its own reader has them.
  async #make(
    talk: Talk,
    newest: Uint8Array,
    make: Plain,
  ): Promise<{ readonly ok: true; readonly made: Plain } | { readonly ok: false; readonly code: string }> {
    const { chat, at: when } = make as { chat: string; at: number };
    const isGroup = chat.startsWith("g.");
    switch (make.kind) {
      case "key_set": {
        const input = { newest, chat, epoch: make.epoch as number, others: (make.others as string[]).map(bytes), log: log(make.log), at: when };
        const group = make.group as Plain | undefined;
        if (group !== undefined && talk.group !== undefined) {
          const names = group.names as Plain;
          const got = await talk.group.makeGroupKeySet({
            ...input,
            group: {
              out: (group.out as Plain[]).map((each) => ({ account: bytes(each.account), n: each.n as number, id: bytes(each.id) })),
              missed: (group.missed as Plain[]).map((each) => ({ account: bytes(each.account), epoch: each.epoch as number })),
              names: {
                ...{ name: names.name as string, salt: bytes(names.salt), n: names.n as number },
                people: (names.people as Plain[]).map((each) => ({
                  name: each.name as string,
                  salt: bytes(each.salt),
                  n: each.n as number,
                  account: bytes(each.account),
                })),
              },
            },
          });
          return got.ok ? { ok: true, made: { kind: "key_set", set: b64(got.set) } } : got;
        }
        const got = await talk.makeKeySet(input);
        return got.ok ? { ok: true, made: { kind: "key_set", set: b64(got.set) } } : got;
      }
      case "message": {
        const input = {
          ...{
            newest,
            chat,
            epoch: make.epoch as number,
            id: bytes(make.id),
            count: make.count as number,
            prev: bytes(make.prev),
            words: make.words as string,
          },
          ...(make.reply === undefined ? {} : { reply: bytes(make.reply) }),
          ...{ seen: run(make.seen), log: log(make.log), at: when },
        };
        const mentions = make.mentions === undefined ? undefined : (make.mentions as string[]).map(bytes);
        const got =
          isGroup && talk.group !== undefined
            ? await talk.group.sealGroupMessage({ ...input, ...(mentions === undefined ? {} : { mentions }) })
            : await talk.sealMessage(input);
        return got.ok ? { ok: true, made: { kind: "message", id: b64(got.id), envelope: b64(got.envelope), hash: b64(got.hash) } } : got;
      }
      case "removal": {
        const got = await talk.makeRemoval({ newest, chat, id: bytes(make.id), at: when });
        return got.ok ? { ok: true, made: { kind: "removal", removal: b64(got.removal) } } : got;
      }
      case "card_entries": {
        const got = await talk.makeCardEntries({
          ...{ newest, chat, log: log(make.log), brings: bytes(make.brings), line: (make.line as string[]).map(bytes), cut: run(make.cut), at: when },
        });
        return got.ok ? { ok: true, made: { kind: "card_entries", entries: got.entries.map(b64) } } : got;
      }
      case "alert": {
        const got = await talk.makeAlert({ newest, chat, id: bytes(make.id), words: make.words as string, to: bytes(make.to), at: when });
        return got.ok ? { ok: true, made: { kind: "alert", alert: b64(got.alert) } } : got;
      }
      case "group_alert": {
        const got = await talk.group?.makeGroupAlert({
          ...{ newest, chat, id: bytes(make.id), words: make.words as string, to: (make.to as string[]).map(bytes), at: when },
        });
        return got?.ok === true
          ? {
              ok: true,
              made: { kind: "group_alert", body: b64(got.body), parts: got.parts.map((each) => ({ account: b64(each.account), part: b64(each.part) })) },
            }
          : { ok: false, code: got?.code ?? "unsupported" };
      }
      default:
        return { ok: false, code: "invalid_object" };
    }
  }
}
