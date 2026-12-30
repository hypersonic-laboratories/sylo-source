// A chat between two people through the package's API (crypto objects spec, rules 374 and 377 to 382), in whichever runtime imports this: what
// the module checks with no key, over the spec's vectors, and what each call of a phone's talk handle is given and gives back.

import { parseVectorFile, type VectorCase, VectorFields, type VectorValue } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import {
  type ChatCard,
  type ChatLine,
  type ChatLog,
  type ChatPerson,
  type CompiledModule,
  type KnownLine,
  type Result,
  SyloCrypto,
  SyloCryptoError,
} from "../../ts/index.ts";
import type { TapeMap, TapeValue } from "../../ts/tape.ts";
import { account, ok, phone, T0 } from "./talk.ts";

/** A value of a vector as this package gives it: a plain object, with bytes as bytes. */
function plain(value: VectorValue): TapeValue {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  if (value === null || typeof value !== "object" || value instanceof Uint8Array) {
    return value;
  }
  return value.map(plain);
}

/** A case's inputs as a call of the package takes them: the vector's own names, which its form promises. */
function inputs<T>(vector: VectorCase): T {
  return plain(vector.inputs) as T;
}

function answer(vector: VectorCase): TapeMap {
  if (!("expected" in vector)) {
    throw new Error(`${vector.id} is refused`);
  }
  return plain(vector.expected) as TapeMap;
}

type Known = Omit<KnownLine, "statement"> & Partial<Pick<KnownLine, "statement">>;
type VectorLine = { readonly ids: Uint8Array; readonly held?: number; readonly cards: readonly ChatCard[] };
type VectorLog = Omit<ChatLog, "accounts"> & { readonly accounts: readonly (Omit<ChatPerson, "lines"> & { readonly lines: readonly VectorLine[] })[] };
type Entries = Omit<Parameters<SyloCrypto["verifyChatEntries"]>[0], "from" | "first"> & { readonly from?: VectorLog; readonly first?: readonly Known[] };

/** The lines a case's reader knows. A vector leaves out what a caller here says it lacks. */
function known(first: readonly Known[] = []): KnownLine[] {
  return first.map((line) => ({ ...line, statement: line.statement ?? null }));
}

function plainLog(vector: VectorCase): VectorLog {
  return answer(vector) as unknown as VectorLog;
}

/** A vector's log as this package gives it: the cards of a line nobody vouched for have a name of their own. */
function kept(log: VectorLog): ChatLog {
  const line = ({ ids, held, cards }: VectorLine): ChatLine => (held === undefined ? { ids, held: null, unvouched: cards } : { ids, held, cards });
  return { ...log, accounts: log.accounts.map((person) => ({ ...person, lines: person.lines.map(line) })) };
}

