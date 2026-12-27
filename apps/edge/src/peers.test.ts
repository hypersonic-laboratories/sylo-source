// The desk of the route between two people's Sylos (./peers.ts), over a real object's storage and the real crypto core, with the backend and the route to the
// other Sylo stood in for: the sender's refusals in rule 42's order, a `stale_key` answered with a newer card, the connection's own rate, what a rotation of the
// account's own does to the pins and to everything else, and the hard bounds of what is kept (the people spec, rules 35 and 40 to 45). ./two-people.test.ts runs the same
// desk inside two real Sylos. Lab is one switch of the host here, read by the reach of the day alone.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { PeerResultFrame } from "@sylo/protocol/client/frames";
import type { PeersReason } from "@sylo/protocol/client/requests";
import { parseVectorFile } from "@sylo/vectors/vectors";
import { describe, expect, it, vi } from "vitest";
import rotate from "../../../docs/specs/crypto-objects-rotate/v1.vectors.json?raw";
import type { PeerAnswer } from "./peer-store.ts";
import { makePeerTables, PeersDesk, type PeersHost } from "./peers.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { cardNaming, noLists, PeerPerson, testBuild } from "./test-peers.ts";

const b64 = encodeBase64url;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

interface Rig {
  readonly desk: PeersDesk;
  readonly keys: SyloKeys;
  readonly storage: DurableObjectStorage;
  readonly clock: { now: number };
  /** What the backend answers of the account's own, and of each contact; a test changes them as it goes. */
  readonly self: {
    restricted: boolean;
    termsOk: boolean;
    card?: Uint8Array;
    testPeers: string[];
    blocks: string[];
    down: boolean;
    asked: number;
    wait?: Promise<void>;
  };
  /** A contact's record can't be read, or is answered only once this resolves. */
  readonly record: { down: boolean; asked: number; wait?: Promise<void> };
  readonly records: Map<string, { line: readonly Uint8Array[]; card?: Uint8Array }>;
  /** The route answers only once this resolves. */
  readonly route: { wait?: Promise<void> };
  /** Each call of the route, and what the other Sylo answers next. */
  readonly calls: { readonly to: string; readonly envelope: Uint8Array }[];
  readonly answers: PeerAnswer[];
  readonly told: string[];
  rekeys: number;
  /** How many times the devices were told the lists' frame again (`changed`). */
  changes: number;
  /** For each new item taken, whether it asks for an alert. */
  readonly alerts: boolean[];
}