export function defineChatTests(runtime: string, load: () => Promise<CompiledModule>, vectors: string): void {
  const cases = parseVectorFile(vectors, "crypto-objects-talk", 1).cases;
  const named = (id: string): VectorCase => {
    const found = cases.find((vector) => vector.id === id);
    if (found === undefined) {
      throw new Error(`the talk vectors have no ${id}`);
    }
    return found;
  };
  const module = async (): Promise<SyloCrypto> => SyloCrypto.instantiate(await load(), { environment: "production" });

  describe(`a chat between two people in ${runtime}`, () => {
    test("a chat has one name for its two people and one running hash after each message", async () => {
      const crypto = await module();
      for (const id of ["direct-chat", "direct-chat-swapped"]) {
        const { a, b } = inputs<{ a: Uint8Array; b: Uint8Array }>(named(id));
        expect(crypto.directChat(a, b), id).toEqual({ ok: true, ...answer(named(id)) });
        expect(crypto.directChat(a, a)).toEqual({ ok: false, code: "wrong_account" });
      }
      for (const id of ["chat-run-1", "chat-run-2", "chat-run-other-chat"]) {
        expect(crypto.chatRun(inputs(named(id))), id).toEqual({ ok: true, ...answer(named(id)) });
      }
    });

    test("a log is checked from its first entry or on from an earlier check, and a refusal gives no log", async () => {
      const crypto = await module();
      const check = (id: string): Result<{ readonly log: ChatLog }> => {
        const { from, first, ...rest } = inputs<Entries>(named(id));
        return crypto.verifyChatEntries({ ...rest, from: from === undefined ? null : kept(from), first: known(first) });
      };
      const passing = [
        "opened",
        "no-first",
        "own-after-brought",
        "newer-brought",
        "rotated",
        "run",
        "starts-over",
        "starts-over-whole",
        "starts-over-card-taken",
      ];
      for (const id of [...passing, "made-up", "made-up-later", "made-up-between", "held-at", "held-above-led", "pin-moves", "ended-forked"]) {
        expect(check(`verify-card-entries-${id}`), id).toEqual({ ok: true, log: kept(plainLog(named(`verify-card-entries-${id}`))) });
      }
      // Of the made-up log only the true line has cards to read without looking.
      const lines = ok(check("verify-card-entries-made-up")).log.accounts.flatMap((person) => person.lines);
      expect(lines.map((line) => (line.held === null ? "cards" in line : line.held)).sort()).toEqual([0, false, false]);
      for (const [id, code] of [
        ["first-other", "contact_mismatch"],
        ["other-chat", "wrong_chat"],
        ["left-out", "entry_broken"],
        ["rotated-old-card", "stale_card"],
        ["signer-card", "unknown_key"],
        ["signed-by-other", "bad_signature"],
        ["held-above", "stale_line"],
        ["held-led-elsewhere", "line_broken"],
        ["fork", "contact_mismatch"],
        ["fork-pin-moves", "contact_mismatch"],
      ] as const) {
        expect(check(`verify-card-entries-${id}`), id).toEqual({ ok: false, code });
      }
      // What a caller lacks it says: an earlier check or a statement it forgot would pass for one it never had.
      const { chat, entries, first = [] } = inputs<Entries>(named("verify-card-entries-opened"));
      const forgot = { chat, entries, first: [] } as unknown as Parameters<SyloCrypto["verifyChatEntries"]>[0];
      expect(() => crypto.verifyChatEntries(forgot)).toThrow(SyloCryptoError);
      expect(() => crypto.verifyChatEntries({ chat, entries, from: null, first: first as readonly KnownLine[] })).toThrow(SyloCryptoError);
    });

    test("a key set, a removal and a reported message are checked with their maker's card and no secret", async () => {
      const crypto = await module();
      for (const id of ["check-key-set-good", "check-key-set-box"]) {
        expect(crypto.checkChatKeySet(inputs(named(id))), id).toEqual({ ok: true, set: answer(named(id)) });
      }
      for (const [id, code] of [
        ["other-chat", "wrong_chat"],
        ["other-epoch", "wrong_chat"],
        ["other-signer", "unknown_key"],
        ["signature-changed", "bad_signature"],
      ] as const) {
        expect(crypto.checkChatKeySet(inputs(named(`check-key-set-${id}`))), id).toEqual({ ok: false, code });
      }

      const [taken, stranger] = [named("verify-removal-own"), named("verify-removal-other-person")];
      expect(crypto.verifyChatRemoval(inputs(taken))).toEqual({ ok: true, ...answer(taken) });
      expect(crypto.verifyChatRemoval(inputs(stranger))).toEqual({ ok: false, code: "wrong_account" });

      const report = inputs<{ message: Uint8Array; card: Uint8Array }>(named("check-chat-message-good"));
      expect(crypto.checkChatMessage({ ...report, identity: null })).toEqual({
        ok: true,
        message: answer(named("check-chat-message-good")),
        cardSigned: null,
      });
      for (const [id, cardSigned] of [
        ["check-chat-message-identity", true],
        ["check-chat-message-identity-other", false],
      ] as const) {
        expect(crypto.checkChatMessage(inputs(named(id))), id).toMatchObject({ ok: true, cardSigned });
      }
      expect(crypto.checkChatMessage({ ...inputs(named("check-chat-message-changed")), identity: null })).toEqual({ ok: false, code: "bad_signature" });
      const forgot = report as Parameters<SyloCrypto["checkChatMessage"]>[0];
      expect(() => crypto.checkChatMessage(forgot)).toThrow(SyloCryptoError);
    });

    test("a phone signs and seals with its talk keys under the newest card it names, and is given no secret", async () => {
      const [id, prev, hash, envelope, card, other] = [16, 32, 32, 40, 24, 25].map((length, fill) => new Uint8Array(length).fill(fill + 1)) as [
        Uint8Array,
        Uint8Array,
        Uint8Array,
        Uint8Array,
        Uint8Array,
        Uint8Array,
      ];
      const keys = { rotations: 0, n: 1, pk: prev, spk: prev, apk: prev };
      const message = answer(named("check-chat-message-good"));
      const answers = new Map<string, TapeMap>([
        ["device.open_talk", { ...keys, handle: 900 }],
        ["talk.open_key_set", {}],
        ["talk.make_key_set", { set: envelope }],
        ["talk.seal_message", { id, envelope, hash }],
        ["talk.open_message", { message, signed: other, hash }],
        ["talk.make_removal", { removal: envelope }],
        ["talk.make_entries", { entries: [envelope, other] }],
        ["talk.make_alert", { alert: envelope }],
        ["talk.make_group_alert", { body: envelope, parts: [{ account: hash, part: other }] }],
        ["talk.seal_alert_keys", { sealed: envelope }],
        ["talk.make_group", { entries: [envelope], set: envelope, salt: id, meSalt: id }],
        ["talk.make_member_entry", { entry: envelope, salt: null }],
        ["talk.open_invite", { name: "Book club", salt: id, n: 2 }],
        ["talk.open_group_name", { name: "Book club", salt: id, n: 2, people: [{ account: hash, name: "Ben", salt: id, n: 5 }] }],
        ["talk.open_member_name", { name: "Ben", salt: id }],
        ["chat.card_good", {}],
        ["drop", {}],
      ]);
      const { crypto, asked } = phone(await load(), answers);
      const { device, chain } = await account(crypto);
      const { talk } = ok(device.openTalk({ chain, id: "aaaaaaaaaaaaaaaaaaaaaa", version: 1, seen: null, envelope }));
      const { chat } = message as { chat: string };
      const [log, seen, newest] = [
        { n: 2, id: prev },
        { seq: 4, run: hash },
        { chain, newest: card },
      ];
      asked.length = 0;

      expect(talk.openKeySet({ chat, epoch: 1, set: envelope, card: other })).toEqual({ ok: true });
      expect(talk.makeKeySet({ ...newest, chat, epoch: 2, others: [other], log, at: T0 })).toEqual({ ok: true, set: envelope });
      const words = { ...newest, chat, epoch: 2, count: 3, prev, words: "See you at 7?", seen, log, at: T0 };
      expect(talk.sealMessage({ ...words, id: null })).toEqual({ ok: true, id, envelope, hash });
      expect(talk.sealMessage({ ...words, id, reply: id }).ok).toBe(true);
      const reading = { chat, epoch: 2, from: hash, id, envelope, card: other };
      expect(talk.openMessage(reading)).toEqual({ ok: true, message, signed: other, hash });
      expect(talk.makeRemoval({ ...newest, chat, id, at: T0 })).toEqual({ ok: true, removal: envelope });
      const entry = { ...newest, chat, log, line: [envelope], cut: seen, at: T0 };
      expect(talk.makeCardEntries({ ...entry, brings: null, other: hash })).toEqual({ ok: true, entries: [envelope, other] });
      expect(talk.makeCardEntries({ ...entry, brings: other }).ok).toBe(true);
      expect(talk.makeAlert({ ...newest, chat, id, words: "K", to: other, at: T0 })).toEqual({ ok: true, alert: envelope });
      const person = { account: hash, identity: prev, rotations: 0, n: 4, name: "Ana Ruiz" };
      const contact = { ...person, label: "friends" };
      expect(talk.sealAlertKeys({ ...newest, alertPk: other, people: [contact] })).toEqual({ ok: true, sealed: envelope });
      // A group's calls (crypto objects rules 384 to 388).
      const group = `g.${"A".repeat(22)}`;
      const made = { ok: true, entries: [envelope], set: envelope, salt: id, meSalt: id };
      expect(talk.makeGroup({ ...newest, chat: group, line: [envelope], name: "Book club", me: "Ana", at: T0 })).toEqual(made);
      const inviting = { ...newest, chat: group, log, kind: "invite" as const, of: hash, epoch: 1, first: prev, card: other, at: T0 };
      expect(talk.makeMemberEntry({ ...inviting, group: { name: "Book club", salt: id, n: 2 } })).toEqual({ ok: true, entry: envelope, salt: null });
      const nameHash = { n: 2, hash: prev };
      expect(talk.openInvite({ chat: group, invite: 3, box: envelope, named: nameHash })).toEqual({ ok: true, name: "Book club", salt: id, n: 2 });
      const people = [{ account: hash, name: { n: 5, hash: prev } }];
      const names = { name: "Book club", salt: id, n: 2, people: [{ account: hash, name: "Ben", salt: id, n: 5 }] };
      expect(talk.openGroupName({ chat: group, epoch: 2, set: envelope, card: other, named: nameHash, people })).toEqual({ ok: true, ...names });
      const own = { chat: group, account: hash, n: 5, sealed: envelope, me: prev, epoch: 1, invite: 3 };
      expect(talk.openMemberName(own)).toEqual({ ok: true, name: "Ben", salt: id });
      const alerting = { ...newest, chat: group, id, words: "Tuesday?", to: [other], at: T0 };
      expect(talk.makeGroupAlert(alerting)).toEqual({ ok: true, body: envelope, parts: [{ account: hash, part: other }] });

      const chainHandle = expect.any(Number);
      const signs = { handle: 900, chain: chainHandle, newest: card };
      const sealed = { ...signs, chat, epoch: 2, count: 3, prev, words: "See you at 7?", seen, log, at: T0 };
      const put = { ...signs, chat, log, line: [envelope], cut: seen, at: T0 };
      expect(asked).toEqual([
        ["talk.open_key_set", { handle: 900, chat, epoch: 1, set: envelope, card: other, checks: [] }],
        ["talk.make_key_set", { ...signs, chat, epoch: 2, others: [other], log, at: T0, group: null }],
        ["talk.seal_message", { ...sealed, id: null, reply: null, mentions: [] }],
        ["talk.seal_message", { ...sealed, id, reply: id, mentions: [] }],
        ["talk.open_message", { handle: 900, ...reading }],
        ["talk.make_removal", { ...signs, chat, id, at: T0 }],
        ["talk.make_entries", { ...put, brings: null, other: hash }],
        ["talk.make_entries", { ...put, brings: other, other: null }],
        ["talk.make_alert", { ...signs, chat, id, words: "K", to: other, at: T0 }],
        // what the item has of a person, and nothing else the caller keeps of them
        ["talk.seal_alert_keys", { ...signs, alertPk: other, people: [person], groups: [] }],
        ["talk.make_group", { ...signs, chat: group, line: [envelope], name: "Book club", me: "Ana", at: T0 }],
        [
          "talk.make_member_entry",
          {
            ...signs,
            chat: group,
            log,
            kind: "invite",
            of: hash,
            epoch: 1,
            first: prev,
            card: other,
            group: { name: "Book club", salt: id, n: 2 },
            me: null,
            invite: null,
            at: T0,
          },
        ],
        ["talk.open_invite", { handle: 900, chat: group, invite: 3, box: envelope, named: { n: 2, named: prev } }],
        [
          "talk.open_group_name",
          { handle: 900, chat: group, epoch: 2, set: envelope, card: other, named: { n: 2, named: prev }, people: [{ account: hash, n: 5, me: prev }] },
        ],
        ["talk.open_member_name", { handle: 900, ...own }],
        ["talk.make_group_alert", { ...signs, chat: group, id, words: "Tuesday?", to: [other], at: T0 }],
      ]);

      // What a call must be told is never left to a default: a message signed again under a new id would be there twice.
      expect(() => talk.sealMessage(words as unknown as Parameters<typeof talk.sealMessage>[0])).toThrow(SyloCryptoError);
      expect(() => talk.makeCardEntries(entry as unknown as Parameters<typeof talk.makeCardEntries>[0])).toThrow(SyloCryptoError);
      const stranger = (await account(phone(await load(), answers).crypto)).chain;
      expect(() => talk.makeRemoval({ chain: stranger, newest: card, chat, id, at: T0 })).toThrow(SyloCryptoError);

      type Asks = TapeMap & {
        log: VectorLog;
        first?: Known[];
        account: Uint8Array;
        rotations: number;
        n: number;
        seq: number;
        run: Uint8Array;
        after: Uint8Array[];
      };
      for (const name of ["card-good-fork-unseen", "card-good-made-up-true"]) {
        const given = inputs<Asks>(named(name));
        const under = { account: given.account, rotations: Number(given.rotations), n: Number(given.n) };
        const place = { seq: Number(given.seq), run: given.run };
        const first = known(given.first);
        asked.length = 0;
        expect(crypto.chatCardGood({ log: kept(given.log), first, card: under, message: place, after: given.after }), name).toEqual({ ok: true });
        // The log goes back to the core as it came, the lines nobody vouched for too.
        expect(asked, name).toEqual([["chat.card_good", { ...given, first: first.map((line) => ({ ...line, line: [] })) }]]);
      }

      asked.length = 0;
      talk.drop();
      expect(asked).toEqual([["drop", { handle: 900, kind: "talk" }]]);
      expect(() => talk.openMessage(reading)).toThrow(SyloCryptoError);
    });

    test("a phone's notification code opens an alert with one request for each, used up whatever comes of it", async () => {
      const [sealed, point, shared, alert, from, id] = [40, 65, 32, 2304, 32, 16].map((length, fill) => new Uint8Array(length).fill(fill + 1)) as [
        Uint8Array,
        Uint8Array,
        Uint8Array,
        Uint8Array,
        Uint8Array,
        Uint8Array,
      ];
      const said = { name: "Ana Ruiz", words: "See you at 7?", from, chat: `d.${"A".repeat(43)}`, id, at: T0 };
      const answers = new Map<string, TapeMap>([
        ["alert.request", { handle: 900, point }],
        ["alert.open", said],
      ]);
      const { crypto, asked } = phone(await load(), answers);
      asked.length = 0;
      const { request, ...rest } = ok(crypto.requestAlert(sealed));
      expect(rest).toEqual({ ok: true, point });
      const opening = { request, sealed, shared, alert, now: T0 + 1 };
      expect(crypto.openAlert(opening)).toEqual({ ok: true, ...said });
      expect(asked).toEqual([
        ["alert.request", { sealed }],
        ["alert.open", { ...opening, request: 900 }],
      ]);
      expect(() => crypto.openAlert(opening)).toThrow(SyloCryptoError);
      expect(asked).toHaveLength(2);
    });
  });
}