/** A desk in a fresh object's storage, holding `account`'s keys, with a backend and a route a test answers by hand. */
async function rigged<T>(account: Uint8Array, heads: readonly Uint8Array[], run: (rig: Rig) => Promise<T>): Promise<T> {
  const stub = syloStub(env, `${b64(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  return runInDurableObject(stub, async (_instance, state) => {
    const clock = { now: Date.now() };
    const keys = new SyloKeys(cryptoModule, "local", account, state.storage, () => clock.now);
    const rig: Rig = {
      desk: undefined as unknown as PeersDesk,
      keys,
      storage: state.storage,
      clock,
      self: { restricted: false, termsOk: true, testPeers: [], blocks: [], down: false, asked: 0 },
      record: { down: false, asked: 0 },
      records: new Map(),
      route: {},
      calls: [],
      answers: [],
      told: [],
      rekeys: 0,
      changes: 0,
      alerts: [],
    };
    const host: PeersHost = {
      storage: state.storage,
      keys,
      backend: {
        peopleSelf: async () => {
          rig.self.asked += 1;
          // The answer is the backend's as of the moment it was asked, however late it lands.
          const { restricted, termsOk, card, testPeers } = rig.self;
          const blocks = [...rig.self.blocks];
          await rig.self.wait;
          if (rig.self.down) {
            return { ok: false, status: 503, code: "unavailable" };
          }
          return {
            ok: true,
            body: {
              blocks,
              restricted,
              terms_ok: termsOk,
              ...(card === undefined ? {} : { card: b64(card) }),
              ...(testPeers.length === 0 ? {} : { test_peers: testPeers }),
            },
          };
        },
        person: async (contact, n) => {
          rig.record.asked += 1;
          await rig.record.wait;
          if (rig.record.down) {
            return { ok: false, status: 503, code: "unavailable" };
          }
          const record = rig.records.get(b64(contact));
          const [first] = record?.line ?? [];
          if (record === undefined || first === undefined) {
            return { ok: false, status: 404, code: "person_unknown" };
          }
          return {
            ok: true,
            body: {
              account: b64(contact),
              first: b64(first),
              line: record.line.slice(n).map(b64),
              ...(record.card === undefined ? {} : { card: b64(record.card), at: 1 }),
            },
          };
        },
      },
      route: {
        put: async (_from, to, envelope) => {
          rig.calls.push({ to: b64(to), envelope });
          await rig.route.wait;
          return rig.answers.shift() ?? { answer: "held" };
        },
      },
      heads: () => async (from) => heads.slice(from),
      refusesRoute: () => false,
      now: () => clock.now,
      log: () => undefined,
      waiting: () => undefined,
      wake: () => undefined,
      rekey: () => {
        rig.rekeys += 1;
      },
      tellCards: () => undefined,
      lists: noLists,
      newestSeq: async () => 0,
      sent: () => undefined,
      owesRecords: () => false,
      changed: () => {
        rig.changes += 1;
      },
      came: (item) => {
        rig.told.push(item.id);
      },
      alert: (due) => void rig.alerts.push(due),
    };
    (rig as { desk: PeersDesk }).desk = new PeersDesk(host);
    await keys.loadChain(host.heads());
    return run(rig);
  });
}

/** Keys released to the rig, as a full device's intent releases them. */
async function open(rig: Rig, who: PeerPerson, frame: { readonly intent: string; readonly sealedKeys: string }, reason?: PeersReason): Promise<void> {
  const opened = await rig.keys.openSession(
    decodeBase64url(frame.intent) ?? new Uint8Array(),
    decodeBase64url(frame.sealedKeys) ?? new Uint8Array(),
    async () => who.person.heads,
    [],
    reason,
  );
  if (!opened.ok) {
    throw new Error(`the intent was refused: ${opened.code}`);
  }
}

const sessionKeys = (rig: Rig, who: PeerPerson): Promise<void> =>
  open(rig, who, who.person.session(rig.keys.activationKey, { nbf: rig.clock.now - 1000, exp: rig.clock.now + HOUR - 1000 }));

/**
 * A `peers` secret released, to open unless the device says why, as an older device's is. The session's keys come first where none are held, as they do on a
 * device: a pass runs only while `core` is held (rule 43).
 */
async function release(rig: Rig, who: PeerPerson, epoch?: number, reason?: PeersReason): Promise<void> {
  if (!rig.keys.holds("core")) {
    await sessionKeys(rig, who);
  }
  await open(rig, who, who.peersIntent(rig.keys.activationKey, epoch, rig.clock.now), reason);
}

let asks = 0;
async function send(rig: Rig, to: PeerPerson, full = true, connection: object = rig): Promise<PeerResultFrame> {
  asks += 1;
  return rig.desk.send({ type: "peer_send", requestId: `rq-${asks}`, kind: "hello", to: to.id }, { key: connection, full });
}

/** `who` pins `contact`, whose record the backend serves from now on. */
async function pinned(rig: Rig, who: PeerPerson, contact: PeerPerson): Promise<void> {
  rig.records.set(contact.id, { line: contact.line, card: contact.card() });
  const pin = who.pinFor(contact, contact.card());
  expect(await rig.desk.set({ type: "contacts_set", requestId: "pin", list: "contacts", op: "add", account: contact.id, pin: b64(pin) })).toMatchObject({
    ok: true,
  });
}

describe.skipIf(testBuild() === undefined)("the sender's side", { timeout: 120_000 }, () => {
  it("refuses its own send with the first that applies: its standing, the contact, its own keys, the receiver's card", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      // A web device holds no `peers` key: it is told so before anything is read.
      expect(await send(rig, ben, false)).toMatchObject({ result: "full_device_required" });
      expect(rig.desk.items(false)).toEqual({ type: "peer_items", code: "full_device_required" });
      expect(rig.self.asked).toBe(0);
      // Its standing can't be read and none was ever read: unknown, which sends nothing.
      rig.self.down = true;
      expect(await send(rig, ben)).toMatchObject({ result: "standing_unknown" });
      rig.self.down = false;
      rig.clock.now += MINUTE;
      rig.self.restricted = true;
      expect(await send(rig, ben)).toMatchObject({ result: "restricted" });
      // Read once for this activation, and then at most once in ten minutes: the restriction lifted at the backend is seen at the next read.
      rig.self.restricted = false;
      rig.self.termsOk = false;
      expect(await send(rig, ben)).toMatchObject({ result: "restricted" });
      expect(rig.self.asked).toBe(2);
      rig.clock.now += 10 * MINUTE + 1;
      expect(await send(rig, ben)).toMatchObject({ result: "terms_required" });
      rig.self.termsOk = true;
      rig.clock.now += 10 * MINUTE + 1;
      expect(await send(rig, ben)).toMatchObject({ result: "no_contact" });
      // A standing read more than ten minutes ago that can't be read again counts as unknown.
      rig.self.down = true;
      rig.clock.now += 10 * MINUTE + 1;
      expect(await send(rig, ben)).toMatchObject({ result: "standing_unknown" });
      rig.self.down = false;
      rig.clock.now += MINUTE;

      await pinned(rig, ana, ben);
      // No card of its own yet, then a card and no secret of its epoch: `no_keys` either way, and the devices are asked for a sub-intent.
      expect(await send(rig, ben)).toMatchObject({ result: "no_keys" });
      rig.self.card = ana.card();
      rig.clock.now += 10 * MINUTE + 1;
      expect(await send(rig, ben)).toMatchObject({ result: "no_keys" });
      // Only the second asked the devices for a secret: with no card of its own a secret would change nothing.
      expect(rig.rekeys).toBe(1);
      // With the secret, and no card of the receiver's in its record: `no_card`. The secret went with the send.
      rig.records.set(ben.id, { line: ben.line });
      await release(rig, ana);
      expect(await send(rig, ben)).toMatchObject({ result: "no_card" });
      expect(rig.keys.peersHeld()).toBeUndefined();
      expect(rig.calls).toEqual([]);
    });
  });

  it("seals to a newer card a stale_key answer carries and sends once more, and ends as waiting, moved or sent by what the route says", async () => {
    const [ana, ben, cat] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      rig.self.card = ana.card();
      await pinned(rig, ana, ben);
      const older = ben.card();
      const newer = ben.turn();
      const kidOf = (envelope: Uint8Array): string => b64(rig.keys.envelopeHeader(envelope)?.kid ?? new Uint8Array());
      const idOf = (envelope: Uint8Array): string => b64(rig.keys.envelopeHeader(envelope)?.ctx.id as Uint8Array);

      // The receiver's Sylo no longer takes the key the item was sealed to, and hands its newest card: the same item again, to that card.
      rig.answers.push({ answer: "stale_key", card: newer }, { answer: "held" });
      await release(rig, ana);
      const sent = await send(rig, ben);
      expect(sent).toMatchObject({ result: "sent" });
      expect(rig.calls).toHaveLength(2);
      const [first, second] = [rig.calls[0]?.envelope ?? new Uint8Array(), rig.calls[1]?.envelope ?? new Uint8Array()];
      expect(idOf(first)).toBe(sent.id);
      expect(idOf(second)).toBe(sent.id);
      expect(kidOf(second)).not.toBe(kidOf(first));
      expect(older).not.toEqual(newer);
      // One new item, two calls of the route: each has its own count of the day.
      expect(rig.storage.kv.get("peers.reach")).toMatchObject({ items: 1, calls: 2 });

      // A second stale_key ends the send as waiting, and so does one with nothing newer to seal to; `busy` too.
      rig.clock.now += MINUTE + 1;
      rig.answers.push({ answer: "stale_key", card: newer });
      await release(rig, ana);
      expect(await send(rig, ben)).toMatchObject({ result: "waiting" });
      rig.answers.push({ answer: "busy" });
      await release(rig, ana);
      expect(await send(rig, ben)).toMatchObject({ result: "waiting" });
      rig.answers.push({ answer: "gone" });
      await release(rig, ana);
      expect(await send(rig, ben)).toEqual({ type: "peer_result", requestId: expect.any(String), to: ben.id, result: "gone" });
      rig.answers.push({ answer: "refused", code: "bad_envelope" });
      await release(rig, ana);
      expect(await send(rig, ben)).toMatchObject({ result: "refused" });

      // A card that doesn't verify under the pinned identity: the contact is moved at once, and nothing more is sent to it.
      const before = rig.calls.length;
      rig.answers.push({ answer: "stale_key", card: cardNaming(cat.card(), cat.account, ben.account) });
      await release(rig, ana);
      expect(await send(rig, ben)).toMatchObject({ result: "contact_moved" });
      expect(rig.calls).toHaveLength(before + 1);
      expect(rig.desk.frame().waiting).toEqual([{ account: ben.id, state: "moved" }]);
      await release(rig, ana);
      expect(await send(rig, ben)).toMatchObject({ result: "contact_moved" });
      // A pin under the same identity mends nothing; removed and pinned again, the contact is as at first sight.
      const again = b64(ana.pinFor(ben, newer));
      expect(await rig.desk.set({ type: "contacts_set", requestId: "again", list: "contacts", op: "add", account: ben.id, pin: again })).toMatchObject({
        ok: true,
      });
      expect(rig.desk.frame().waiting).toEqual([{ account: ben.id, state: "moved" }]);
      expect(await rig.desk.set({ type: "contacts_set", requestId: "remove", list: "contacts", op: "remove", account: ben.id })).toMatchObject({ ok: true });
      expect(await rig.desk.set({ type: "contacts_set", requestId: "anew", list: "contacts", op: "add", account: ben.id, pin: again })).toMatchObject({
        ok: true,
      });
      expect(rig.desk.frame()).toMatchObject({ contacts: 1, waiting: [] });
    });
  });

  it("answers at most ten peer_sends from one connection in a minute, apart from the day's reach of 1000 new items and 600 calls", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      const phone = {};
      const results: string[] = [];
      for (let n = 0; n < 11; n += 1) {
        results.push((await send(rig, ben, true, phone)).result);
      }
      expect(results).toEqual([...Array.from({ length: 10 }, () => "no_contact"), "rate_limited"]);
      // Another connection has its own count, and a minute later the first is answered again.
      expect(await send(rig, ben, true, {})).toMatchObject({ result: "no_contact" });
      rig.clock.now += MINUTE + 1;
      expect(await send(rig, ben, true, phone)).toMatchObject({ result: "no_contact" });

      const day = Math.floor(rig.clock.now / 86_400_000);
      rig.storage.kv.put("peers.reach", { day, items: 999, calls: 0 });
      expect(await send(rig, ben)).toMatchObject({ result: "no_contact" });
      rig.storage.kv.put("peers.reach", { day, items: 1000, calls: 0 });
      expect(await send(rig, ben)).toMatchObject({ result: "reach_limit" });
      // The calls of the route are held to 600 a day, apart from the items.
      rig.storage.kv.put("peers.reach", { day, items: 0, calls: 599 });
      expect(await send(rig, ben)).toMatchObject({ result: "no_contact" });
      rig.storage.kv.put("peers.reach", { day, items: 0, calls: 600 });
      expect(await send(rig, ben)).toMatchObject({ result: "send_limit" });
      // A new UTC day starts both counts again.
      rig.clock.now += 86_400_000;
      expect(await send(rig, ben)).toMatchObject({ result: "no_contact" });
    });
  });
});

describe.skipIf(testBuild() === undefined)("a pin", { timeout: 120_000 }, () => {
  it("enters the contacts list only when a full device of this account signed it for that contact, and never moves back", async () => {
    const [ana, ben, cat] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      const set = (account: string, pin: Uint8Array) =>
        rig.desk.set({ type: "contacts_set", requestId: "set", list: "contacts", op: "add", account, pin: b64(pin) });
      const good = ana.pinFor(ben, ben.card());
      // Another account's device signed it; it names another contact; its signature is broken; it is the person's own account.
      expect(await set(ben.id, cat.pinFor(ben, ben.card()))).toMatchObject({ code: "invalid_pin", detail: "wrong_account" });
      expect(await set(cat.id, good)).toMatchObject({ code: "invalid_pin", detail: "wrong_account" });
      const broken = good.slice();
      broken[10] = (broken[10] ?? 0) ^ 1;
      expect(await set(ben.id, broken)).toMatchObject({ code: "invalid_pin" });
      expect(await set(ana.id, good)).toMatchObject({ code: "own_account" });
      expect(rig.desk.frame().contacts).toBe(0);
      expect(await set(ben.id, good)).toMatchObject({ ok: true });
      // The same pin again changes nothing; one of a lower card epoch than the pin held is behind it.
      expect(await set(ben.id, good)).toMatchObject({ ok: true });
      const newer = ana.pinFor(ben, ben.turn());
      expect(await set(ben.id, newer)).toMatchObject({ ok: true });
      expect(await set(ben.id, good)).toMatchObject({ code: "invalid_pin", detail: "stale_pin" });
      expect(rig.desk.page({ type: "contacts_get", list: "contacts", limit: 10 })).toEqual({
        type: "contacts_page",
        list: "contacts",
        entries: [{ account: ben.id, state: "ok", pin: b64(newer) }],
        more: false,
      });
      // The blocked and muted lists take account ids alone, in the order of their bytes, by page.
      for (const account of [cat.id, ben.id]) {
        expect(await rig.desk.set({ type: "contacts_set", requestId: "b", list: "blocked", op: "add", account })).toMatchObject({ ok: true });
      }
      expect(await rig.desk.set({ type: "contacts_set", requestId: "m", list: "muted", op: "add", account: cat.id })).toMatchObject({ ok: true });
      const sorted = [ben.id, cat.id].sort((a, b) =>
        b64(decodeBase64url(a) ?? new Uint8Array()) === a && [...(decodeBase64url(a) ?? [])] < [...(decodeBase64url(b) ?? [])] ? -1 : 1,
      );
      const first = rig.desk.page({ type: "contacts_get", list: "blocked", limit: 1 });
      expect(first.more).toBe(true);
      const rest = rig.desk.page({ type: "contacts_get", list: "blocked", limit: 1, after: first.entries[0]?.account ?? "" });
      expect([first.entries[0]?.account, rest.entries[0]?.account].sort()).toEqual([...sorted].sort());
      expect(rest.more).toBe(false);
      expect(rig.desk.frame()).toMatchObject({ blocked: 2, muted: 1, contacts: 1 });
      expect(await rig.desk.set({ type: "contacts_set", requestId: "u", list: "blocked", op: "remove", account: cat.id })).toMatchObject({ ok: true });
      expect(await rig.desk.set({ type: "contacts_set", requestId: "u2", list: "blocked", op: "remove", account: cat.id })).toMatchObject({ ok: true });
      expect(rig.desk.frame()).toMatchObject({ blocked: 1, muted: 1 });
    });
  });
});

describe.skipIf(testBuild() === undefined)("a contact's line", { timeout: 120_000 }, () => {
  it("is walked over a set statement by the Sylo, which tells the devices where it got to and goes on; a device then signs the pin there", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      rig.self.card = ana.card();
      const first = ana.pinFor(ben, ben.card());
      expect(await rig.desk.set({ type: "contacts_set", requestId: "pin", list: "contacts", op: "add", account: ben.id, pin: b64(first) })).toMatchObject({
        ok: true,
      });
      // Ben's trusted set changes: one more statement on his line, under the same identity.
      const reached = ben.restate();
      rig.records.set(ben.id, { line: ben.line, card: ben.card() });
      await release(rig, ana);
      expect(await send(rig, ben)).toMatchObject({ result: "sent" });
      // The Sylo walked past the pin, signed nothing, and says the number and the id it reached.
      expect(rig.desk.frame()).toMatchObject({ contacts: 1, waiting: [{ account: ben.id, state: "ahead", n: 1, line: b64(reached) }] });
      expect(rig.desk.page({ type: "contacts_get", list: "contacts", limit: 10 }).entries).toEqual([{ account: ben.id, state: "ahead", pin: b64(first) }]);
      // A full device walks the line from its own pin, through that statement, and signs the pin there.
      const second = ana.pinFor(ben, ben.card(), ana.pinned(first));
      expect(ana.pinned(second)).toMatchObject({ n: 1, line: reached });
      expect(await rig.desk.set({ type: "contacts_set", requestId: "again", list: "contacts", op: "add", account: ben.id, pin: b64(second) })).toMatchObject({
        ok: true,
      });
      expect(rig.desk.frame()).toMatchObject({ contacts: 1, waiting: [] });
      // The card it verified stays under the same identity: the next send asks for nothing.
      const asked = rig.calls.length;
      rig.clock.now += 61_000;
      await release(rig, ana);
      expect(await send(rig, ben)).toMatchObject({ result: "sent" });
      expect(rig.calls).toHaveLength(asked + 1);
      // A line started over is another line than the pinned one, and makes the contact changed: nothing is sent, and no new pin mends it until the contact is removed.
      ben.startOver();
      rig.records.set(ben.id, { line: ben.line, card: ben.card() });
      const sql = rig.storage.sql;
      sql.exec("UPDATE peer_contacts SET card = NULL, card_epoch = NULL, asked = NULL");
      rig.clock.now += 61_000;
      await release(rig, ana);
      expect(await send(rig, ben)).toMatchObject({ result: "contact_changed" });
      expect(rig.desk.frame().waiting).toEqual([{ account: ben.id, state: "changed" }]);
      expect(await rig.desk.set({ type: "contacts_set", requestId: "mend", list: "contacts", op: "add", account: ben.id, pin: b64(second) })).toMatchObject({
        code: "invalid_pin",
        detail: "contact_mismatch",
      });
    });
  });
});

describe("a rotation of the account's own", () => {
  const cases = parseVectorFile(rotate, "crypto-objects-rotate", 1).cases;
  const heads = (cases.find((each) => each.id === "replace-fork-plain-sibling")?.inputs.array("heads") ?? []).filter(
    (head): head is Uint8Array => head instanceof Uint8Array,
  );
  const [genesis = new Uint8Array(), rotation = new Uint8Array()] = heads;

  it("ends every pin signed before it and forgets the account's card; what was put here, seen and opened stays as it is", async () => {
    const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
    const opened = core.openChain({ heads: [genesis], pinned: null });
    if (!opened.ok) {
      throw new Error("the vectors' genesis doesn't verify");
    }
    await rigged(opened.account, [genesis], async (rig) => {
      const sql = rig.storage.sql;
      const other = new Uint8Array(32).fill(9).buffer as ArrayBuffer;
      const id = new Uint8Array(16).fill(3).buffer as ArrayBuffer;
      const later = rig.clock.now + 86_400_000;
      // The rotation vectors' chains hold no device a test can sign with, so the rows a pin and an item leave are written as the desk writes them.
      sql.exec(
        "INSERT INTO peer_contacts (account, pin, state, first, n, line, rotations, identity, floor, epoch, walked_n, walked_line) VALUES (?, ?, 'ok', ?, 0, ?, 0, ?, 0, 1, 0, ?)",
        other,
        id,
        other,
        other,
        other,
        other,
      );
      sql.exec("INSERT INTO peer_items (sender, id, at, exp, size, kid, stored, envelope) VALUES (?, ?, ?, ?, 1, ?, ?, ?)", other, id, 1, later, other, 1, id);
      sql.exec("INSERT INTO peer_seen (sender, id, exp, kid, held, kept, charged) VALUES (?, ?, ?, ?, 1, 1, 1)", other, id, later, other);
      sql.exec("INSERT INTO peer_opened (sender, id, exp) VALUES (?, ?, ?)", other, new Uint8Array(16).fill(4).buffer as ArrayBuffer, later);
      sql.exec(
        "INSERT INTO peer_senders (account, calls, day, items, charged, heard) VALUES (?, '[]', ?, 7, 5, ?)",
        other,
        Math.floor(rig.clock.now / 86_400_000),
        rig.clock.now,
      );
      sql.exec("INSERT INTO peer_lists (list, account) VALUES ('blocked', ?)", new Uint8Array(32).fill(8).buffer as ArrayBuffer);
      rig.storage.kv.put("peers.self", { at: rig.clock.now, restricted: false, termsOk: true, card: "AAAA", testPeers: [b64(new Uint8Array(32).fill(9))] });
      rig.storage.kv.put("peers.totals", { day: Math.floor(rig.clock.now / 86_400_000), items: 7 });
      expect(rig.desk.frame()).toMatchObject({ contacts: 1, blocked: 1, openable: 1 });

      expect(await rig.keys.takeHead(rotation, async () => [])).toBe("taken");
      expect(rig.keys.rotations()).toBe(1);
      rig.desk.rotated();
      // No pin: nothing is sent to that contact and nothing from it is opened until the kept device signs it again.
      expect(rig.desk.frame()).toMatchObject({ contacts: 0, blocked: 1, openable: 0, testPeers: [b64(new Uint8Array(32).fill(9))] });
      expect(rig.storage.kv.get("peers.self")).not.toHaveProperty("card");
      const count = (table: string): number => Number(sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one().n);
      expect([count("peer_items"), count("peer_seen"), count("peer_opened"), count("peer_senders"), count("peer_lists")]).toEqual([1, 1, 1, 1, 1]);
      expect(rig.storage.kv.get("peers.totals")).toMatchObject({ items: 7 });
      expect(sql.exec("SELECT items, charged FROM peer_senders").one()).toEqual({ items: 7, charged: 5 });
      expect(sql.exec("SELECT held, kept, charged FROM peer_seen").one()).toEqual({ held: 1, kept: 1, charged: 1 });
      // Once, for that rotation: a pin signed after it stays.
      sql.exec(
        "INSERT INTO peer_contacts (account, pin, state, first, n, line, rotations, identity, floor, epoch, walked_n, walked_line) VALUES (?, ?, 'ok', ?, 0, ?, 0, ?, 0, 1, 0, ?)",
        other,
        id,
        other,
        other,
        other,
        other,
      );
      rig.desk.rotated();
      expect(rig.desk.frame()).toMatchObject({ contacts: 1 });
    });
  });
});

/** Puts each envelope from one sender, and says whether every one was answered `held`. */
async function allHeld(rig: Rig, envelopes: readonly Uint8Array[], from: Uint8Array): Promise<boolean> {
  const answers: string[] = [];
  for (const envelope of envelopes) {
    answers.push((await rig.desk.put(from, envelope)).answer);
  }
  return answers.every((answer) => answer === "held");
}

describe.skipIf(testBuild() === undefined)("the account's own read", { timeout: 120_000 }, () => {
  it("is waited for by an item put while it is out, so a sender the test pairs admit is never taken for one they don't", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [ana.id];
      const answered = Promise.withResolvers<void>();
      rig.self.wait = answered.promise;
      // A device's sync starts the read, and an item arrives before the backend has answered.
      const reading = rig.desk.activate();
      const putting = rig.desk.put(ana.account, ana.seal({ to: ben.account, card: ben.card(), at: rig.clock.now }));
      answered.resolve();
      expect(await putting).toEqual({ answer: "held" });
      await reading;
      expect(rig.self.asked).toBe(1);
      // It was stored and charged, as an admitted sender's is.
      expect(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_items").one().n).toBe(1);
      expect(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_seen WHERE charged = 0").one().n).toBe(0);
    });
  });
});

describe.skipIf(testBuild() === undefined)("what the reviews found", { timeout: 120_000 }, () => {
  const count = (rig: Rig, sql: string): number => Number(rig.storage.sql.exec(sql).one().n);
  const set = (rig: Rig, list: "blocked" | "muted", op: "add" | "remove", account: string) =>
    rig.desk.set({ type: "contacts_set", requestId: "s", list, op, account });

  it("keeps an item whose sender's record couldn't be read, and opens it at a later pass", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [ana.id];
      await pinned(rig, ben, ana);
      expect(await rig.desk.put(ana.account, ana.seal({ to: ben.account, card: ben.card(), at: rig.clock.now }))).toEqual({ answer: "held" });
      rig.record.down = true;
      await release(rig, ben);
      await rig.desk.keysCame();
      // The backend failed: the item is there, unreached, counting as held to its `exp` like any id, and nothing was counted as not opened.
      expect([
        count(rig, "SELECT COUNT(*) AS n FROM peer_items"),
        count(rig, "SELECT COUNT(*) AS n FROM peer_seen WHERE held = 1 AND kept = 1"),
        rig.desk.frame().notOpened,
        rig.told.length,
      ]).toEqual([1, 1, 0, 0]);
      rig.record.down = false;
      rig.clock.now += 10 * MINUTE + 1;
      await release(rig, ben);
      await rig.desk.keysCame();
      expect([count(rig, "SELECT COUNT(*) AS n FROM peer_items"), rig.desk.frame().notOpened, rig.told.length]).toEqual([0, 0, 1]);
    });
  });

  it("takes nothing while it has never read its own account, or read it too long ago with the backend out of reach: busy to everyone, and no count", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [ana.id];
      const item = (): Uint8Array => ana.seal({ to: ben.account, card: ben.card(), at: rig.clock.now });
      rig.self.down = true;
      expect(await rig.desk.put(ana.account, item())).toEqual({ answer: "busy" });
      expect(await rig.desk.put(new Uint8Array(32).fill(5), item())).toEqual({ answer: "busy" });
      expect([
        count(rig, "SELECT COUNT(*) AS n FROM peer_items"),
        count(rig, "SELECT COUNT(*) AS n FROM peer_seen"),
        count(rig, "SELECT COUNT(*) AS n FROM peer_senders"),
      ]).toEqual([0, 0, 0]);
      rig.self.down = false;
      rig.clock.now += MINUTE;
      expect(await rig.desk.put(ana.account, item())).toEqual({ answer: "held" });
      // Ten minutes on the read is due again and fails: what it kept is too old to admit or refuse anyone by.
      rig.self.down = true;
      rig.clock.now += 10 * MINUTE + 1;
      expect(await rig.desk.put(ana.account, item())).toEqual({ answer: "busy" });
      rig.self.down = false;
      rig.clock.now += MINUTE;
      expect(await rig.desk.put(ana.account, item())).toEqual({ answer: "held" });
      expect(count(rig, "SELECT COUNT(*) AS n FROM peer_items")).toBe(2);
    });
  });

  it("lets a device's block of the last minute stand against a read's answer, reads again after it, and takes the backend's word then", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [ana.id];
      // A device blocks Ana; ten seconds on, a read lands that was answered from a list without her. It doesn't lift the block.
      expect(await set(rig, "blocked", "add", ana.id)).toMatchObject({ ok: true });
      rig.clock.now += 10_000;
      await rig.desk.activate();
      expect([rig.desk.frame().blocked, rig.self.asked]).toEqual([1, 1]);
      expect(await rig.desk.put(ana.account, ana.seal({ to: ben.account, card: ben.card(), at: rig.clock.now }))).toEqual({ answer: "held" });
      expect(count(rig, "SELECT COUNT(*) AS n FROM peer_items")).toBe(0);
      // Inside the minute nothing is read again.
      rig.clock.now += 30_000;
      await rig.desk.activate();
      expect(rig.self.asked).toBe(1);
      // Past it the list is read again, by whatever next uses it. A backend that still doesn't show the block wins from here on.
      rig.clock.now += 30_001;
      await rig.desk.activate();
      expect([rig.desk.frame().blocked, rig.self.asked]).toEqual([0, 2]);
      // Nothing more is owed: the next read is the usual one, ten minutes on.
      rig.clock.now += 2 * MINUTE;
      await rig.desk.activate();
      expect(rig.self.asked).toBe(2);
    });
  });

  it("lets a device's unblock stand against a stale read: the account is not blocked again, and what it sent since stays", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [ana.id];
      rig.self.blocks = [ana.id];
      await rig.desk.activate();
      expect(rig.desk.frame().blocked).toBe(1);
      // Thirty seconds before the next read is due, a device takes Ana out, and an item of hers comes.
      rig.clock.now += 10 * MINUTE - 30_000;
      expect(await set(rig, "blocked", "remove", ana.id)).toMatchObject({ ok: true });
      expect(await rig.desk.put(ana.account, ana.seal({ to: ben.account, card: ben.card(), at: rig.clock.now }))).toEqual({ answer: "held" });
      expect([rig.desk.frame().blocked, count(rig, "SELECT COUNT(*) AS n FROM peer_items"), rig.self.asked]).toEqual([0, 1, 1]);
      // The read that is now due is answered from the list that still held her. It neither blocks her again nor drops the item.
      rig.clock.now += 40_000;
      await rig.desk.activate();
      expect([rig.desk.frame().blocked, count(rig, "SELECT COUNT(*) AS n FROM peer_items"), rig.self.asked]).toEqual([0, 1, 2]);
      // The backend catches up; the read after the minute takes its list, and the mark the unblock left is gone.
      rig.self.blocks = [];
      rig.clock.now += 61_000;
      await rig.desk.activate();
      expect([rig.desk.frame().blocked, count(rig, "SELECT COUNT(*) AS n FROM peer_items"), rig.self.asked]).toEqual([0, 1, 3]);
      expect(count(rig, "SELECT COUNT(*) AS n FROM peer_lists")).toBe(0);
    });
  });

  it("never applies to an account a read's answer that a device's change crossed, however long the read was out", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      // A block made while a read is out, which then takes five minutes to land: its answer holds no block, and is not applied to her.
      const gate = Promise.withResolvers<void>();
      rig.self.wait = gate.promise;
      const reading = rig.desk.activate();
      expect(await set(rig, "blocked", "add", ana.id)).toMatchObject({ ok: true });
      rig.clock.now += 5 * MINUTE;
      gate.resolve();
      await reading;
      expect([rig.desk.frame().blocked, rig.self.asked]).toEqual([1, 1]);
      // And the other way: an unblock made while a read is out that still lists her.
      rig.self.blocks = [ana.id];
      rig.self.wait = Promise.resolve();
      rig.clock.now += 61_000;
      await rig.desk.activate();
      expect([rig.desk.frame().blocked, rig.self.asked]).toEqual([1, 2]);
      const next = Promise.withResolvers<void>();
      rig.self.wait = next.promise;
      rig.clock.now += 10 * MINUTE + 1;
      const again = rig.desk.activate();
      expect(await set(rig, "blocked", "remove", ana.id)).toMatchObject({ ok: true });
      rig.clock.now += 5 * MINUTE;
      next.resolve();
      await again;
      expect([rig.desk.frame().blocked, rig.self.asked]).toEqual([0, 3]);
    });
  });

  it("is held up by no clock that goes backwards: a failed read is tried again, and a guarded list is read again", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [ana.id];
      // Three hours on first, so that an hour back is still after Ben's epoch began.
      rig.clock.now += 180 * MINUTE;
      const item = (): Uint8Array => ana.seal({ to: ben.account, card: ben.card(), at: rig.clock.now });
      // A read fails, and the clock then reads an hour earlier: the next item still makes the Sylo try again.
      rig.self.down = true;
      expect(await rig.desk.put(ana.account, item())).toEqual({ answer: "busy" });
      rig.self.down = false;
      rig.clock.now -= 60 * MINUTE;
      expect(await rig.desk.put(ana.account, item())).toEqual({ answer: "held" });
      expect(rig.self.asked).toBe(2);
      // A device blocks her, and the clock goes back an hour again. What was read is now stamped later than the clock: the read is due, not put off.
      expect(await set(rig, "blocked", "add", ana.id)).toMatchObject({ ok: true });
      rig.clock.now -= 60 * MINUTE;
      await rig.desk.activate();
      expect(rig.self.asked).toBe(3);
      // The block's own time is an hour ahead of the clock, which guards nothing: the backend's list, with no block, is taken, and read again a minute on.
      expect(rig.desk.frame().blocked).toBe(0);
      rig.self.blocks = [ana.id];
      rig.clock.now += 60_001;
      await rig.desk.activate();
      expect([rig.desk.frame().blocked, rig.self.asked]).toEqual([1, 4]);
    });
  });

  it("asks for the record when a pin is signed over a newer card than the one it holds, so the card before gets its 15 minutes", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [ana.id];
      const card = ben.card();
      await pinned(rig, ben, ana);
      expect(await rig.desk.put(ana.account, ana.seal({ to: ben.account, card, at: rig.clock.now }))).toEqual({ answer: "held" });
      await release(rig, ben);
      await rig.desk.keysCame();
      expect(rig.told).toHaveLength(1);
      // One more item under the card of epoch 1 is on its way when Ana's epoch turns and Ben's device pins her newer card.
      expect(await rig.desk.put(ana.account, ana.seal({ to: ben.account, card, epoch: 1, at: rig.clock.now }))).toEqual({ answer: "held" });
      const newer = ana.turn();
      rig.records.set(ana.id, { line: ana.line, card: newer });
      expect(
        await rig.desk.set({ type: "contacts_set", requestId: "p", list: "contacts", op: "add", account: ana.id, pin: b64(ben.pinFor(ana, newer)) }),
      ).toMatchObject({ ok: true });
      rig.clock.now += MINUTE + 1;
      await release(rig, ben);
      await rig.desk.keysCame();
      // The record was read though the last read was a minute ago, the newer card learned then, and the item of the card before opened within its grace.
      expect(rig.storage.sql.exec("SELECT card_epoch, learned FROM peer_contacts").one()).toEqual({ card_epoch: 2, learned: rig.clock.now });
      expect([rig.told.length, rig.desk.frame().notOpened]).toEqual([2, 0]);
    });
  });

  it("keeps the secret for a pass while a send ends under it, and looks at the day's reach again where it counts an item", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      rig.self.card = ana.card();
      rig.self.testPeers = [ben.id];
      rig.records.set(ben.id, { line: ben.line, card: ben.card() });
      const pin = b64(ana.pinFor(ben, ben.card()));
      expect(await rig.desk.set({ type: "contacts_set", requestId: "p", list: "contacts", op: "add", account: ben.id, pin })).toMatchObject({ ok: true });
      // A send passes the day's check at 999 and waits on the record; the thousandth item goes meanwhile. The count is looked at again where it is raised.
      const day = Math.floor(rig.clock.now / 86_400_000);
      rig.storage.kv.put("peers.reach", { day, items: 999, calls: 0 });
      const gate = Promise.withResolvers<void>();
      rig.record.wait = gate.promise;
      await release(rig, ana);
      const waiting = send(rig, ben, true, {});
      await vi.waitFor(() => expect(rig.record.asked).toBe(1));
      rig.storage.kv.put("peers.reach", { day, items: 1000, calls: 1 });
      gate.resolve();
      expect(await waiting).toMatchObject({ result: "reach_limit" });
      expect(rig.calls).toEqual([]);
      expect(rig.storage.kv.get("peers.reach")).toEqual({ day, items: 1000, calls: 1 });
      expect(rig.keys.peersHeld()).toBeUndefined();

      // A pass that waits on a record, and a send that ends meanwhile: the secret stays for the pass, and goes when it ends.
      rig.storage.kv.put("peers.reach", { day, items: 0, calls: 0 });
      rig.clock.now += 10 * MINUTE + 1;
      await release(rig, ana);
      expect(await send(rig, ben, true, {})).toMatchObject({ result: "sent" });
      // Ben's epoch turned: his item is signed under a card Ana's Sylo doesn't hold yet, so the pass asks for his record, and waits.
      const newer = ben.turn();
      rig.records.set(ben.id, { line: ben.line, card: newer });
      expect(await rig.desk.put(ben.account, ben.seal({ to: ana.account, card: ana.card(), at: rig.clock.now }))).toEqual({ answer: "held" });
      const held = Promise.withResolvers<void>();
      rig.record.wait = held.promise;
      rig.clock.now += 10 * MINUTE + 1;
      await release(rig, ana);
      const pass = rig.desk.keysCame();
      await vi.waitFor(() => expect(rig.record.asked).toBe(2));
      expect(await send(rig, ben, true, {})).toMatchObject({ result: "sent" });
      // The send ended, and the pass still holds what it opens with.
      expect(rig.keys.peersHeld()).toBeDefined();
      held.resolve();
      await pass;
      expect(rig.told).toHaveLength(1);
      expect(rig.keys.peersHeld()).toBeUndefined();
    });
  });

  it("holds a list to 5000 entries, stores and opens a muted sender's item, drops an item at its end, waits for the epoch's own secret, and looks for newer heads once", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [ana.id];
      await pinned(rig, ben, ana);
      const older = ben.card();
      // An item that reaches its end while stored is deleted and counted, at the next time the lists are told.
      expect(await rig.desk.put(ana.account, ana.seal({ to: ben.account, card: older, at: rig.clock.now, exp: rig.clock.now + 1000 }))).toEqual({
        answer: "held",
      });
      rig.clock.now += 2000;
      expect([rig.desk.frame().notOpened, count(rig, "SELECT COUNT(*) AS n FROM peer_items")]).toEqual([1, 0]);
      // A mute stops alerts and nothing else.
      expect(await set(rig, "muted", "add", ana.id)).toMatchObject({ ok: true });
      expect(await rig.desk.put(ana.account, ana.seal({ to: ben.account, card: older, at: rig.clock.now }))).toEqual({ answer: "held" });
      // Ben's epoch turns. An item sealed to the new key, which the pinned head doesn't list yet, makes his Sylo look for newer heads once.
      const newer = ben.turn();
      rig.self.card = newer;
      expect(await rig.desk.put(ana.account, ana.seal({ to: ben.account, card: newer, at: rig.clock.now }))).toEqual({ answer: "held" });
      expect(rig.keys.peersEpochs().epochs.map((each) => each.epoch)).toEqual([1, 2]);
      // A secret of epoch 2 alone opens the one sealed to it; the other stays stored, not failed, until epoch 1's is released.
      await release(rig, ben, 2);
      await rig.desk.keysCame();
      expect([rig.told.length, count(rig, "SELECT COUNT(*) AS n FROM peer_items"), rig.desk.frame().notOpened]).toEqual([1, 1, 1]);
      rig.clock.now += MINUTE + 1;
      await release(rig, ben, 1);
      await rig.desk.keysCame();
      expect([rig.told.length, count(rig, "SELECT COUNT(*) AS n FROM peer_items"), rig.desk.frame().notOpened]).toEqual([2, 0, 1]);
      // The 5001st entry of a list.
      rig.storage.sql.exec(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4999) INSERT INTO peer_lists (list, account) SELECT 'muted', randomblob(32) FROM n",
      );
      expect(await set(rig, "muted", "add", b64(new Uint8Array(32).fill(3)))).toMatchObject({ code: "list_full" });
      expect(await set(rig, "muted", "add", ana.id)).toMatchObject({ ok: true });
      expect(rig.desk.frame().muted).toBe(5000);
    });
  });
});

describe.skipIf(testBuild() === undefined)("the hard bounds of what is kept", { timeout: 120_000 }, () => {
  const dayMs = 86_400_000;
  const rowsOf = (rig: Rig, sql: string): number => Number(rig.storage.sql.exec(sql).one().n);
  const filled = (n: number): ArrayBuffer => new Uint8Array(32).fill(n).buffer as ArrayBuffer;

  it("answers busy before anything is counted at 8192 senders, and lets a sender's row go by the same clock whether it is blocked or not", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [ana.id];
      const card = ben.card();
      const sealed = (id?: Uint8Array): Uint8Array => ana.seal({ to: ben.account, card, at: rig.clock.now, ...(id === undefined ? {} : { id }) });
      const first = new Uint8Array(16).fill(1);
      expect(await rig.desk.put(ana.account, sealed(first))).toEqual({ answer: "held" });
      const sql = rig.storage.sql;
      const today = Math.floor(rig.clock.now / dayMs);
      // Two quiet senders with one id each that ends in two days: one blocked, with nothing of it stored or charged, one not.
      for (const [n, charged] of [
        [201, 0],
        [202, 1],
      ] as const) {
        sql.exec(
          "INSERT INTO peer_senders (account, calls, day, items, charged, heard) VALUES (?, '[]', ?, 1, ?, ?)",
          filled(n),
          today,
          charged,
          rig.clock.now,
        );
        sql.exec(
          "INSERT INTO peer_seen (sender, id, exp, kid, held, kept, charged) VALUES (?, ?, ?, ?, 1, 1, ?)",
          filled(n),
          new ArrayBuffer(16),
          rig.clock.now + 2 * dayMs,
          filled(n),
          charged,
        );
      }
      sql.exec("INSERT INTO peer_lists (list, account) VALUES ('blocked', ?)", filled(201));
      // The rest of the 8192 with nothing but today's count.
      sql.exec(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 8189) INSERT INTO peer_senders (account, calls, day, items, charged, heard) SELECT randomblob(32), '[]', ?, 1, 1, ? FROM n",
        today,
        rig.clock.now,
      );
      expect(rowsOf(rig, "SELECT COUNT(*) AS n FROM peer_senders")).toBe(8192);
      // Full: a sender it holds no counts for is told `busy` and nothing is counted, not even the call; one it knows goes on, a repeated id included.
      const stranger = new Uint8Array(32).fill(77);
      expect(await rig.desk.put(stranger, ana.seal({ from: stranger, to: ben.account, card, at: rig.clock.now }))).toEqual({ answer: "busy" });
      expect(rowsOf(rig, "SELECT COUNT(*) AS n FROM peer_senders")).toBe(8192);
      expect(await rig.desk.put(ana.account, sealed(first))).toEqual({ answer: "held" });
      // The day turns: the rows that say nothing go, and the two with a live id stay, blocked or not.
      rig.clock.now += dayMs + 3_600_001;
      rig.desk.frame();
      const left = sql
        .exec("SELECT account FROM peer_senders")
        .toArray()
        .map((row) => new Uint8Array(row.account as ArrayBuffer)[0]);
      expect(left.sort()).toEqual([201, 202]);
      expect(await rig.desk.put(stranger, ana.seal({ from: stranger, to: ben.account, card, at: rig.clock.now }))).toEqual({ answer: "held" });
      // Past the ids' end both rows go, at the same moment.
      rig.clock.now += 2 * dayMs;
      rig.desk.frame();
      expect(
        rowsOf(rig, "SELECT COUNT(*) AS n FROM peer_senders WHERE account IN (?, ?)".replace("?, ?", "x'" + "c9".repeat(32) + "', x'" + "ca".repeat(32) + "'")),
      ).toBe(0);
      // A block read from the backend for accounts that never called takes no sender's place.
      rig.self.blocks = Array.from({ length: 50 }, (_, n) => b64(new Uint8Array(32).fill(n + 100)));
      const before = rowsOf(rig, "SELECT COUNT(*) AS n FROM peer_senders");
      rig.clock.now += 10 * MINUTE + 1;
      await rig.desk.activate();
      expect([rig.desk.frame().blocked, rowsOf(rig, "SELECT COUNT(*) AS n FROM peer_senders")]).toEqual([50, before]);
    });
  });

  it("leaves a sender's row and ids as they were at a block and at an unblock, but for what they charged to the receiver", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [ana.id];
      const card = ben.card();
      const set = (op: "add" | "remove") => rig.desk.set({ type: "contacts_set", requestId: "s", list: "blocked", op, account: ana.id });
      for (let n = 0; n < 3; n += 1) {
        expect(await rig.desk.put(ana.account, ana.seal({ to: ben.account, card, at: rig.clock.now }))).toEqual({ answer: "held" });
      }
      const sql = rig.storage.sql;
      const row = (): unknown => sql.exec("SELECT calls, day, items, heard FROM peer_senders").one();
      const ids = (): unknown => sql.exec("SELECT seq, hex(id) AS id, exp, hex(kid) AS kid, held, kept FROM peer_seen ORDER BY seq").toArray();
      const [before, taken] = [row(), ids()];
      expect(rig.storage.kv.get("peers.totals")).toMatchObject({ items: 3 });
      // Two hours on, the next day by the clock or not, a device blocks her: no time of hers is written.
      rig.clock.now += 2 * 60 * MINUTE;
      expect(await set("add")).toMatchObject({ ok: true });
      expect([row(), ids()]).toEqual([before, taken]);
      expect(rowsOf(rig, "SELECT COUNT(*) AS n FROM peer_items")).toBe(0);
      expect(sql.exec("SELECT charged FROM peer_senders").one()).toEqual({ charged: 0 });
      expect(rowsOf(rig, "SELECT COUNT(*) AS n FROM peer_seen WHERE charged = 1")).toBe(0);
      expect(await set("remove")).toMatchObject({ ok: true });
      expect([row(), ids()]).toEqual([before, taken]);
    });
  });

  it("holds everyone together to 2700 items and to their bytes, puts made side by side among them, and hands out with stale_key only a card of its own that verifies", async () => {
    const [ana, ben, cat] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [ana.id];
      const card = ben.card();
      // A card that was read and isn't this account's own, or doesn't verify on its chain: a sender is handed none.
      const stale = ana.seal({ to: ben.account, card: cardNaming(cat.card(), cat.account, ben.account), at: rig.clock.now });
      rig.self.card = cat.card();
      expect(await rig.desk.put(ana.account, stale)).toEqual({ answer: "stale_key" });
      rig.self.card = card;
      rig.clock.now += 10 * MINUTE + 1;
      expect(await rig.desk.put(ana.account, ana.seal({ to: ben.account, card: cardNaming(cat.card(), cat.account, ben.account), at: rig.clock.now }))).toEqual(
        { answer: "stale_key", card },
      );
      const id = new Uint8Array(16).fill(2);
      expect(await rig.desk.put(ana.account, ana.seal({ to: ben.account, card, at: rig.clock.now, id }))).toEqual({ answer: "held" });
      // 2698 more ids of others, held and charged, and then two items put side by side while the Sylo's own account is being read: there is room for one.
      const sql = rig.storage.sql;
      const others = (items: number, size: number): void => {
        sql.exec("DELETE FROM peer_seen WHERE sender != ?", ana.account.buffer.slice(0) as ArrayBuffer);
        sql.exec(
          "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) INSERT INTO peer_seen (sender, id, exp, kid, held, kept, charged, size) SELECT ?, randomblob(16), ?, x'00', 1, 1, 1, ? FROM n",
          items,
          filled(9),
          rig.clock.now + dayMs,
          size,
        );
      };
      others(2698, 300);
      const gate = Promise.withResolvers<void>();
      rig.self.wait = gate.promise;
      rig.clock.now += 10 * MINUTE + 1;
      const pair = [0, 1].map(() => rig.desk.put(ana.account, ana.seal({ to: ben.account, card, at: rig.clock.now })));
      await vi.waitFor(() => expect(rig.self.asked).toBe(3));
      gate.resolve();
      // The bound is looked at in the step that stores, with no wait between the look and the write: the two can't pass it together.
      expect((await Promise.all(pair)).map((each) => each.answer).sort()).toEqual(["busy", "held"]);
      expect(rowsOf(rig, "SELECT COUNT(*) AS n FROM peer_seen WHERE charged = 1")).toBe(2700);
      // Full for everyone, the call counted; a repeated id is `held` again, since the seen list comes before the limits.
      const calls = () => (JSON.parse(String(sql.exec("SELECT calls FROM peer_senders").one().calls)) as unknown[]).length;
      const before = calls();
      const item = (more: { readonly id?: Uint8Array } = {}) => ana.seal({ to: ben.account, card, at: rig.clock.now, ...more });
      expect(await rig.desk.put(ana.account, item())).toEqual({ answer: "busy" });
      expect(await rig.desk.put(ana.account, item({ id }))).toEqual({ answer: "held" });
      expect(calls()).toBe(before + 2);
      // The bytes the same way: room for one item's to the byte is room for one of two put side by side, and none for the next.
      const own = rowsOf(rig, "SELECT SUM(size) AS n FROM peer_seen WHERE sender != x'0909090909090909090909090909090909090909090909090909090909090909'");
      others(1000, 65_000);
      sql.exec("UPDATE peer_seen SET size = ? WHERE seq = (SELECT MAX(seq) FROM peer_seen)", 65_536_000 - own - 999 * 65_000 - item().length);
      const two = await Promise.all([item(), item()].map((each) => rig.desk.put(ana.account, each)));
      expect(two.map((each) => each.answer).sort()).toEqual(["busy", "held"]);
      expect(rowsOf(rig, "SELECT SUM(size) AS n FROM peer_seen WHERE charged = 1")).toBe(65_536_000);
      // A block takes that sender's part out of the shared bytes.
      await rig.desk.set({ type: "contacts_set", requestId: "s", list: "blocked", op: "add", account: b64(new Uint8Array(filled(9))) });
      expect(await rig.desk.put(ana.account, item())).toEqual({ answer: "held" });
    });
  });

  it("never answers a contact busy for what it holds at 30 items a day: 270 held at once over 9 UTC days, blocked or not", async () => {
    const [ben, x] = [await PeerPerson.make(), await PeerPerson.make()];
    const card = ben.card();
    const run = (blocks: string[]) =>
      rigged(ben.account, ben.person.heads, async (rig) => {
        rig.self.testPeers = [x.id];
        rig.self.blocks = blocks;
        const midnight = (Math.floor(rig.clock.now / dayMs) + 1) * dayMs;
        const said: string[][] = [];
        for (let day = 0; day <= 8; day += 1) {
          // The first day's last minute and the ninth's first ones: every item with the longest life there is, from an `at` as far ahead as there may be.
          rig.clock.now = midnight + (day - 1) * dayMs + (day === 0 ? dayMs - MINUTE : MINUTE);
          const at = rig.clock.now + 300_000;
          const answers: string[] = [];
          for (let n = 0; n < 31; n += 1) {
            answers.push((await rig.desk.put(x.account, x.seal({ to: ben.account, card, at, exp: at + 604_800_000 }))).answer);
          }
          said.push(answers);
        }
        return {
          said,
          held: rowsOf(rig, "SELECT COUNT(*) AS n FROM peer_seen"),
          charged: rowsOf(rig, "SELECT COUNT(*) AS n FROM peer_seen WHERE charged = 1"),
        };
      });
    const plain = await run([]);
    // Each day's 31st is the day's own limit (30 a day), and nothing before it.
    expect(plain.said).toEqual(Array.from({ length: 9 }, () => [...Array.from({ length: 30 }, () => "held"), "busy"]));
    expect([plain.held, plain.charged]).toEqual([270, 270]);
    expect(await run([x.id])).toEqual({ ...plain, charged: 0 });
  });

  it("asks for an alert for each item stored until its sender had 10 taken in the hour before it, whatever its kind, and for none of a muted sender", async () => {
    const [ana, ben, cat] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [ana.id, cat.id];
      const card = ben.card();
      const puts = async (from: PeerPerson, envelope = from.seal({ to: ben.account, card, at: rig.clock.now })): Promise<boolean[]> => {
        const before = rig.alerts.length;
        expect(await rig.desk.put(from.account, envelope)).toEqual({ answer: "held" });
        return rig.alerts.slice(before);
      };
      const first = ana.seal({ to: ben.account, card, at: rig.clock.now });
      expect(await puts(ana, first)).toEqual([true]);
      // The same item again is no new one.
      expect(await puts(ana, first)).toEqual([]);
      for (let n = 1; n < 10; n += 1) {
        rig.clock.now += MINUTE;
        expect(await puts(ana)).toEqual([true]);
      }
      rig.clock.now += MINUTE;
      expect(await puts(ana)).toEqual([false]);
      expect(await puts(cat)).toEqual([true]);
      // An hour on from the first two there are 9 in the hour before, as the one that asked for none counts too.
      rig.clock.now += 51 * MINUTE;
      expect(await puts(ana)).toEqual([true]);
      expect(await puts(ana)).toEqual([false]);

      const mute = (op: "add" | "remove") => rig.desk.set({ type: "contacts_set", requestId: "mute", list: "muted", op, account: cat.id });
      await mute("add");
      expect(await puts(cat)).toEqual([false]);
      await mute("remove");
      expect(await puts(cat)).toEqual([true]);
      // Blocked, the item is taken and not stored: it asks for none, by the same steps.
      await rig.desk.set({ type: "contacts_set", requestId: "block", list: "blocked", op: "add", account: cat.id });
      expect(await puts(cat)).toEqual([false]);
      expect(await rig.desk.put(ana.account, new Uint8Array(9))).toMatchObject({ answer: "refused" });
      expect(rig.alerts).toHaveLength(17);
    });
  });

  it("keeps the times of a sender's items in a table made before they were", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [ana.id];
      const sql = rig.storage.sql;
      sql.exec("ALTER TABLE peer_senders DROP COLUMN taken");
      sql.exec(
        "INSERT INTO peer_senders (account, calls, day, items, charged, heard) VALUES (?, '[]', 0, 0, 0, ?)",
        ana.account.buffer.slice(0) as ArrayBuffer,
        1,
      );
      makePeerTables(sql);
      makePeerTables(sql);
      expect(await rig.desk.put(ana.account, ana.seal({ to: ben.account, card: ben.card(), at: rig.clock.now }))).toEqual({ answer: "held" });
      expect(rig.alerts).toEqual([true]);
      expect(sql.exec("SELECT taken FROM peer_senders").one().taken).toBe(JSON.stringify([rig.clock.now]));
    });
  });

  it("counts an id taken before sizes were kept as held with 0 bytes, stored or not, and keeps the sizes of what comes after", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [ana.id];
      const card = ben.card();
      const sql = rig.storage.sql;
      const sender = ana.account.buffer.slice(0) as ArrayBuffer;
      // The table as 1.7 left it: no sizes, the older index, and 268 ids of Ana's, more bytes stored for them than she may hold now.
      sql.exec("DROP INDEX peer_seen_charged_size; ALTER TABLE peer_seen DROP COLUMN size");
      sql.exec("CREATE INDEX peer_seen_charged_live ON peer_seen (sender, exp) WHERE charged = 1");
      sql.exec(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 268) INSERT INTO peer_seen (sender, id, exp, kid, held, kept, charged) SELECT ?, randomblob(16), ?, x'00', 1, 1, 1 FROM n",
        sender,
        rig.clock.now + dayMs,
      );
      sql.exec("INSERT INTO peer_items (sender, id, at, exp, size, kid, stored, envelope) SELECT sender, id, 1, exp, 65536, kid, 1, x'00' FROM peer_seen");
      makePeerTables(sql);
      makePeerTables(sql);
      expect(sql.exec("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'peer_seen_charged%'").toArray()).toEqual([
        { name: "peer_seen_charged_size" },
      ]);
      expect(sql.exec("SELECT COUNT(*) AS n, SUM(size) AS bytes FROM peer_seen").one()).toEqual({ n: 268, bytes: 0 });
      const items = [1, 2, 3].map(() => ana.seal({ to: ben.account, card, at: rig.clock.now }));
      const said: string[] = [];
      for (const item of items) {
        said.push((await rig.desk.put(ana.account, item)).answer);
      }
      expect(said).toEqual(["held", "held", "busy"]);
      expect(rowsOf(rig, "SELECT SUM(size) AS n FROM peer_seen")).toBe((items[0]?.length ?? 0) + (items[1]?.length ?? 0));
    });
  });

  it("reads no more at a put, and to say whether a pass is due, than the ids that may be held, however many ids of strangers it keeps", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      await pinned(rig, ben, ana);
      const sql = rig.storage.sql;
      const fill = (count: number, sender: ArrayBuffer | null, charged: number): void => {
        sql.exec(
          "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) INSERT INTO peer_seen (sender, id, exp, kid, held, kept, charged, size) SELECT coalesce(?, randomblob(32)), randomblob(16), ?, x'00', 1, 1, ?, 300 FROM n",
          count,
          sender,
          rig.clock.now + dayMs,
          charged,
        );
      };
      fill(260, ana.account.buffer.slice(0) as ArrayBuffer, 1);
      fill(2430, null, 1);
      fill(60_000, null, 0);
      const real = sql.exec.bind(sql);
      const cursors: SqlStorageCursor<Record<string, SqlStorageValue>>[] = [];
      const spy = vi.spyOn(sql, "exec").mockImplementation(((query: string, ...values: SqlStorageValue[]) => {
        const cursor = real(query, ...values);
        cursors.push(cursor);
        return cursor;
      }) as typeof sql.exec);
      const read = (): number => cursors.splice(0).reduce((sum, cursor) => sum + cursor.rowsRead, 0);
      expect(await rig.desk.put(ana.account, ana.seal({ to: ben.account, card: ben.card(), at: rig.clock.now }))).toEqual({ answer: "held" });
      const put = read();
      expect(rig.desk.frame().openable).toBe(261);
      const frame = read();
      spy.mockRestore();
      // A put looks twice when it may refetch heads: the others' 2430 and her own 260, each look, and little beside.
      expect(put).toBeGreaterThan(2690);
      expect(put).toBeLessThan(2.5 * 2 * 2700);
      expect(frame).toBeLessThan(2700);
    });
  });
});

describe.skipIf(testBuild() === undefined)("what is kept of a sender that is blocked or not admitted", { timeout: 120_000 }, () => {
  const count = (rig: Rig, query: string, ...values: (ArrayBuffer | number)[]): number => Number(rig.storage.sql.exec(query, ...values).one().n);
  /** A device blocks `who`, having written the block at the backend first, as rule 45 has it. */
  const blocked = (rig: Rig, who: PeerPerson) => {
    rig.self.blocks = [...rig.self.blocks, who.id];
    return rig.desk.set({ type: "contacts_set", requestId: "s", list: "blocked", op: "add", account: who.id });
  };

  it("lets no id go before its exp, however many are kept: an id sent again at the day's limit is held, as an admitted sender's is", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      const card = ben.card();
      rig.self.card = card;
      // Ana is in no test pair: not admitted. Beside her, 9000 ids of other senders that aren't either, more than the cap there used to be.
      rig.storage.sql.exec(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 9000) INSERT INTO peer_seen (sender, id, exp, kid, held, kept, charged) SELECT randomblob(32), randomblob(16), ?, x'00', 1, 1, 0 FROM n",
        rig.clock.now + 86_400_000,
      );
      const ids = Array.from({ length: 30 }, (_, n) => new Uint8Array(16).fill(n + 1));
      const item = (id?: Uint8Array): Uint8Array => ana.seal({ to: ben.account, card, at: rig.clock.now, ...(id === undefined ? {} : { id }) });
      expect(
        await allHeld(
          rig,
          ids.map((id) => item(id)),
          ana.account,
        ),
      ).toBe(true);
      expect(count(rig, "SELECT COUNT(*) AS n FROM peer_seen")).toBe(9030);
      // Her 31st new id of the day is `busy`; her first, sent again, is `held`, and so is every other.
      expect(await rig.desk.put(ana.account, item())).toEqual({ answer: "busy" });
      expect(await rig.desk.put(ana.account, item(ids[0]))).toEqual({ answer: "held" });
      expect(await rig.desk.put(ana.account, item(ids[29]))).toEqual({ answer: "held" });
      // Nothing of any of it was stored or charged to the receiver.
      expect(count(rig, "SELECT COUNT(*) AS n FROM peer_items")).toBe(0);
      expect(rig.storage.kv.get("peers.totals")).toBeUndefined();
      expect(rig.storage.sql.exec("SELECT items, charged FROM peer_senders").one()).toEqual({ items: 30, charged: 0 });
    });
  });

  it("reaches an id only when a pass holds the secret of the epoch it is sealed to, stored or not, and counts it as held to its exp all the same", async () => {
    const [ana, ben, cat] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      // Ana is admitted and Cat is blocked; Ben pinned both. Each sends one item sealed to Ben's epoch 1, then one to his epoch 2.
      rig.self.testPeers = [ana.id, cat.id];
      await pinned(rig, ben, ana);
      await pinned(rig, ben, cat);
      expect(await blocked(rig, cat)).toMatchObject({ ok: true });
      const older = ben.card();
      for (const who of [ana, cat]) {
        expect(await rig.desk.put(who.account, who.seal({ to: ben.account, card: older, at: rig.clock.now }))).toEqual({ answer: "held" });
      }
      const newer = ben.turn();
      rig.self.card = newer;
      for (const who of [ana, cat]) {
        expect(await rig.desk.put(who.account, who.seal({ to: ben.account, card: newer, at: rig.clock.now }))).toEqual({ answer: "held" });
      }
      // What a pass changes is whether an id is reached (`kept` 0); what each sender is shown it holds, `held`, stays 2 for each until the ids' `exp`.
      const unreached = (who: PeerPerson): number =>
        count(rig, "SELECT COUNT(*) AS n FROM peer_seen WHERE kept = 1 AND sender = ?", who.account.buffer.slice(0) as ArrayBuffer);
      const holds = (who: PeerPerson): number =>
        count(rig, "SELECT COUNT(*) AS n FROM peer_seen WHERE held = 1 AND exp > ? AND sender = ?", rig.clock.now, who.account.buffer.slice(0) as ArrayBuffer);
      expect([unreached(ana), unreached(cat), count(rig, "SELECT COUNT(*) AS n FROM peer_items")]).toEqual([2, 2, 2]);
      // A pass with no secret reaches nothing of either.
      await rig.desk.keysCame();
      expect([unreached(ana), unreached(cat)]).toEqual([2, 2]);
      // The secret of epoch 2 alone: one of each is reached, the one sealed to it, and the one sealed to epoch 1 waits, for both alike. Each sender is
      // shown it holds both, opened or not.
      await release(rig, ben, 2);
      await rig.desk.keysCame();
      expect([unreached(ana), unreached(cat), holds(ana), holds(cat), rig.told.length]).toEqual([1, 1, 2, 2, 1]);
      rig.clock.now += MINUTE + 1;
      await release(rig, ben, 1);
      await rig.desk.keysCame();
      expect([unreached(ana), unreached(cat), holds(ana), holds(cat), rig.told.length]).toEqual([0, 0, 2, 2, 2]);
      // Nothing of Cat's was ever stored or told.
      expect(count(rig, "SELECT COUNT(*) AS n FROM peer_seen WHERE charged = 1 AND sender = ?", cat.account.buffer.slice(0) as ArrayBuffer)).toBe(0);
    });
  });

  it("reaches nothing a pass didn't get to before its secret went, and decides what it reaches before it opens anything, stored or not", async () => {
    const [ana, ben, cat] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [ana.id, cat.id];
      await pinned(rig, ben, ana);
      await pinned(rig, ben, cat);
      expect(await blocked(rig, cat)).toMatchObject({ ok: true });
      const card = ben.card();
      const put = async (who: PeerPerson): Promise<void> => {
        expect(await rig.desk.put(who.account, who.seal({ to: ben.account, card, at: rig.clock.now }))).toEqual({ answer: "held" });
      };
      // In the order the pass walks them: Cat's, Ana's, then Cat's and Ana's again.
      await put(cat);
      await put(ana);
      await put(cat);
      await put(ana);
      // Whether each id is still unreached (`kept`): what a pass changes. What its sender is shown it holds counts every one until its `exp`.
      const held = (): number[] =>
        rig.storage.sql
          .exec("SELECT kept FROM peer_seen ORDER BY seq")
          .toArray()
          .map((row) => Number(row.kept));
      // Ben's Sylo holds no card of either yet, so the pass waits on a record at the first id it comes to, Cat's. While it waits, the secret goes.
      const gate = Promise.withResolvers<void>();
      rig.record.wait = gate.promise;
      await release(rig, ben);
      const pass = rig.desk.keysCame();
      await vi.waitFor(() => expect(rig.record.asked).toBe(1));
      rig.keys.dropPeers();
      gate.resolve();
      await pass;
      // Nothing was reached under the secret: all four count on.
      expect(held()).toEqual([1, 1, 1, 1]);
      expect([rig.told.length, count(rig, "SELECT COUNT(*) AS n FROM peer_items")]).toEqual([0, 2]);
      // A whole pass frees all four, the two that were stored by opening them.
      rig.record.wait = Promise.resolve();
      rig.clock.now += 10 * MINUTE + 1;
      await release(rig, ben);
      await rig.desk.keysCame();
      expect(held()).toEqual([0, 0, 0, 0]);
      expect([rig.told.length, count(rig, "SELECT COUNT(*) AS n FROM peer_items")]).toEqual([2, 0]);

      // Four more. Ana's epoch turned: her next items are signed under a card Ben's Sylo doesn't hold. The half of the pass that decides reads the record of
      // every sender it walks, Cat's first, before it reaches anything, and the secret goes while that read is out: nothing of either is reached.
      rig.records.set(ana.id, { line: ana.line, card: ana.turn() });
      await put(cat);
      await put(ana);
      await put(cat);
      await put(ana);
      const asked = rig.record.asked;
      const again = Promise.withResolvers<void>();
      rig.record.wait = again.promise;
      rig.clock.now += 10 * MINUTE + 1;
      await release(rig, ben);
      const second = rig.desk.keysCame();
      await vi.waitFor(() => expect(rig.record.asked).toBe(asked + 1));
      rig.keys.dropPeers();
      again.resolve();
      await second;
      expect(held().slice(4)).toEqual([1, 1, 1, 1]);
      expect([rig.told.length, count(rig, "SELECT COUNT(*) AS n FROM peer_items")]).toEqual([2, 2]);
      // A whole pass reads both records, learns Ana's newer card, reaches all four alike, and then opens Ana's two under it.
      rig.record.wait = Promise.resolve();
      rig.clock.now += 10 * MINUTE + 1;
      await release(rig, ben);
      await rig.desk.keysCame();
      expect(held().slice(4)).toEqual([0, 0, 0, 0]);
      expect([rig.told.length, count(rig, "SELECT COUNT(*) AS n FROM peer_items")]).toEqual([4, 0]);
    });
  });
});

// From 1.6 a contact is admitted for `hello` alone (rule 38): a pin that is neither moved nor changed and not blocked. Nothing else moves: the flag is still
// read where an item is stored and where one that opened is handled, so a removed, moved or changed contact is a stranger to the store, and a blocked one is
// any blocked sender.
describe.skipIf(testBuild() === undefined)("a contact, admitted for hello alone (rule 38, from 1.6)", { timeout: 120_000 }, () => {
  const count = (rig: Rig, query: string, ...values: (ArrayBuffer | number)[]): number => Number(rig.storage.sql.exec(query, ...values).one().n);
  const of = (who: PeerPerson): ArrayBuffer => who.account.buffer.slice(0) as ArrayBuffer;
  /** Whether an envelope of `who`'s is stored, and how many of its ids were charged to the receiver's shared totals. */
  const storedOf = (rig: Rig, who: PeerPerson): [number, number] => [
    count(rig, "SELECT COUNT(*) AS n FROM peer_items WHERE sender = ?", of(who)),
    count(rig, "SELECT COUNT(*) AS n FROM peer_seen WHERE charged = 1 AND sender = ?", of(who)),
  ];
  /** What is kept of one sender, as rule 40 lists it: its row and each id with what it counts as, but for what was charged and its own key ids. */
  const keptOf = (rig: Rig, who: PeerPerson): unknown => ({
    row: rig.storage.sql.exec("SELECT calls, day, items, heard FROM peer_senders WHERE account = ?", of(who)).toArray(),
    ids: rig.storage.sql.exec("SELECT exp, held, kept FROM peer_seen WHERE sender = ? ORDER BY seq", of(who)).toArray(),
  });

  it("stores a pinned contact's hello though no test pair names it, opens it, and drops at open a kind with words from it", async () => {
    const [ana, ben, cat] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      const card = ben.card();
      rig.self.card = card;
      // Ana is a contact and in no test pair; Cat is in a test pair and no contact: both are admitted.
      rig.self.testPeers = [cat.id];
      await pinned(rig, ben, ana);
      const hello = ana.seal({ to: ben.account, card, at: rig.clock.now });
      expect(await rig.desk.put(ana.account, hello)).toEqual({ answer: "held" });
      expect(await rig.desk.put(ana.account, ana.seal({ to: ben.account, card, at: rig.clock.now, kind: "note", body: Uint8Array.of(1) }))).toEqual({
        answer: "held",
      });
      expect(await rig.desk.put(cat.account, cat.seal({ to: ben.account, card, at: rig.clock.now }))).toEqual({ answer: "held" });
      expect(storedOf(rig, ana)).toEqual([2, 2]);
      expect(storedOf(rig, cat)).toEqual([1, 1]);
      expect(rig.storage.kv.get("peers.totals")).toMatchObject({ items: 3 });
      // A pass opens Ana's hello and tells the devices; her note opens and is dropped, a kind this version admits from nobody. Cat has no pin: nothing of
      // hers opens, and her envelope waits.
      await release(rig, ben);
      await rig.desk.keysCame();
      expect(rig.told).toHaveLength(1);
      expect(rig.desk.frame()).toMatchObject({ notOpened: 1 });
      expect(storedOf(rig, ana)[0]).toBe(0);
      expect(storedOf(rig, cat)[0]).toBe(1);
      const hellos = rig.storage.sql.exec("SELECT sender FROM peer_hellos").toArray();
      expect(hellos.map((row) => b64(new Uint8Array(row.sender as ArrayBuffer)))).toEqual([ana.id]);
    });
  });

  it("answers and keeps a removed contact exactly as a stranger, and stores and charges nothing of either", async () => {
    const [ana, ben, cat] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      const card = ben.card();
      rig.self.card = card;
      // Ana was a contact and is removed; Cat never was. Each sends the same: one item, the same again, one too large, and past the day's 30.
      await pinned(rig, ben, ana);
      expect(await rig.desk.set({ type: "contacts_set", requestId: "r", list: "contacts", op: "remove", account: ana.id })).toMatchObject({ ok: true });
      const said = async (who: PeerPerson): Promise<string[]> => {
        const item = who.seal({ to: ben.account, card, at: rig.clock.now, exp: rig.clock.now + DAY });
        const answers = [await rig.desk.put(who.account, item), await rig.desk.put(who.account, item), await rig.desk.put(who.account, new Uint8Array(65_537))];
        for (let n = 0; n < 31; n += 1) {
          answers.push(await rig.desk.put(who.account, who.seal({ to: ben.account, card, at: rig.clock.now, exp: rig.clock.now + DAY })));
        }
        return answers.map((answer) => (answer.answer === "refused" ? `refused/${answer.code}` : answer.answer));
      };
      const fromAna = await said(ana);
      const fromCat = await said(cat);
      expect(fromAna).toEqual(fromCat);
      expect(fromAna.slice(0, 3)).toEqual(["held", "held", "refused/too_large"]);
      expect(fromAna.slice(3)).toEqual([...Array.from({ length: 29 }, () => "held"), "busy", "busy"]);
      expect(keptOf(rig, ana)).toEqual(keptOf(rig, cat));
      expect([storedOf(rig, ana), storedOf(rig, cat)]).toEqual([
        [0, 0],
        [0, 0],
      ]);
      expect(rig.storage.kv.get("peers.totals")).toBeUndefined();
    });
  });

  it("admits a contact no more once it is moved or changed, and a blocked one never, with the same answers as when it was admitted", async () => {
    const [ana, ben, cat, dan] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      const card = ben.card();
      rig.self.card = card;
      for (const who of [ana, cat, dan]) {
        await pinned(rig, ben, who);
      }
      // Dan is blocked: a contact and still nothing of his is stored or charged.
      rig.self.blocks = [dan.id];
      expect(await rig.desk.set({ type: "contacts_set", requestId: "b", list: "blocked", op: "add", account: dan.id })).toMatchObject({ ok: true });
      const put = (who: PeerPerson) => rig.desk.put(who.account, who.seal({ to: ben.account, card, at: rig.clock.now }));
      for (const who of [ana, cat, dan]) {
        expect(await put(who)).toEqual({ answer: "held" });
      }
      expect([storedOf(rig, ana), storedOf(rig, cat), storedOf(rig, dan)]).toEqual([
        [1, 1],
        [1, 1],
        [0, 0],
      ]);

      // Ana hands her line on to another identity: the next pass reads her record and makes her moved, whether or not anything of hers was stored. Cat's keys
      // don't match the ones Ben's device pinned: changed.
      const handed = ana.handOn(ana.person.current("peers").epoch + 1);
      rig.records.set(ana.id, { line: ana.line, card: handed.card });
      rig.clock.now += 11 * MINUTE;
      await release(rig, ben);
      await rig.desk.keysCame();
      rig.storage.sql.exec("UPDATE peer_contacts SET state = 'changed' WHERE account = ?", of(cat));
      expect(
        rig.storage.sql
          .exec("SELECT state FROM peer_contacts ORDER BY state")
          .toArray()
          .map((row) => row.state),
      ).toEqual(["changed", "moved", "ok"]);
      // Moved, changed or blocked, each is held as before, and nothing new of any is stored or charged.
      const before = [storedOf(rig, ana), storedOf(rig, cat), storedOf(rig, dan)];
      for (const who of [ana, cat, dan]) {
        expect(await put(who)).toEqual({ answer: "held" });
      }
      expect([storedOf(rig, ana), storedOf(rig, cat), storedOf(rig, dan)]).toEqual(before);

      // Unblocked, Dan is a contact neither moved nor changed: admitted again from his next item, and what he sent while blocked stays unstored.
      rig.self.blocks = [];
      expect(await rig.desk.set({ type: "contacts_set", requestId: "u", list: "blocked", op: "remove", account: dan.id })).toMatchObject({ ok: true });
      expect(await put(dan)).toEqual({ answer: "held" });
      expect(storedOf(rig, dan)).toEqual([1, 1]);
    });
  });

  it("answers and keeps a contact, a removed one, one never linked and a blocked one, pin kept or removed, the same past its held bytes over days, with passes opening the contact's", async () => {
    const [ben, x] = [await PeerPerson.make(), await PeerPerson.make()];
    const pin = ben.pinFor(x, x.card());
    const card = ben.card();
    // Noon of the next day, ahead of the wall clock as an hour ahead is, at the same time of day on every run: the runs count days from midnight, so a
    // start an hour before one (a run at 23:00 UTC) made its first day an hour long and one more item opened.
    const start = (Math.floor(Date.now() / DAY) + 1) * DAY + 12 * HOUR;
    type How = "contact" | "removed" | "never" | "blocked" | "unlinked";
    /**
     * How Ben's device stands to X: pinned, pinned and removed, never pinned, pinned and blocked, or blocked as a device blocks a contact (rule 58), which
     * removes the pin in the same step.
     */
    const link = async (rig: Rig, how: How): Promise<void> => {
      const tell = (list: "contacts" | "blocked", op: "add" | "remove") =>
        rig.desk.set({ type: "contacts_set", requestId: "s", list, op, account: x.id, ...(list === "contacts" && op === "add" ? { pin: b64(pin) } : {}) });
      const steps: readonly (readonly ["contacts" | "blocked", "add" | "remove"])[] = {
        contact: [["contacts", "add"]] as const,
        removed: [
          ["contacts", "add"],
          ["contacts", "remove"],
        ] as const,
        never: [] as const,
        blocked: [
          ["contacts", "add"],
          ["blocked", "add"],
        ] as const,
        unlinked: [
          ["contacts", "add"],
          ["blocked", "add"],
          ["contacts", "remove"],
        ] as const,
      }[how];
      rig.self.blocks = how === "blocked" || how === "unlinked" ? [x.id] : [];
      for (const [list, op] of steps) {
        expect(await tell(list, op)).toMatchObject({ ok: true });
      }
    };
    const long = x.person.crypto.writeItemBody({ kind: "request", members: { text: "a".repeat(59_900) } });
    if (!long.ok) {
      throw new Error(long.code);
    }
    const short = new Uint8Array();
    /** Five days of 30 long items from X, each living 6 days, and a pass at the end of each day: past the bytes X may hold at once on its fourth day. */
    const run = (how: How) =>
      rigged(ben.account, ben.person.heads, async (rig) => {
        rig.clock.now = start;
        rig.self.card = card;
        rig.records.set(x.id, { line: x.line, card: x.card() });
        await link(rig, how);
        const said: string[] = [];
        const held: number[] = [];
        const shorter: string[] = [];
        for (let day = 0; day < 5; day += 1) {
          for (let n = 0; n < 31; n += 1) {
            rig.clock.now += MINUTE;
            const answer = await rig.desk.put(
              x.account,
              x.seal({ to: ben.account, card, kind: "request", body: long.body, at: rig.clock.now, exp: rig.clock.now + 6 * DAY }),
            );
            said.push(answer.answer);
          }
          // Where a long item no longer fits a short one still may.
          const last = x.seal({ to: ben.account, card, kind: "hello", body: short, at: rig.clock.now, exp: rig.clock.now + 6 * DAY });
          shorter.push((await rig.desk.put(x.account, last)).answer);
          // A pass each day, as Ben's phone would release one: it opens what a contact's Sylo stored, and reaches the ids of every pinned sender.
          await release(rig, ben);
          await rig.desk.keysCame();
          held.push(
            Number(
              rig.storage.sql
                .exec("SELECT COUNT(*) AS n FROM peer_seen WHERE sender = ? AND exp > ?", x.account.buffer.slice(0) as ArrayBuffer, rig.clock.now)
                .one().n,
            ),
          );
          rig.clock.now = (Math.floor(rig.clock.now / DAY) + 1) * DAY + HOUR;
        }
        const sender = x.account.buffer.slice(0) as ArrayBuffer;
        return {
          said,
          shorter,
          held,
          opened: Number(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_opened WHERE sender = ?", sender).one().n),
          row: rig.storage.sql.exec("SELECT calls, day, items, heard FROM peer_senders WHERE account = ?", sender).toArray(),
          ids: rig.storage.sql.exec("SELECT exp, held, size FROM peer_seen WHERE sender = ? ORDER BY seq", sender).toArray(),
        };
      });
    const contact = await run("contact");
    // The contact's items were opened, every day's; and on the fourth day it reached the 6553600 bytes it may hold at once, opened or not.
    const fit = Math.floor(6_553_600 / Number(contact.ids[0]?.size));
    expect(fit).toBeGreaterThan(90);
    expect(fit).toBeLessThan(120);
    expect(contact.opened).toBe(fit + 2);
    expect(contact.shorter).toEqual(["busy", "busy", "busy", "held", "held"]);
    const day = (n: number) => contact.said.slice(n * 31, (n + 1) * 31);
    expect(day(0)).toEqual([...Array.from({ length: 30 }, () => "held"), "busy"]);
    expect(day(3)).toEqual([...Array.from({ length: fit - 90 }, () => "held"), ...Array.from({ length: 121 - fit }, () => "busy")]);
    expect(day(4)).toEqual(Array.from({ length: 31 }, () => "busy"));
    for (const how of ["removed", "never", "blocked", "unlinked"] as const) {
      const other = await run(how);
      expect(other.opened, how).toBe(0);
      expect({ ...other, opened: 0 }, how).toEqual({ ...contact, opened: 0 });
    }
  });
});

describe.skipIf(testBuild() === undefined)("what the fourth review found", { timeout: 120_000 }, () => {
  const contactRow = (rig: Rig): Record<string, unknown> | undefined =>
    rig.storage.sql.exec("SELECT walked_n, hex(pin) AS pin, asked FROM peer_contacts").toArray()[0];

  it("tells the devices of an id it takes whether or not the envelope was kept: as often for a blocked or unadmitted sender as for an admitted one", async () => {
    const [ana, ben, cat, dan] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      // Ana is admitted, Cat is admitted and blocked, Dan is in no test pair.
      rig.self.testPeers = [ana.id, cat.id];
      rig.self.blocks = [cat.id];
      await rig.desk.activate();
      const card = ben.card();
      const told: number[] = [];
      for (const who of [ana, cat, dan]) {
        const before = rig.changes;
        expect(await rig.desk.put(who.account, who.seal({ to: ben.account, card, at: rig.clock.now }))).toEqual({ answer: "held" });
        told.push(rig.changes - before);
      }
      expect(told).toEqual([1, 1, 1]);
      // Only Ana's envelope was kept.
      expect(Number(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_items").one().n)).toBe(1);
    });
  });

  it("counts toward a pass due every id no pass has reached of a sender with a pin, stored or not, and reaches a blocked sender's at that pass", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      // Ana is pinned and blocked: nothing of hers is stored, and her ids are still what a pass comes due for.
      rig.self.testPeers = [ana.id];
      await pinned(rig, ben, ana);
      rig.self.blocks = [ana.id];
      expect(await rig.desk.set({ type: "contacts_set", requestId: "b", list: "blocked", op: "add", account: ana.id })).toMatchObject({ ok: true });
      for (let n = 0; n < 3; n += 1) {
        expect(await rig.desk.put(ana.account, ana.seal({ to: ben.account, card: ben.card(), at: rig.clock.now }))).toEqual({ answer: "held" });
      }
      expect([rig.desk.frame().openable, Number(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_items").one().n)]).toEqual([3, 0]);
      await release(rig, ben);
      await rig.desk.keysCame();
      // The pass reached all three, as it would have reached three stored ones, and opened nothing.
      expect([rig.desk.frame().openable, rig.told.length]).toEqual([0, 0]);
      // Reached, and each still counts as held for Ana until its `exp`.
      expect(rig.storage.sql.exec("SELECT held, kept FROM peer_seen").toArray()).toEqual(Array.from({ length: 3 }, () => ({ held: 1, kept: 0 })));
    });
  });

  it("writes no answer of a contact's record over a row a device changed while the read was out", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      rig.self.card = ana.card();
      const first = ana.pinFor(ben, ben.card());
      expect(await rig.desk.set({ type: "contacts_set", requestId: "p1", list: "contacts", op: "add", account: ben.id, pin: b64(first) })).toMatchObject({
        ok: true,
      });
      // Ben's line gains a statement. A send asks for his record, and the read is out.
      ben.restate();
      rig.records.set(ben.id, { line: ben.line, card: ben.card() });
      const gate = Promise.withResolvers<void>();
      rig.record.wait = gate.promise;
      await release(rig, ana);
      const sending = send(rig, ben);
      await vi.waitFor(() => expect(rig.record.asked).toBe(1));
      // Meanwhile a device signs the pin past the new statement, and the backend's answer, when it comes, is a stale one, of the first statement alone.
      const second = ana.pinFor(ben, ben.card(), ana.pinned(first));
      expect(await rig.desk.set({ type: "contacts_set", requestId: "p2", list: "contacts", op: "add", account: ben.id, pin: b64(second) })).toMatchObject({
        ok: true,
      });
      const pinnedAt = contactRow(rig);
      expect(pinnedAt).toMatchObject({ walked_n: 1 });
      rig.records.set(ben.id, { line: ben.line.slice(0, 1), card: ben.card() });
      gate.resolve();
      await sending;
      // The row the second pin made stands: the walk doesn't go back to where the read began.
      expect(contactRow(rig)).toMatchObject({ walked_n: 1, pin: (pinnedAt as { pin: string }).pin });
    });
  });

  it("asks for the record at once when a pin ahead of the walk drops the statements that check a card", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      rig.self.card = ana.card();
      const first = ana.pinFor(ben, ben.card());
      expect(await rig.desk.set({ type: "contacts_set", requestId: "p1", list: "contacts", op: "add", account: ben.id, pin: b64(first) })).toMatchObject({
        ok: true,
      });
      rig.records.set(ben.id, { line: ben.line, card: ben.card() });
      await release(rig, ana);
      expect(await send(rig, ben)).toMatchObject({ result: "sent" });
      expect(rig.record.asked).toBe(1);
      // A minute on, a device pins Ben past a statement the Sylo never walked: what it held to check his card with is gone with the old pin.
      ben.restate();
      rig.records.set(ben.id, { line: ben.line, card: ben.card() });
      const second = ana.pinFor(ben, ben.card(), ana.pinned(first));
      rig.clock.now += MINUTE + 1;
      expect(await rig.desk.set({ type: "contacts_set", requestId: "p2", list: "contacts", op: "add", account: ben.id, pin: b64(second) })).toMatchObject({
        ok: true,
      });
      expect(contactRow(rig)).toMatchObject({ walked_n: 1, asked: null });
      // Ben's epoch turns, and his Sylo answers the next send `stale_key` with no card: the record is read again at once, well inside the ten minutes,
      // and the item goes to the newer card. Kept from the first read, the time would have held the read off, and the send would have ended waiting.
      const newer = ben.turn();
      rig.records.set(ben.id, { line: ben.line, card: newer });
      rig.answers.push({ answer: "stale_key" });
      await release(rig, ana);
      expect(await send(rig, ben)).toMatchObject({ result: "sent" });
      expect(rig.record.asked).toBe(2);
    });
  });

  it("takes no rotation count it doesn't have for 0: a count read later is no rotation, and the contacts stay", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ben.account, ben.person.heads, async (rig) => {
      await pinned(rig, ben, ana);
      rig.storage.kv.delete("peers.rotations");
      // No chain pinned and no count kept: the keys know of no rotation, and the desk writes nothing.
      const rotations = vi.spyOn(rig.keys, "rotations").mockReturnValue(undefined);
      expect(rig.desk.frame()).toMatchObject({ contacts: 1 });
      expect(rig.storage.kv.get("peers.rotations")).toBeUndefined();
      // The chain is read, and it has rotated once before any of this: the pin was signed after, and stays.
      rotations.mockReturnValue(1);
      expect(rig.desk.frame()).toMatchObject({ contacts: 1 });
      expect(rig.storage.kv.get("peers.rotations")).toBe(1);
      rotations.mockRestore();
    });
  });
});

describe.skipIf(testBuild() === undefined)("what the fifth review found", { timeout: 120_000 }, () => {
  const stateOf = (rig: Rig): unknown => rig.storage.sql.exec("SELECT state FROM peer_contacts").one().state;

  it("sends nothing more to a contact marked moved while the route was out, and a walk never mends a move", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      rig.self.card = ana.card();
      await pinned(rig, ana, ben);
      await release(rig, ana);
      expect(await send(rig, ben)).toMatchObject({ result: "sent" });
      // The next send is answered `stale_key`, after a wait in which Ben's contact was marked moved.
      const gate = Promise.withResolvers<void>();
      rig.route.wait = gate.promise;
      rig.answers.push({ answer: "stale_key" });
      await release(rig, ana);
      const sending = send(rig, ben);
      await vi.waitFor(() => expect(rig.calls).toHaveLength(2));
      rig.storage.sql.exec("UPDATE peer_contacts SET state = 'moved'");
      gate.resolve();
      expect(await sending).toMatchObject({ result: "contact_moved" });
      expect(rig.calls).toHaveLength(2);
      // His line goes on, and a pass comes: the record of a moved contact is read no more, so nothing walks it back to `ok` or `ahead`.
      ben.restate();
      rig.records.set(ben.id, { line: ben.line, card: ben.card() });
      const asked = rig.record.asked;
      rig.clock.now += 11 * MINUTE;
      await release(rig, ana);
      await rig.desk.keysCame();
      expect(await send(rig, ben)).toMatchObject({ result: "contact_moved" });
      expect([stateOf(rig), rig.record.asked]).toEqual(["moved", asked]);
    });
  });

  it("asks a device for the secret again when it went while a send waited on the record, and keeps the next release past the pass it starts", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      rig.self.card = ana.card();
      await pinned(rig, ana, ben);
      const gate = Promise.withResolvers<void>();
      rig.record.wait = gate.promise;
      await release(rig, ana);
      const sending = send(rig, ben);
      await vi.waitFor(() => expect(rig.record.asked).toBe(1));
      // The sub-intent's own minute runs out while the record is out: no timer of the desk's dropped it, it is simply past its `exp`.
      rig.clock.now += MINUTE + 1;
      gate.resolve();
      const rekeys = rig.rekeys;
      expect(await sending).toMatchObject({ result: "no_keys" });
      expect(rig.rekeys).toBe(rekeys + 1);
      // The device answers with a new sub-intent. Its pass ends, and the secret stays for the send the device makes next.
      await release(rig, ana);
      await rig.desk.keysCame();
      expect(rig.keys.peersHeld()).toBeDefined();
      expect(await send(rig, ben)).toMatchObject({ result: "sent" });
    });
  });

  it("seals nothing to a contact marked moved while the record a send asked for was out", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      rig.self.card = ana.card();
      await pinned(rig, ana, ben);
      const gate = Promise.withResolvers<void>();
      rig.record.wait = gate.promise;
      await release(rig, ana);
      const sending = send(rig, ben);
      await vi.waitFor(() => expect(rig.record.asked).toBe(1));
      rig.storage.sql.exec("UPDATE peer_contacts SET state = 'moved'");
      gate.resolve();
      expect(await sending).toMatchObject({ result: "contact_moved" });
      expect(rig.calls).toHaveLength(0);
    });
  });

  it("forgets a second release a minute after it came, not at the first's minute", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      rig.self.card = ana.card();
      await pinned(rig, ana, ben);
      // A send answered `no_keys`: the secret a device then releases is kept past the pass's end, for that send.
      expect(await send(rig, ben)).toMatchObject({ result: "no_keys" });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        await release(rig, ana);
        await rig.desk.keysCame();
        expect(rig.keys.peersHeld()).toBeDefined();
        vi.advanceTimersByTime(30_000);
        rig.clock.now += 30_000;
        await release(rig, ana);
        await rig.desk.keysCame();
        // 65 s after the first release, 35 s after the second: the second still stands.
        vi.advanceTimersByTime(35_000);
        expect(rig.keys.peersHeld()).toBeDefined();
        vi.advanceTimersByTime(26_000);
        expect(rig.keys.peersHeld()).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("answers a send when the account's own read can't be taken: the read is logged as failed and what was kept stays", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      rig.self.card = ana.card();
      await pinned(rig, ana, ben);
      const kv = rig.storage.kv;
      const put = kv.put.bind(kv);
      const failing = vi.spyOn(kv, "put").mockImplementation((key: string, value: unknown) => {
        if (key === "peers.self") {
          throw new Error("storage refused the write");
        }
        put(key, value);
      });
      try {
        expect(await send(rig, ben)).toMatchObject({ result: "standing_unknown" });
      } finally {
        failing.mockRestore();
      }
      // The next read, past its retry time, is taken, and the send goes on to the keys.
      rig.clock.now += MINUTE;
      expect(await send(rig, ben)).toMatchObject({ result: "no_keys" });
    });
  });

  it("trims a blocked list past 5000 oldest first, and never a device's block of the last minute", async () => {
    const [ana] = [await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      const name = (n: number): Uint8Array => {
        const account = new Uint8Array(32);
        new DataView(account.buffer).setUint32(0, n);
        return account;
      };
      const sql = rig.storage.sql;
      // 5000 entries the backend's list gave, and one a device made a moment ago, whose account sorts after all of them.
      for (let n = 1; n <= 5000; n += 1) {
        sql.exec("INSERT INTO peer_lists (list, account, changed, gone) VALUES ('blocked', ?, 0, 0)", name(n).buffer);
      }
      const recent = new Uint8Array(32).fill(255);
      sql.exec("INSERT INTO peer_lists (list, account, changed, gone) VALUES ('blocked', ?, ?, 0)", recent.buffer, rig.clock.now - 1000);
      rig.self.blocks = [...Array.from({ length: 5000 }, (_, n) => b64(name(n + 1))), b64(recent)];
      await rig.desk.activate();
      expect(Number(sql.exec("SELECT COUNT(*) AS n FROM peer_lists WHERE list = 'blocked'").one().n)).toBe(5000);
      expect(sql.exec("SELECT changed FROM peer_lists WHERE account = ?", recent.buffer).toArray()).toHaveLength(1);
    });
  });
});

describe.skipIf(testBuild() === undefined)("the secret's use count", { timeout: 120_000 }, () => {
  it("is not counted down by a send that began before the secret was reset: a pass that began after keeps what it opens with", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    // The desk's one timer is the test's to move; the clock the desk reads is the rig's own.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await rigged(ana.account, ana.person.heads, async (rig) => {
      rig.self.card = ana.card();
      rig.self.testPeers = [ben.id];
      rig.records.set(ben.id, { line: ben.line, card: ben.card() });
      const pin = b64(ana.pinFor(ben, ben.card()));
      expect(await rig.desk.set({ type: "contacts_set", requestId: "p", list: "contacts", op: "add", account: ben.id, pin })).toMatchObject({ ok: true });
      // A send under the first release, held at the route.
      const first = Promise.withResolvers<void>();
      rig.route.wait = first.promise;
      await release(rig, ana);
      const early = send(rig, ben, true, {});
      await vi.waitFor(() => expect(rig.calls).toHaveLength(1));
      expect(rig.keys.peersHeld()).toBeDefined();
      // A pass comes and goes beside it, which starts the minute's timer; the send is still out when the minute is up, and the secret is reset under it.
      await rig.desk.keysCame();
      expect(rig.keys.peersHeld()).toBeDefined();
      vi.advanceTimersByTime(60_000);
      expect(rig.keys.peersHeld()).toBeUndefined();
      // It is released again, for a pass that waits on Ben's record.
      const newer = ben.turn();
      rig.records.set(ben.id, { line: ben.line, card: newer });
      expect(await rig.desk.put(ben.account, ben.seal({ to: ana.account, card: ana.card(), at: rig.clock.now }))).toEqual({ answer: "held" });
      const record = Promise.withResolvers<void>();
      rig.record.wait = record.promise;
      rig.clock.now += 10 * MINUTE + 1;
      await release(rig, ana);
      const pass = rig.desk.keysCame();
      await vi.waitFor(() => expect(rig.record.asked).toBe(2));
      // The early send ends now. It began before the reset: the pass's count is not its to lower, and the secret stays.
      first.resolve();
      expect(await early).toMatchObject({ result: "sent" });
      expect(rig.keys.peersHeld()).toBeDefined();
      record.resolve();
      await pass;
      expect(rig.told).toHaveLength(1);
      expect(rig.keys.peersHeld()).toBeUndefined();
    }).finally(() => vi.useRealTimers());
  });
});

// Rule 40 through the real desk: the property of ./peers-indistinct.test.ts, which runs a model of the mailbox, run here against the desk itself with real
// seals, a real chain whose `peers` epoch turns, real pins and real opening passes. Fewer sequences, since each call costs a seal and a transaction.
describe.skipIf(testBuild() === undefined)(
  "a sender that is blocked or not admitted, over random sequences through the real desk",
  { timeout: 900_000 },
  () => {
    type Who = "x" | "h" | "g";
    type Step =
      | { readonly do: "put"; readonly who: Who; readonly id: Uint8Array; readonly life: number; readonly back: boolean }
      | { readonly do: "junk"; readonly who: Who; readonly large: boolean }
      | { readonly do: "block" | "unblock"; readonly who: "h" | "g" | "stranger" }
      | { readonly do: "pass"; readonly secret: "current" | "previous" | "none" }
      | { readonly do: "turn" | "midnight" | "frame" }
      // X's own `peers` epoch turns (a newer card), or X hands its line on to another identity: Ben's Sylo learns of it only from X's record.
      | { readonly do: "xturn" | "xhand" }
      | { readonly do: "wait"; readonly ms: number }
      | { readonly do: "outage"; readonly down: boolean };

    /** A small seeded generator (mulberry32), as ./peers-indistinct.test.ts has it: a seed names its sequence. */
    function seeded(seed: number): () => number {
      let state = seed >>> 0;
      return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let mixed = state;
        mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
      };
    }

    interface Plan {
      readonly steps: readonly Step[];
      readonly pinX: boolean;
      readonly pinH: boolean;
    }

    function plan(seed: number, length: number): Plan {
      const random = seeded(seed);
      const pick = (below: number): number => Math.floor(random() * below);
      const chance = (p: number): boolean => random() < p;
      const sent: Record<Who, Uint8Array[]> = { x: [], h: [], g: [] };
      let handed = false;
      const fresh = (who: Who): Step => {
        const id = Uint8Array.from({ length: 16 }, () => pick(256));
        sent[who].push(id);
        return { do: "put", who, id, life: [HOUR, DAY, 7 * DAY, 7 * DAY][pick(4)] ?? DAY, back: chance(0.1) };
      };
      const again = (who: Who): Step => {
        const id = sent[who][pick(sent[who].length)];
        return id === undefined ? fresh(who) : { do: "put", who, id, life: DAY, back: false };
      };
      /** What can come next, each with its share of the steps, and the steps it adds beside one of the two other senders. */
      const kinds: readonly (readonly [share: number, add: (other: "h" | "g") => Step[]])[] = [
        [0.3, () => [fresh("x")]],
        [0.1, () => [again("x")]],
        // Past X's day: 30 new ids and a few more.
        [0.04, () => Array.from({ length: 33 }, () => fresh("x"))],
        [0.03, () => [{ do: "junk", who: "x", large: chance(0.5) }]],
        [0.13, (other) => [fresh(other)]],
        [0.03, (other) => [again(other)]],
        // Ben blocks and unblocks OTHER accounts: never X, whose flag is what the runs differ in.
        [0.05, () => [{ do: chance(0.6) ? "block" : "unblock", who: (["h", "g", "stranger"] as const)[pick(3)] ?? "g" }]],
        [0.1, () => [{ do: "pass", secret: (["current", "current", "current", "previous", "none"] as const)[pick(5)] ?? "current" }]],
        [0.02, () => [{ do: "turn" }]],
        [0.02, () => [{ do: "frame" }]],
        // X turns its card, or once hands its line on: a record read then makes X's contact moved, which must come about whether X was stored or not.
        [0.015, () => [{ do: "xturn" }]],
        [
          0.006,
          () => {
            const first = !handed;
            handed = true;
            return first ? [{ do: "xhand" }] : [];
          },
        ],
        [0.08, () => [{ do: "wait", ms: (pick(25) + 1) * MINUTE }]],
        [0.05, () => [{ do: "wait", ms: (pick(10) + 1) * HOUR }]],
        [0.025, () => [{ do: "midnight" }]],
        [0.01, () => [{ do: "wait", ms: (pick(2) + 1) * DAY }]],
        // The read of Ben's own account fails for a while, long enough for what he last read to go stale.
        [0.015, (other) => [{ do: "outage", down: true }, { do: "wait", ms: 11 * MINUTE }, fresh("x"), fresh(other), { do: "outage", down: false }]],
      ];
      const steps: Step[] = [];
      while (steps.length < length) {
        let roll = random();
        const other = (["h", "g"] as const)[pick(2)] ?? "h";
        const chosen = kinds.find(([share]) => {
          roll -= share;
          return roll < 0;
        });
        const add = (chosen ?? kinds.at(-1))?.[1];
        steps.push(...(add === undefined ? [] : add(other)));
      }
      return { steps, pinX: chance(0.7), pinH: chance(0.5) };
    }

    interface Played {
      /** Every `peerPut`'s answer, in order, with whose it was. */
      readonly said: readonly string[];
      /** What is kept of X at the end: its row and its ids, with what each counts as. Nothing of what was charged, and no key id, which is each run's own. */
      readonly kept: unknown;
      /** Which of X's ids a pass reached, and X's contact: alike for X blocked or not, and with no pin for an unadmitted X, compared for a blocked one. */
      readonly reach: unknown;
      /** How many items opened and were told to Ben's devices, and how many ids of X stopped counting as held before their `exp`. */
      readonly opened: number;
      readonly freed: number;
      /** The count Ben's devices release the secret by (`openable`), after every step, with how many times they had been told: whether a pass comes due. */
      readonly due: readonly string[];
    }

    /** The people of one run, and what a step is done with. */
    interface Cast {
      readonly rig: Rig;
      readonly ben: PeerPerson;
      readonly accounts: Readonly<Record<Who, Uint8Array>>;
      readonly sealers: Readonly<Record<Who, PeerPerson>>;
      readonly names: Readonly<Record<"h" | "g" | "stranger", string>>;
      /** Ben's card of an epoch, made once. */
      card(epoch: number): Uint8Array;
      readonly said: string[];
    }

    const word = (who: Who, answer: PeerAnswer): string => `${who} ${answer.answer}${answer.answer === "refused" ? `/${answer.code}` : ""}`;

    /** A `peerPut`, of a sealed item or of bytes that are none. */
    async function putOne(cast: Cast, step: Extract<Step, { do: "put" | "junk" }>): Promise<void> {
      const { rig, ben } = cast;
      const from = cast.accounts[step.who];
      if (step.do === "junk") {
        cast.said.push(word(step.who, await rig.desk.put(from, new Uint8Array(step.large ? 65_537 : 300))));
        return;
      }
      const epoch = ben.person.current("peers").epoch;
      const envelope = cast.sealers[step.who].seal({
        from,
        to: ben.account,
        card: cast.card(step.back && epoch > 1 ? epoch - 1 : epoch),
        id: step.id,
        // A quarter of the items are near the longest there may be, whatever they hold: the bytes are counted alike for every sender.
        body: new Uint8Array((step.id[0] ?? 0) < 64 ? 60_000 : 0),
        at: rig.clock.now,
        exp: rig.clock.now + step.life,
      });
      cast.said.push(word(step.who, await rig.desk.put(from, envelope)));
    }

    /** A device of Ben's blocks or unblocks an account: it writes the backend's list and tells the Sylo in the same step (rule 45). */
    async function listed(cast: Cast, step: Extract<Step, { do: "block" | "unblock" }>): Promise<void> {
      const { rig } = cast;
      const who = cast.names[step.who];
      const others = rig.self.blocks.filter((each) => each !== who);
      rig.self.blocks = step.do === "block" ? [...others, who] : others;
      await rig.desk.set({ type: "contacts_set", requestId: "s", list: "blocked", op: step.do === "block" ? "add" : "remove", account: who });
    }

    /**
     * An opening pass, under the secret of Ben's current epoch, of the one before it, or under none: as a device asks for one, only while the lists' frame
     * says a pass would come to something.
     */
    async function passed(cast: Cast, step: Extract<Step, { do: "pass" }>): Promise<void> {
      if (cast.rig.desk.frame().openable === 0) {
        return;
      }
      const epoch = cast.ben.person.current("peers").epoch;
      if (step.secret !== "none") {
        await release(cast.rig, cast.ben, step.secret === "previous" && epoch > 1 ? epoch - 1 : epoch);
      }
      await cast.rig.desk.keysCame();
    }

    /** One step of a plan against the desk. */
    async function act(cast: Cast, step: Step): Promise<void> {
      const { rig } = cast;
      switch (step.do) {
        case "put":
        case "junk":
          return putOne(cast, step);
        case "block":
        case "unblock":
          return listed(cast, step);
        case "pass":
          return passed(cast, step);
        case "turn":
          cast.ben.turn();
          return;
        case "xturn": {
          const x = cast.sealers.x;
          rig.records.set(x.id, { line: x.line, card: x.turn() });
          return;
        }
        case "xhand": {
          const x = cast.sealers.x;
          const handed = x.handOn(x.person.current("peers").epoch + 1);
          rig.records.set(x.id, { line: x.line, card: handed.card });
          return;
        }
        case "frame":
          rig.desk.frame();
          return;
        case "midnight":
          rig.clock.now = (Math.floor(rig.clock.now / DAY) + 1) * DAY + 1;
          return;
        case "wait":
          rig.clock.now += step.ms;
          return;
        default:
          rig.self.down = step.down;
      }
    }

    /** The cast of one run: X as its flag stands, Ben, a helper with keys and one without. */
    function castOf(
      rig: Rig,
      people: { readonly x: PeerPerson; readonly ben: PeerPerson; readonly h: PeerPerson },
      flag: "blocked" | "plain" | "unadmitted",
    ): Cast {
      const { x, ben, h } = people;
      const g = new Uint8Array(32).fill(77);
      rig.self.testPeers = [h.id, b64(g), ...(flag === "unadmitted" ? [] : [x.id])];
      rig.self.blocks = flag === "blocked" ? [x.id] : [];
      const cards = new Map<number, Uint8Array>();
      return {
        rig,
        ben,
        accounts: { x: x.account, h: h.account, g },
        // The third sender is an account no person here holds: its items are sealed by H's keys, which the store never looks at.
        sealers: { x, h, g: h },
        names: { h: h.id, g: b64(g), stranger: b64(new Uint8Array(32).fill(78)) },
        card: (epoch) => {
          const card = cards.get(epoch) ?? ben.card(epoch);
          cards.set(epoch, card);
          return card;
        },
        said: [],
      };
    }

    /** One run of a plan in a fresh Sylo of a fresh Ben, from the same moment of the clock. */
    async function play(made: Plan, start: number, flag: "blocked" | "plain" | "unadmitted", pinX: boolean = made.pinX): Promise<Played> {
      const [x, ben, h] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
      return rigged(ben.account, ben.person.heads, async (rig) => {
        rig.clock.now = start;
        const cast = castOf(rig, { x, ben, h }, flag);
        for (const who of [...(pinX ? [x] : []), ...(made.pinH ? [h] : [])]) {
          await pinned(rig, ben, who);
        }
        const due: string[] = [];
        for (const step of made.steps) {
          await act(cast, step);
          // The count a pass comes due by, and how many times the devices were told: work a put does at the moment it answers.
          due.push(`${rig.desk.frame().openable}/${rig.changes}`);
        }
        rig.desk.frame();
        const sender = x.account.buffer.slice(0) as ArrayBuffer;
        const sql = rig.storage.sql;
        return {
          said: cast.said,
          due,
          opened: rig.told.length,
          freed: Number(sql.exec("SELECT COUNT(*) AS n FROM peer_seen WHERE sender = ? AND kept = 0", sender).one().n),
          kept: {
            row: sql.exec("SELECT calls, day, items, heard FROM peer_senders WHERE account = ?", sender).toArray(),
            ids: sql.exec("SELECT hex(id) AS id, exp, held, size FROM peer_seen WHERE sender = ? ORDER BY id", sender).toArray(),
          },
          reach: {
            // Which of X's ids a pass reached: the receiver's own work, which rests on X's pin and Ben's keys, never on X's flag.
            ids: sql.exec("SELECT hex(id) AS id, kept FROM peer_seen WHERE sender = ? ORDER BY id", sender).toArray(),
            // What Ben's Sylo made of X's contact: a record read for X comes about alike whether X's items were stored or not.
            contact: sql.exec("SELECT state FROM peer_contacts WHERE account = ?", sender).toArray(),
          },
        };
      });
    }

    /** Two runs that differ in X's flag alone, step for step. */
    function alike(name: string, other: Played, base: Played): void {
      // Everyone's answers, X's among them: with three senders no shared total is reached, so nothing shows through.
      expect(other.said, `${name}: the answers`).toEqual(base.said);
      expect(other.kept, `${name}: what is kept of X`).toEqual(base.kept);
      // What a pass reached of X, and whether a pass came due after every step, are the same too.
      expect(other.reach, `${name}: what a pass reached`).toEqual(base.reach);
      expect(other.due, `${name}: a pass due`).toEqual(base.due);
    }

    it("answers X the same, and keeps the same of X, whichever way its flag stands: 30 sequences of some days each, three or four runs of each", async () => {
      const words = new Set<string>();
      let [opened, freed, moved] = [0, 0, 0];
      for (let seed = 1; seed <= 30; seed += 1) {
        const made = plan(seed, 150);
        // An hour ahead of the wall clock, so whatever a run stamps with the real time (a head, a card, a line) is in every run's past alike.
        const start = Date.now() + HOUR;
        const plain = await play(made, start, "plain");
        // An unadmitted X has no pin: from 1.6 a pin of a contact neither moved nor changed admits it (rule 38), so X pinned outside the test pairs would be
        // admitted, and the run would compare admitted with admitted. It is compared with a plain run whose X, in a test pair, has no pin either: the two
        // differ in admission alone. (A pin makes a pass come due for X's ids, and a pass reads newer heads, which changes what anyone is told `stale_key`;
        // that is the receiver's pin, not X's flag.)
        const unpinned = made.pinX ? await play(made, start, "plain", false) : plain;
        const runs = [
          ["blocked", await play(made, start, "blocked"), plain],
          ["unadmitted", await play(made, start, "unadmitted", false), unpinned],
        ] as const;
        for (const [flag, other, base] of runs) {
          alike(`seed ${seed}, X ${flag}`, other, base);
          freed += other.freed;
        }
        opened += plain.opened;
        moved += JSON.stringify(plain.reach).includes('"state":"moved"') ? 1 : 0;
        for (const each of plain.said) {
          words.add(each);
        }
      }
      // The sequences reached what they are for: X was taken, told `busy`, told `stale_key` and refused, in runs that agreed on every one.
      expect([...words].filter((each) => each.startsWith("x ")).sort()).toEqual([
        "x busy",
        "x held",
        "x refused/bad_envelope",
        "x refused/too_large",
        "x stale_key",
      ]);
      // And the passes did open items, and did reach ids of a blocked or unadmitted X, with nothing of X's stored.
      expect(opened).toBeGreaterThan(50);
      // And X's contact was made moved by a read of its record in some of them, in every run alike.
      expect(moved).toBeGreaterThan(0);
      expect(freed).toBeGreaterThan(50);
    });
  },
);

describe.skipIf(testBuild() === undefined)("why the secret was released (the people spec, rule 67)", { timeout: 120_000 }, () => {
  /** What is kept of every sender, whole: a release to send changes none of it. */
  const senders = (rig: Rig): unknown =>
    ["peer_seen", "peer_items", "peer_opened", "peer_senders", "peer_hellos"].map((table) => rig.storage.sql.exec(`SELECT * FROM ${table}`).toArray());

  it("a send release opens nothing, reaches no id and changes nothing kept of a sender; an open one then opens it", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      rig.self.card = ana.card();
      await pinned(rig, ana, ben);
      expect(await rig.desk.put(ben.account, ben.seal({ to: ana.account, card: ana.card() }))).toEqual({ answer: "held" });
      // Without `core` a release would open nothing, so none is asked for yet.
      expect(rig.desk.waits()).toEqual({ send: false, open: false });
      await sessionKeys(rig, ana);
      expect(rig.desk.waits()).toEqual({ send: false, open: true });
      const before = senders(rig);
      const asked = rig.record.asked;
      await release(rig, ana, undefined, "send");
      await rig.desk.keysCame("send");
      expect(rig.told).toEqual([]);
      expect(senders(rig)).toEqual(before);
      expect(rig.record.asked).toBe(asked);
      // Nothing waited to be sent, so the secret went at once, and what waits to be opened still does.
      expect(rig.keys.peersHeld()).toBeUndefined();
      expect(rig.desk.waits()).toEqual({ send: false, open: true });
      await release(rig, ana, undefined, "open");
      await rig.desk.keysCame("open");
      expect(rig.told).toHaveLength(1);
      expect(rig.desk.waits()).toEqual({ send: false, open: false });
    });
  });

  it("a pass whose own release ended opens nothing more under a send release that came meanwhile", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      rig.self.card = ana.card();
      await pinned(rig, ana, ben);
      const envelope = ben.seal({ to: ana.account, card: ana.card() });
      expect(await rig.desk.put(ben.account, envelope)).toEqual({ answer: "held" });
      // The pass waits for the sender's record while its minute runs out, and a send release comes in it.
      rig.clock.now += 11 * MINUTE;
      let answered = (): void => undefined;
      rig.record.wait = new Promise((resolve) => {
        answered = resolve;
      });
      await release(rig, ana, undefined, "open");
      const pass = rig.desk.keysCame("open");
      await vi.waitFor(() => expect(rig.record.asked).toBeGreaterThan(0));
      rig.clock.now += 50_000;
      await release(rig, ana, undefined, "send");
      const sending = rig.desk.keysCame("send");
      rig.clock.now += 10_000;
      expect(rig.keys.peersHeld()).toBeDefined();
      expect(rig.keys.peersHeld(undefined, "open")).toBeUndefined();
      answered();
      await Promise.all([pass, sending]);
      expect(rig.told).toEqual([]);
      expect(rig.desk.waits().open).toBe(true);
    });
  });

  it("the keys open no item under a send release, whoever asks them", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      const envelope = ben.seal({ to: ana.account, card: ana.card() });
      const opening = { envelope, from: ben.account, newest: ben.card(), floor: 0, stored: rig.clock.now };
      await release(rig, ana, undefined, "send");
      expect(rig.keys.openPeerItem(opening)).toEqual({ ok: false, code: "scope_not_granted" });
      await release(rig, ana, undefined, "open");
      expect(rig.keys.openPeerItem(opening)).toMatchObject({ ok: true, kind: "hello" });
    });
  });

  it("a reason goes only with a sub-intent that names `peers`: a session, another scope's sub-intent and bytes that are no intent are none", async () => {
    const ana = await PeerPerson.make();
    await rigged(ana.account, ana.person.heads, async (rig) => {
      const bytes = (frame: { readonly intent: string }): Uint8Array => decodeBase64url(frame.intent) ?? new Uint8Array();
      const key = rig.keys.activationKey;
      expect(rig.keys.asksForPeers(bytes(ana.peersIntent(key)))).toBe(true);
      expect(rig.keys.asksForPeers(bytes(ana.person.session(key)))).toBe(false);
      expect(rig.keys.asksForPeers(bytes(ana.person.session(key, { kind: "sub", scopes: [ana.person.current("connectors")] })))).toBe(false);
      expect(rig.keys.asksForPeers(Uint8Array.of(1, 2, 3))).toBe(false);
    });
  });

  it("a send that waits for the secret says so until one comes, and a send release keeps it for that send", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana.account, ana.person.heads, async (rig) => {
      rig.self.card = ana.card();
      await pinned(rig, ana, ben);
      expect(await send(rig, ben)).toMatchObject({ result: "no_keys" });
      expect(rig.desk.waits()).toEqual({ send: true, open: false });
      await release(rig, ana, undefined, "send");
      await rig.desk.keysCame("send");
      expect(rig.desk.waits()).toEqual({ send: false, open: false });
      expect(rig.keys.peersHeld()).toBeDefined();
      expect(await send(rig, ben)).toMatchObject({ result: "sent" });
      expect(rig.keys.peersHeld()).toBeUndefined();
    });
  });
});
