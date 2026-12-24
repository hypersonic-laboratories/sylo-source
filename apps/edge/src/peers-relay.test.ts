// A relay's desk of the route between two people's Sylos (./peers.ts with a `tunnel`; the home spec, rules 77 and 78; the people spec, rule 48), over a
// real object's storage and the real crypto core, with the backend, the route and the runtime's end of the tunnel stood in for: the peer line handed on
// at most 16 unanswered, oldest first, with each sender's pin and record; the runtime's answers; rule 42's steps 1 to 3 for a `peer_ready`; a `peer_put`
// checked and made as the relay's own account; production refused. Then rule 40 at a relay as a property: a sender that is blocked, or not admitted, is
// answered the same and kept the same over random runs with the tunnel coming and going and the runtime answering at random.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { encodeRelayFrame, MAX_SNAPSHOT_PARTS, type PeerItemFrame, type PeerToHomeFrame } from "./home/frames.ts";
import type { PeerAnswer } from "./peer-store.ts";
import { fitLine, HAND_EVERY_MS, HANDED_AT_ONCE, HOME_ASKS_WAITING, PeersDesk, type PeersHost, snapshotParts } from "./peers.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { noLists, PeerPerson, testBuild } from "./test-peers.ts";

const b64 = encodeBase64url;
/** Each person's card of their current epoch, made once: a card made again carries another time, and is another card. */
const CARDS = new WeakMap<PeerPerson, Uint8Array>();
function cardOf(who: PeerPerson): Uint8Array {
  const card = CARDS.get(who) ?? who.card();
  CARDS.set(who, card);
  return card;
}
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

interface Rig {
  readonly desk: PeersDesk;
  /** What the desk was made with, for another start of the object on the same storage. */
  readonly host: PeersHost;
  readonly keys: SyloKeys;
  readonly storage: DurableObjectStorage;
  readonly clock: { now: number };
  readonly self: { restricted: boolean; termsOk: boolean; card?: Uint8Array; testPeers: string[]; blocks: string[]; down: boolean; asked: number };
  readonly record: { asked: number; down: boolean; onAsk?: () => void };
  readonly records: Map<string, { line: readonly Uint8Array[]; card?: Uint8Array }>;
  /** The runtime's end: whether a tunnel is open, its id, and every frame the relay sent it. */
  readonly tunnel: { open: boolean; id: string };
  readonly toHome: PeerToHomeFrame[];
  readonly calls: { readonly from: string; readonly to: string; readonly envelope: Uint8Array }[];
  readonly answers: PeerAnswer[];
  production: boolean;
}

/** A relay's desk in a fresh object's storage, over `account`'s chain and no key, with a backend, a route and a tunnel a test answers by hand. */
async function relay<T>(account: Uint8Array, heads: readonly Uint8Array[], run: (rig: Rig) => Promise<T>): Promise<T> {
  const stub = syloStub(env, `${b64(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  return runInDurableObject(stub, async (_instance, state) => {
    const clock = { now: Date.now() };
    const keys = new SyloKeys(cryptoModule, "local", account, state.storage, () => clock.now);
    const rig: Rig = {
      desk: undefined as unknown as PeersDesk,
      host: undefined as unknown as PeersHost,
      keys,
      storage: state.storage,
      clock,
      self: { restricted: false, termsOk: true, testPeers: [], blocks: [], down: false, asked: 0 },
      record: { asked: 0, down: false },
      records: new Map(),
      tunnel: { open: false, id: "t1" },
      toHome: [],
      calls: [],
      answers: [],
      production: false,
    };
    const host: PeersHost = {
      storage: state.storage,
      keys,
      backend: {
        peopleSelf: async () => {
          rig.self.asked += 1;
          if (rig.self.down) {
            return { ok: false, status: 503, code: "unavailable" };
          }
          const { restricted, termsOk, card, testPeers, blocks } = rig.self;
          return {
            ok: true,
            body: {
              blocks: [...blocks],
              restricted,
              terms_ok: termsOk,
              ...(card === undefined ? {} : { card: b64(card) }),
              ...(testPeers.length === 0 ? {} : { test_peers: [...testPeers] }),
            },
          };
        },
        person: async (contact, n) => {
          rig.record.asked += 1;
          rig.record.onAsk?.();
          const record = rig.records.get(b64(contact));
          const [first] = record?.line ?? [];
          if (rig.record.down || record === undefined || first === undefined) {
            return rig.record.down ? { ok: false, status: 503, code: "unavailable" } : { ok: false, status: 404, code: "person_unknown" };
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
        put: async (from, to, envelope) => {
          rig.calls.push({ from: b64(from), to: b64(to), envelope });
          return rig.answers.shift() ?? { answer: "held" };
        },
      },
      heads: () => async (from) => heads.slice(from),
      refusesRoute: () => rig.production,
      now: () => clock.now,
      log: () => undefined,
      rekey: () => undefined,
      waiting: () => undefined,
      wake: () => undefined,
      tellCards: () => undefined,
      lists: noLists,
      newestSeq: async () => 0,
      sent: () => undefined,
      owesRecords: () => false,
      changed: () => undefined,
      came: () => undefined,
      alert: () => undefined,
      tunnel: {
        open: () => (rig.tunnel.open ? rig.tunnel.id : undefined),
        toHome: (frame) => {
          if (rig.tunnel.open) {
            rig.toHome.push(frame);
          }
          return rig.tunnel.open;
        },
        schedule: () => undefined,
      },
    };
    Object.assign(rig, { desk: new PeersDesk(host), host });
    await keys.loadChain(host.heads());
    return run(rig);
  });
}

/** The runtime tells the relay a pin a device of `who` signed for `contact` (the home spec, rule 77), whose record the backend serves. */
async function told(rig: Rig, who: PeerPerson, contact: PeerPerson): Promise<Uint8Array> {
  rig.records.set(contact.id, { line: contact.line, card: cardOf(contact) });
  const pin = who.pinFor(contact, cardOf(contact));
  await rig.desk.fromHome({ type: "peer_list", list: "contacts", op: "add", account: contact.id, pin: b64(pin) });
  return pin;
}

/** The frames of `type` the runtime was sent and hasn't taken yet, taken. */
function taken<Type extends PeerToHomeFrame["type"]>(rig: Rig, type: Type): Extract<PeerToHomeFrame, { type: Type }>[] {
  const found = rig.toHome.filter((frame): frame is Extract<PeerToHomeFrame, { type: Type }> => frame.type === type);
  rig.toHome.splice(0, rig.toHome.length, ...rig.toHome.filter((frame) => frame.type !== type));
  return found;
}

/** Waits for the relay's hand-on after the answer that set it going. */
async function handed(rig: Rig): Promise<PeerItemFrame[]> {
  await rig.desk.homeAlarm();
  return taken(rig, "peer_item");
}

const idOf = (frame: PeerItemFrame, keys: SyloKeys): string => {
  const ctx = keys.envelopeHeader(decodeBase64url(frame.item) ?? new Uint8Array())?.ctx;
  return b64(ctx?.id as Uint8Array);
};

function seen(rig: Rig, sender: Uint8Array): { readonly held: number; readonly kept: number; readonly all: number } {
  const row = rig.storage.sql
    .exec("SELECT COALESCE(SUM(held), 0) AS held, COALESCE(SUM(kept), 0) AS kept, COUNT(*) AS n FROM peer_seen WHERE sender = ?", sender.slice().buffer)
    .one();
  return { held: Number(row.held), kept: Number(row.kept), all: Number(row.n) };
}

describe.skipIf(testBuild() === undefined)("a relay's peer line", { timeout: 300_000 }, () => {
  it("keeps what it takes while the home is away and hands it on once a tunnel opens: 16 unanswered at most, oldest first, with the pin and the record", async () => {
    const [ben, xia] = [await PeerPerson.make(), await PeerPerson.make()];
    await relay(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [xia.id];
      rig.self.card = cardOf(ben);
      const pin = await told(rig, ben, xia);
      const sealed: Uint8Array[] = [];
      for (let n = 0; n < 20; n += 1) {
        rig.clock.now += 1;
        const envelope = xia.seal({ to: ben.account, card: cardOf(ben), at: rig.clock.now });
        sealed.push(envelope);
        expect(await rig.desk.put(xia.account, envelope)).toEqual({ answer: "held" });
      }
      // No tunnel: nothing is handed, and every id counts as held, as at a cloud Sylo before a pass.
      expect(rig.toHome).toEqual([]);
      expect(seen(rig, xia.account)).toEqual({ held: 20, kept: 20, all: 20 });

      rig.tunnel.open = true;
      await rig.desk.homeOpened();
      // The account's own read first, then the envelopes: every id of a sender with a pin is reached at once, stored or not, and each still counts as
      // held for its sender until its `exp`.
      expect(taken(rig, "peer_self")).toMatchObject([{ type: "peer_self", testPeers: [xia.id], card: b64(cardOf(ben)) }]);
      expect(seen(rig, xia.account)).toEqual({ held: 20, kept: 0, all: 20 });
      const first = taken(rig, "peer_item");
      expect(first).toHaveLength(HANDED_AT_ONCE);
      const ids = sealed.map((envelope) => b64(rig.keys.envelopeHeader(envelope)?.ctx.id as Uint8Array));
      expect(first.map((frame) => idOf(frame, rig.keys))).toEqual(ids.slice(0, 16));
      expect(first[0]).toMatchObject({ from: xia.id, pin: b64(pin), first: b64(xia.line[0] as Uint8Array), cards: [b64(cardOf(xia))] });
      // Nothing more while 16 wait for an answer.
      expect(await handed(rig)).toEqual([]);

      // `opened` and `dropped` delete the envelope, the second counted; each answer makes room for one more.
      await rig.desk.fromHome({ type: "peer_ack", from: xia.id, id: ids[0] as string, outcome: "opened" });
      await rig.desk.fromHome({ type: "peer_ack", from: xia.id, id: ids[1] as string, outcome: "dropped" });
      expect((await handed(rig)).map((frame) => idOf(frame, rig.keys))).toEqual(ids.slice(16, 18));
      // An answer for an envelope gone, or never handed on this tunnel, changes nothing.
      await rig.desk.fromHome({ type: "peer_ack", from: xia.id, id: ids[0] as string, outcome: "dropped" });
      await rig.desk.fromHome({ type: "peer_ack", from: xia.id, id: ids[19] as string, outcome: "opened" });
      expect(Number(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_items").one().n)).toBe(18);
      expect(rig.desk.frame().notOpened).toBe(1);

      // `unknown_key`: the record is asked for (here within its limit, so it waits), and it is handed again after the limit.
      const asked = rig.record.asked;
      await rig.desk.fromHome({ type: "peer_ack", from: xia.id, id: ids[2] as string, outcome: "unknown_key" });
      expect(rig.record.asked).toBe(asked);
      expect(rig.desk.homeDue()).toBeGreaterThan(rig.clock.now);
      expect((await handed(rig)).map((frame) => idOf(frame, rig.keys))).toEqual([ids[18]]);
      rig.clock.now += 10 * MINUTE + 1;
      await rig.desk.fromHome({ type: "peer_ack", from: xia.id, id: ids[3] as string, outcome: "unknown_key" });
      expect(rig.record.asked).toBe(asked + 1);
      // One room, and the oldest that may go takes it: the one whose limit has passed, before the one just answered and the newest.
      expect((await handed(rig)).map((frame) => idOf(frame, rig.keys))).toEqual([ids[2]]);

      // `moved`: kept, and nothing of that sender handed on until the runtime says otherwise; then the room goes to the oldest.
      await rig.desk.fromHome({ type: "peer_ack", from: xia.id, id: ids[4] as string, outcome: "moved" });
      expect(await handed(rig)).toEqual([]);
      await rig.desk.fromHome({ type: "peer_state", account: xia.id, state: "ok" });
      expect((await handed(rig)).map((frame) => idOf(frame, rig.keys))).toEqual([ids[3]]);
      await rig.desk.fromHome({ type: "peer_ack", from: xia.id, id: ids[5] as string, outcome: "opened" });
      expect((await handed(rig)).map((frame) => idOf(frame, rig.keys))).toEqual([ids[4]]);

      // A tunnel that went: what it held unanswered is handed again on the next, at most 16.
      rig.tunnel.open = false;
      rig.tunnel.id = "t2";
      rig.tunnel.open = true;
      await rig.desk.homeOpened();
      expect(taken(rig, "peer_item")).toHaveLength(HANDED_AT_ONCE);
      // And an envelope past its `exp` goes unsent, counted.
      rig.clock.now += 2 * DAY;
      rig.tunnel.id = "t3";
      await rig.desk.homeOpened();
      expect(taken(rig, "peer_item")).toEqual([]);
      expect(Number(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_items").one().n)).toBe(0);
    });
  });

  it("answers peer_ready with rule 42's steps 1 to 3 and what it holds, and makes a peer_put's call as its own account only", async () => {
    const [ben, xia, zed] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await relay(ben.account, ben.person.heads, async (rig) => {
      // From the next noon: the minutes that pass below stay in one UTC day, which is what the reach counts by.
      rig.clock.now = Math.ceil(rig.clock.now / DAY - 0.5) * DAY + 12 * HOUR;
      rig.tunnel.open = true;
      const ready = async (to: PeerPerson): Promise<unknown> => {
        await rig.desk.fromHome({ type: "peer_ready", id: 1, to: to.id });
        return taken(rig, "peer_card").at(-1);
      };
      // The standing first: never read and the backend away, unknown.
      rig.self.down = true;
      expect(await ready(xia)).toEqual({ type: "peer_card", id: 1, code: "standing_unknown" });
      rig.self.down = false;
      rig.clock.now += MINUTE;
      rig.self.restricted = true;
      expect(await ready(xia)).toEqual({ type: "peer_card", id: 1, code: "restricted" });
      rig.self.restricted = false;
      rig.self.termsOk = false;
      rig.clock.now += 10 * MINUTE + 1;
      expect(await ready(xia)).toEqual({ type: "peer_card", id: 1, code: "terms_required" });
      rig.self.termsOk = true;
      rig.clock.now += 10 * MINUTE + 1;
      // Then the contact, the receiver's card, and the account's own card.
      expect(await ready(xia)).toEqual({ type: "peer_card", id: 1, code: "no_contact" });
      const pin = await told(rig, ben, xia);
      rig.records.set(xia.id, { line: xia.line });
      expect(await ready(xia)).toEqual({ type: "peer_card", id: 1, code: "no_card" });
      rig.records.set(xia.id, { line: xia.line, card: cardOf(xia) });
      rig.clock.now += 10 * MINUTE + 1;
      expect(await ready(xia)).toEqual({ type: "peer_card", id: 1, code: "no_keys" });
      rig.self.card = cardOf(ben);
      rig.clock.now += 10 * MINUTE + 1;
      expect(await ready(xia)).toEqual({
        type: "peer_card",
        id: 1,
        pin: b64(pin),
        first: b64(xia.line[0] as Uint8Array),
        line: xia.line.map(b64),
        card: b64(cardOf(xia)),
        own: b64(cardOf(ben)),
      });

      const put = async (to: PeerPerson, envelope: Uint8Array): Promise<unknown> => {
        await rig.desk.fromHome({ type: "peer_put", id: 2, to: to.id, item: b64(envelope) });
        return taken(rig, "peer_put_result").at(-1);
      };
      // An envelope that names another sender, or another receiver than asked: refused, uncounted, and no call.
      const other = ben.seal({ to: xia.account, card: cardOf(xia), from: zed.account });
      expect(await put(xia, other)).toEqual({ type: "peer_put_result", id: 2, answer: "refused", by: "relay", code: "bad_envelope" });
      const toXia = ben.seal({ to: xia.account, card: cardOf(xia) });
      // Another receiver than the envelope names: refused. And a receiver with no pin on the relay's list: `no_contact`, as a cloud Sylo's send says.
      expect(await put(xia, ben.seal({ to: zed.account, card: cardOf(zed) }))).toEqual({
        type: "peer_put_result",
        id: 2,
        answer: "refused",
        by: "relay",
        code: "bad_envelope",
      });
      expect(await put(zed, toXia)).toEqual({ type: "peer_put_result", id: 2, answer: "refused", by: "relay", code: "no_contact" });
      expect(rig.calls).toEqual([]);
      // The call is made as the relay's own account, never a value the runtime names; a new id counts once toward the reach, each call once.
      expect(await put(xia, toXia)).toEqual({ type: "peer_put_result", id: 2, answer: "held" });
      rig.answers.push({ answer: "stale_key", card: cardOf(xia) }, { answer: "stale_key" });
      expect(await put(xia, toXia)).toEqual({ type: "peer_put_result", id: 2, answer: "stale_key", card: b64(cardOf(xia)) });
      // With no card in the answer, the record the relay then reads, for the runtime to check under its own pin.
      rig.clock.now += 10 * MINUTE + 1;
      expect(await put(xia, toXia)).toMatchObject({ answer: "stale_key", card: b64(cardOf(xia)), first: b64(xia.line[0] as Uint8Array) });
      expect(rig.calls.map((call) => [call.from, call.to])).toEqual(Array.from({ length: 3 }, () => [ben.id, xia.id]));
      expect(rig.storage.kv.get("peers.reach")).toMatchObject({ items: 1, calls: 3 });

      // The day's reach: past it no new id and no `peer_ready`; past the calls, `busy` and `send_limit`.
      const day = Math.floor(rig.clock.now / DAY);
      rig.storage.kv.put("peers.reach", { day, items: 1000, calls: 3 });
      expect(await ready(xia)).toEqual({ type: "peer_card", id: 1, code: "reach_limit" });
      expect(await put(xia, ben.seal({ to: xia.account, card: cardOf(xia) }))).toEqual({
        type: "peer_put_result",
        id: 2,
        answer: "refused",
        by: "relay",
        code: "reach_limit",
      });
      // The same id as before is no new item: it is one more call.
      expect(await put(xia, toXia)).toEqual({ type: "peer_put_result", id: 2, answer: "held" });
      rig.storage.kv.put("peers.reach", { day, items: 1, calls: 600 });
      expect(await ready(xia)).toEqual({ type: "peer_card", id: 1, code: "send_limit" });
      expect(await put(xia, toXia)).toEqual({ type: "peer_put_result", id: 2, answer: "busy", by: "relay", code: "send_limit" });

      // Production refuses the route, at `peer_ready`, at `peer_put` and at `peerPut`, before anything is read.
      rig.production = true;
      const calls = rig.calls.length;
      expect(await ready(xia)).toEqual({ type: "peer_card", id: 1, code: "not_available" });
      expect(await put(xia, toXia)).toEqual({ type: "peer_put_result", id: 2, answer: "refused", by: "relay", code: "not_available" });
      expect(await rig.desk.put(xia.account, xia.seal({ to: ben.account, card: cardOf(ben) }))).toEqual({ answer: "refused", code: "not_available" });
      expect(rig.calls).toHaveLength(calls);
    });
  });

  it("takes the lists the runtime tells it as a device's change, and drops what a blocked sender left unopened", async () => {
    const [ben, xia] = [await PeerPerson.make(), await PeerPerson.make()];
    await relay(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [xia.id];
      rig.self.card = cardOf(ben);
      await told(rig, ben, xia);
      expect(await rig.desk.put(xia.account, xia.seal({ to: ben.account, card: cardOf(ben) }))).toEqual({ answer: "held" });
      await rig.desk.fromHome({ type: "peer_list", list: "blocked", op: "add", account: xia.id });
      expect(Number(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_items").one().n)).toBe(0);
      // A blocked sender is answered as before, and nothing is kept to hand on.
      expect(await rig.desk.put(xia.account, xia.seal({ to: ben.account, card: cardOf(ben) }))).toEqual({ answer: "held" });
      rig.tunnel.open = true;
      await rig.desk.homeOpened();
      expect(taken(rig, "peer_item")).toEqual([]);
      expect(seen(rig, xia.account)).toEqual({ held: 2, kept: 0, all: 2 });
      // A contact the runtime removed is handed nothing, and its ids are reached no more.
      await rig.desk.fromHome({ type: "peer_list", list: "blocked", op: "remove", account: xia.id });
      await rig.desk.fromHome({ type: "peer_list", list: "contacts", op: "remove", account: xia.id });
      expect(await rig.desk.put(xia.account, xia.seal({ to: ben.account, card: cardOf(ben) }))).toEqual({ answer: "held" });
      expect(await handed(rig)).toEqual([]);
      expect(seen(rig, xia.account)).toEqual({ held: 3, kept: 1, all: 3 });
    });
  });

  it("meets a put that came with no peer_ready with the standing and the contact first, refused and counted nowhere", async () => {
    const [ben, xia] = [await PeerPerson.make(), await PeerPerson.make()];
    await relay(ben.account, ben.person.heads, async (rig) => {
      rig.tunnel.open = true;
      rig.self.card = cardOf(ben);
      rig.self.restricted = true;
      await told(rig, ben, xia);
      const item = b64(ben.seal({ to: xia.account, card: cardOf(xia) }));
      await rig.desk.fromHome({ type: "peer_put", id: 3, to: xia.id, item });
      expect(taken(rig, "peer_put_result")).toEqual([{ type: "peer_put_result", id: 3, answer: "refused", by: "relay", code: "restricted" }]);
      expect(rig.calls).toEqual([]);
      expect(rig.storage.kv.get("peers.reach")).toBeUndefined();
      // Its standing read again and good: the same put goes out, counted.
      rig.self.restricted = false;
      rig.clock.now += 10 * MINUTE + 1;
      await rig.desk.fromHome({ type: "peer_put", id: 4, to: xia.id, item });
      expect(taken(rig, "peer_put_result")).toEqual([{ type: "peer_put_result", id: 4, answer: "held" }]);
      expect(rig.storage.kv.get("peers.reach")).toMatchObject({ items: 1, calls: 1 });
    });
  });

  it("answers a put before any envelope is handed on: the hand-on runs on its own grid, never in the put's turn", async () => {
    const [ben, xia] = [await PeerPerson.make(), await PeerPerson.make()];
    await relay(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [xia.id];
      rig.self.card = cardOf(ben);
      await told(rig, ben, xia);
      rig.tunnel.open = true;
      await rig.desk.homeOpened();
      rig.toHome.splice(0);
      expect(await rig.desk.put(xia.account, xia.seal({ to: ben.account, card: cardOf(ben) }))).toEqual({ answer: "held" });
      // The answer settled with nothing sent the runtime; the envelope goes at the next tick of the grid.
      expect(rig.toHome).toEqual([]);
      await new Promise((resolve) => setTimeout(resolve, 2 * HAND_EVERY_MS));
      expect(taken(rig, "peer_item")).toHaveLength(1);
    });
  });

  it("holds at most 32 of the runtime's frames waiting, and answers an ask past them busy with nothing done", async () => {
    const [ben, xia] = [await PeerPerson.make(), await PeerPerson.make()];
    await relay(ben.account, ben.person.heads, async (rig) => {
      rig.tunnel.open = true;
      const asks = Array.from({ length: HOME_ASKS_WAITING + 8 }, (_, at) => rig.desk.fromHome({ type: "peer_ready", id: at + 1, to: xia.id }));
      const busy = taken(rig, "peer_card");
      expect(busy).toEqual(Array.from({ length: 8 }, (_, at) => ({ type: "peer_card", id: HOME_ASKS_WAITING + at + 1, code: "busy" })));
      await Promise.all(asks);
      expect(taken(rig, "peer_card")).toHaveLength(HOME_ASKS_WAITING);
      expect(rig.self.asked).toBe(1);
    });
  });
});

describe.skipIf(testBuild() === undefined)("a relay's lists as the runtime tells them", { timeout: 300_000 }, () => {
  it("takes the runtime's snapshot whole at its last part, keeps no contact it doesn't name, and lifts no block from it", async () => {
    const [ben, xia, hal] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await relay(ben.account, ben.person.heads, async (rig) => {
      rig.tunnel.open = true;
      const zed = b64(new Uint8Array(32).fill(5));
      const mute = b64(new Uint8Array(32).fill(6));
      rig.self.blocks = [b64(new Uint8Array(32).fill(7))];
      await rig.desk.activate();
      await told(rig, ben, xia);
      const pinHal = await told(rig, ben, hal);
      const contacts = (): unknown[] => rig.storage.sql.exec("SELECT state FROM peer_contacts ORDER BY account").toArray();
      const blocked = (): number => Number(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_lists WHERE list = 'blocked' AND gone = 0").one().n);
      // A snapshot cut into parts, one of them lost: nothing of it is taken.
      const many = Array.from({ length: 3000 }, (_, at) => b64(Uint8Array.from({ length: 32 }, (__, byte) => (at >> (byte % 2 === 0 ? 0 : 8)) & 255)));
      const parts = snapshotParts([{ account: hal.id, pin: b64(pinHal), state: "moved" }], [zed, ...many.slice(0, 2600)], [mute]);
      expect(parts.length).toBeGreaterThan(1);
      await rig.desk.fromHome(parts.at(-1) as (typeof parts)[number]);
      expect(contacts()).toHaveLength(2);
      for (const part of parts) {
        await rig.desk.fromHome(part);
      }
      // Whole: Xia, which it doesn't name, goes; Hal takes its state; the blocks it names are blocked, and the backend's block is still there.
      expect(rig.storage.sql.exec("SELECT account, state FROM peer_contacts").toArray()).toEqual([{ account: hal.account.slice().buffer, state: "moved" }]);
      expect(blocked()).toBe(new Set([...rig.self.blocks, zed, ...many.slice(0, 2600)]).size);
      expect(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_lists WHERE list = 'muted'").one().n).toBe(1);
      // A device pins Hal again: the runtime's add clears what the relay marked, and the state it tells after is its own.
      await rig.desk.fromHome({ type: "peer_list", list: "contacts", op: "add", account: hal.id, pin: b64(pinHal) });
      expect(contacts()).toEqual([{ state: "ok" }]);
    });
  });

  it("keeps the contacts and mutes a cloud Sylo held until the runtime names each, and hands on nothing of such a contact before", async () => {
    const [ben, xia, hal, zoe] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await relay(ben.account, ben.person.heads, async (rig) => {
      const { tunnel, ...cloudly } = rig.host;
      expect(tunnel).toBeDefined();
      const starts = (host: PeersHost): PeersDesk => Object.assign(rig, { desk: new PeersDesk(host) }).desk;
      const accountOf = (row: Record<string, SqlStorageValue>): string => b64(new Uint8Array(row.account as ArrayBuffer));
      const accounts = (sql: string): string[] => rig.storage.sql.exec(sql).toArray().map(accountOf).sort();
      const contacts = (): string[] => accounts("SELECT account FROM peer_contacts");
      const muted = (): string[] => accounts("SELECT account FROM peer_lists WHERE list = 'muted'");
      const snapshot = async (pins: readonly { account: string; pin: string; state: "ok" }[], mutes: readonly string[] = []): Promise<void> => {
        for (const part of snapshotParts(pins, [], mutes)) {
          await rig.desk.fromHome(part);
        }
      };
      const add = async (who: PeerPerson): Promise<string> => {
        rig.records.set(who.id, { line: who.line, card: cardOf(who) });
        const signed = b64(ben.pinFor(who, cardOf(who)));
        expect(await rig.desk.set({ type: "contacts_set", requestId: "p", list: "contacts", op: "add", account: who.id, pin: signed })).toMatchObject({
          ok: true,
        });
        return signed;
      };
      const mute = (who: PeerPerson, op: "add" | "remove" = "add"): Promise<unknown> =>
        rig.desk.set({ type: "contacts_set", requestId: "m", list: "muted", op, account: who.id });
      const all = [xia, hal, zoe].map((who) => who.id).sort();

      // In the cloud: three contacts, two of them muted. Then the computer's first word is that it holds nothing at all.
      starts(cloudly);
      await rig.desk.activate();
      const [pinXia, pinHal] = [await add(xia), await add(hal), await add(zoe)];
      await mute(xia);
      await mute(hal);
      starts(rig.host);
      rig.tunnel.open = true;
      await rig.desk.homeOpened();
      await snapshot([]);
      expect([contacts(), muted()]).toEqual([all, [xia.id, hal.id].sort()]);

      // Xia's item is taken and stored, and waits: the runtime has no pin of hers and would answer it `moved`.
      expect(await rig.desk.put(xia.account, xia.seal({ to: ben.account, card: cardOf(ben) }))).toEqual({ answer: "held" });
      expect(await handed(rig)).toEqual([]);
      expect(rig.storage.sql.exec("SELECT state FROM peer_contacts").toArray()).toEqual([{ state: "ok" }, { state: "ok" }, { state: "ok" }]);

      // The computer names Hal, contact and mute, in its next snapshot, and in the one after neither: gone. Those it never named stay.
      await snapshot([{ account: hal.id, pin: pinHal, state: "ok" }], [hal.id]);
      expect([contacts(), muted()]).toEqual([all, [xia.id, hal.id].sort()]);
      await snapshot([]);
      expect([contacts(), muted()]).toEqual([[xia.id, zoe.id].sort(), [xia.id]]);

      // A start of the relay marks nothing again, and a device's single change through the runtime is its word as well: Xia's item is handed on.
      starts(rig.host);
      await rig.desk.homeOpened();
      await rig.desk.fromHome({ type: "peer_list", list: "contacts", op: "add", account: xia.id, pin: pinXia });
      expect((await handed(rig)).map((frame) => frame.from)).toEqual([xia.id]);
      await rig.desk.fromHome({ type: "peer_list", list: "muted", op: "remove", account: xia.id });
      expect(muted()).toEqual([]);
      await rig.desk.fromHome({ type: "peer_list", list: "contacts", op: "remove", account: zoe.id });
      expect(contacts()).toEqual([xia.id]);
      starts(rig.host);
      await rig.desk.homeOpened();
      await snapshot([]);
      expect(contacts()).toEqual([]);

      // Back in the cloud the lists are the Sylo's own, and the next move marks what it holds then.
      await snapshot([{ account: hal.id, pin: pinHal, state: "ok" }]);
      starts(cloudly);
      expect([contacts(), accounts("SELECT account FROM peer_from_cloud")]).toEqual([[hal.id], []]);
      starts(rig.host);
      await rig.desk.homeOpened();
      await snapshot([]);
      expect(contacts()).toEqual([hal.id]);
    });
  });

  it("refuses a snapshot's part past the most a snapshot has, or from another tunnel than its part 0, and drops what it kept aside at a tunnel's end", async () => {
    const [ben, xia] = [await PeerPerson.make(), await PeerPerson.make()];
    await relay(ben.account, ben.person.heads, async (rig) => {
      rig.tunnel.open = true;
      await told(rig, ben, xia);
      const staged = (): number => Number(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_staged").one().n);
      const contacts = (): number => Number(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_contacts").one().n);
      const part = (at: number, last: boolean, blocked: readonly string[] = []) =>
        ({ type: "peer_snapshot", part: at, last, contacts: [], pins: [], states: [], blocked, muted: [] }) as const;
      const zed = b64(new Uint8Array(32).fill(9));
      // Parts 0 to the most a snapshot has, and one past: the one past breaks it, and nothing is taken.
      for (let at = 0; at < MAX_SNAPSHOT_PARTS; at += 1) {
        await rig.desk.fromHome(part(at, false, [zed]));
      }
      expect(staged()).toBe(1);
      await rig.desk.fromHome(part(MAX_SNAPSHOT_PARTS, true));
      expect([staged(), contacts()]).toEqual([0, 1]);
      // Part 0 on one tunnel, the last on another: not taken.
      await rig.desk.fromHome(part(0, false, [zed]), "t1");
      rig.tunnel.id = "t2";
      await rig.desk.fromHome(part(1, true), "t2");
      expect([staged(), contacts()]).toEqual([0, 1]);
      // Part 0, then the tunnel closes, or another opens: what was kept aside goes.
      await rig.desk.fromHome(part(0, false, [zed]), "t2");
      expect(staged()).toBe(1);
      rig.desk.relayClosed();
      expect(staged()).toBe(0);
      await rig.desk.fromHome(part(0, false, [zed]), "t2");
      rig.tunnel.id = "t3";
      await rig.desk.homeOpened();
      expect(staged()).toBe(0);
      // And whole, on one tunnel: taken.
      await rig.desk.fromHome(part(0, false), "t3");
      await rig.desk.fromHome(part(1, true), "t3");
      expect(contacts()).toBe(0);
    });
  });

  it("takes no snapshot whose kept-aside rows went while its take waited for the chain: the contacts and the muted list stay", async () => {
    const [ben, xia, hal] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await relay(ben.account, ben.person.heads, async (rig) => {
      rig.tunnel.open = true;
      await told(rig, ben, xia);
      const pinHal = await told(rig, ben, hal);
      const mute = b64(new Uint8Array(32).fill(6));
      await rig.desk.fromHome({ type: "peer_list", list: "muted", op: "add", account: mute });
      const lists = (): unknown => ({
        contacts: rig.storage.sql.exec("SELECT account FROM peer_contacts ORDER BY account").toArray(),
        muted: rig.storage.sql.exec("SELECT account FROM peer_lists WHERE list = 'muted'").toArray(),
      });
      const before = lists();
      // The chain's read waits until the test lets it go; meanwhile the tunnel closes, which drops what was kept aside.
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const load = rig.keys.loadChain.bind(rig.keys);
      vi.spyOn(rig.keys, "loadChain").mockImplementation(async (...args) => {
        await gate;
        return load(...args);
      });
      try {
        const taking = rig.desk.fromHome({
          type: "peer_snapshot",
          part: 0,
          last: true,
          contacts: [hal.id],
          pins: [b64(pinHal)],
          states: ["ok"],
          blocked: [],
          muted: [],
        });
        await vi.waitFor(() => expect(rig.keys.loadChain).toHaveBeenCalled());
        rig.desk.relayClosed();
        release();
        await taking;
        expect(lists()).toEqual(before);
      } finally {
        vi.restoreAllMocks();
      }
    });
  });

  it("reads a contact's record again for a pin a device signed again, so a contact that moved and was pinned again is handed its new card", async () => {
    const [ben, xia] = [await PeerPerson.make(), await PeerPerson.make()];
    await relay(ben.account, ben.person.heads, async (rig) => {
      rig.tunnel.open = true;
      rig.self.card = cardOf(ben);
      const first = await told(rig, ben, xia);
      const ready = async (): Promise<unknown> => {
        await rig.desk.fromHome({ type: "peer_ready", id: 1, to: xia.id });
        return taken(rig, "peer_card").at(-1);
      };
      expect(await ready()).toMatchObject({ pin: b64(first), card: b64(cardOf(xia)) });
      // Xia hands its line on to a new identity: the runtime finds it moved, and Ben's phone follows the handoff and pins the new identity.
      await rig.desk.fromHome({ type: "peer_state", account: xia.id, state: "moved" });
      const moved = xia.handOn(xia.person.current("peers").epoch + 1);
      rig.records.set(xia.id, { line: xia.line, card: moved.card });
      const again = ben.pinFor(xia, moved.card, ben.pinned(first));
      await rig.desk.fromHome({ type: "peer_list", list: "contacts", op: "add", account: xia.id, pin: b64(again) });
      // At once, within the record's ten minutes: the record read for the old pin is none of the new one's.
      const card = (await ready()) as { readonly pin?: string; readonly card?: string; readonly line?: readonly string[] };
      expect(card).toMatchObject({ pin: b64(again), card: b64(moved.card) });
      expect(card.line).toEqual(xia.line.slice(ben.pinned(again).n).map(b64));
      // A contact removed takes its record with it.
      await rig.desk.fromHome({ type: "peer_list", list: "contacts", op: "remove", account: xia.id });
      expect(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_records").one().n).toBe(0);
    });
  });

  it("reads at most 16 records from the backend in a pass, the rest waiting for the next, and none once the tunnel went", async () => {
    const ben = await PeerPerson.make();
    const senders = await Promise.all(Array.from({ length: HANDED_AT_ONCE + 4 }, () => PeerPerson.make()));
    await relay(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = senders.map((each) => each.id);
      rig.self.card = cardOf(ben);
      for (const sender of senders) {
        await told(rig, ben, sender);
        rig.records.delete(sender.id);
        expect(await rig.desk.put(sender.account, sender.seal({ to: ben.account, card: cardOf(ben) }))).toEqual({ answer: "held" });
      }
      // The backend is down: a pass asks for 16 records at the most, and hands nothing.
      rig.record.down = true;
      rig.record.asked = 0;
      rig.tunnel.open = true;
      await rig.desk.homeOpened();
      expect(rig.record.asked).toBe(HANDED_AT_ONCE);
      expect(taken(rig, "peer_item")).toEqual([]);
      // The four past the pass's reads are neither stamped nor parked: they wait for the next pass as they were.
      expect(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_contacts WHERE asked IS NOT NULL").one().n).toBe(HANDED_AT_ONCE);
      expect(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_handed").one().n).toBe(HANDED_AT_ONCE);
    });
    await relay(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = senders.map((each) => each.id);
      rig.self.card = cardOf(ben);
      for (const sender of senders) {
        await told(rig, ben, sender);
        rig.records.delete(sender.id);
        expect(await rig.desk.put(sender.account, sender.seal({ to: ben.account, card: cardOf(ben) }))).toEqual({ answer: "held" });
      }
      // The backend is up but knows none of them: every answer is a read of the backend, and a pass still makes 16 at the most.
      rig.record.asked = 0;
      rig.tunnel.open = true;
      await rig.desk.homeOpened();
      expect(rig.record.asked).toBe(HANDED_AT_ONCE);
      expect(taken(rig, "peer_item")).toEqual([]);
    });
    await relay(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = senders.map((each) => each.id);
      rig.self.card = cardOf(ben);
      for (const sender of senders.slice(0, 4)) {
        await told(rig, ben, sender);
        rig.records.delete(sender.id);
        expect(await rig.desk.put(sender.account, sender.seal({ to: ben.account, card: cardOf(ben) }))).toEqual({ answer: "held" });
      }
      // The tunnel closes while the first record is being read: nothing more is asked for, and no other sender is held to the record's ten minutes.
      rig.record.asked = 0;
      rig.record.onAsk = () => {
        rig.tunnel.open = false;
      };
      rig.tunnel.open = true;
      await rig.desk.homeOpened();
      expect(rig.record.asked).toBe(1);
      const stamped = rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_contacts WHERE asked IS NOT NULL").one().n;
      expect(stamped).toBe(1);
    });
  });

  it("answers an ask on the tunnel it came on or not at all", async () => {
    const [ben, xia] = [await PeerPerson.make(), await PeerPerson.make()];
    await relay(ben.account, ben.person.heads, async (rig) => {
      rig.tunnel.open = true;
      rig.tunnel.id = "t2";
      await rig.desk.fromHome({ type: "peer_ready", id: 1, to: xia.id }, "t1");
      await rig.desk.fromHome({ type: "peer_put", id: 1, to: xia.id, item: "AAAA" }, "t1");
      expect(rig.toHome.filter((frame) => frame.type === "peer_card" || frame.type === "peer_put_result")).toEqual([]);
      await rig.desk.fromHome({ type: "peer_ready", id: 2, to: xia.id }, "t2");
      expect(taken(rig, "peer_card")).toEqual([{ type: "peer_card", id: 2, code: "no_contact" }]);
    });
  });

  it("goes on past envelopes it parks for a record it can't read, so they take no room from the others", async () => {
    const [ben, xia, zed] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await relay(ben.account, ben.person.heads, async (rig) => {
      rig.self.testPeers = [xia.id, zed.id];
      rig.self.card = cardOf(ben);
      await told(rig, ben, zed);
      rig.records.delete(zed.id);
      await told(rig, ben, xia);
      for (let n = 0; n < HANDED_AT_ONCE; n += 1) {
        rig.clock.now += 1;
        expect(await rig.desk.put(zed.account, zed.seal({ to: ben.account, card: cardOf(ben), at: rig.clock.now }))).toEqual({ answer: "held" });
      }
      rig.clock.now += 1;
      expect(await rig.desk.put(xia.account, xia.seal({ to: ben.account, card: cardOf(ben), at: rig.clock.now }))).toEqual({ answer: "held" });
      rig.tunnel.open = true;
      await rig.desk.homeOpened();
      expect(taken(rig, "peer_item").map((frame) => frame.from)).toEqual([xia.id]);
    });
  });

  it("keeps each list to its bound from a snapshot, and lifts no block the relay holds for one past it", async () => {
    const ben = await PeerPerson.make();
    await relay(ben.account, ben.person.heads, async (rig) => {
      rig.tunnel.open = true;
      const held = b64(new Uint8Array(32).fill(250));
      rig.self.blocks = [held];
      await rig.desk.activate();
      const accounts = Array.from({ length: 5100 }, (_, at) => b64(Uint8Array.from({ length: 32 }, (__, byte) => (byte < 2 ? (at >> (8 * byte)) & 255 : 1))));
      for (const each of snapshotParts([], accounts, accounts)) {
        await rig.desk.fromHome(each);
      }
      const count = (list: string): number => Number(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_lists WHERE list = ? AND gone = 0", list).one().n);
      expect(count("muted")).toBe(5000);
      expect(count("blocked")).toBe(5000);
      expect(
        rig.storage.sql.exec("SELECT gone FROM peer_lists WHERE list = 'blocked' AND account = ?", decodeBase64url(held)?.slice().buffer as ArrayBuffer).one(),
      ).toEqual({ gone: 0 });
    });
  });

  it("tells the runtime its blocked list with the account's own read, in parts that each fit a frame", async () => {
    const ben = await PeerPerson.make();
    await relay(ben.account, ben.person.heads, async (rig) => {
      const many = [
        ...new Set(Array.from({ length: 3000 }, (_, at) => b64(Uint8Array.from({ length: 32 }, (__, byte) => (at >> (byte % 2 === 0 ? 0 : 8)) & 255)))),
      ];
      rig.self.blocks = many;
      rig.tunnel.open = true;
      await rig.desk.homeOpened();
      const selves = taken(rig, "peer_self");
      expect(selves.map((frame) => frame.more === true)).toEqual([true, false]);
      expect(new Set(selves.flatMap((frame) => frame.blocked ?? [])).size).toBe(many.length);
      for (const frame of selves) {
        expect(() => encodeRelayFrame("to_home", frame)).not.toThrow();
      }
    });
  });
});

// From 1.6 a relay admits a contact on its own contacts list, neither moved nor changed and not blocked, for `hello` alone (the people spec, rules 38 and
// 48): the same flag at the same place as a cloud Sylo's, read from the lists the runtime told it.
describe.skipIf(testBuild() === undefined)("a relay's contacts, admitted for hello alone (from 1.6)", { timeout: 300_000 }, () => {
  const stored = (rig: Rig, who: PeerPerson): number =>
    Number(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_items WHERE sender = ?", who.account.slice().buffer).one().n);
  const keptOf = (rig: Rig, who: PeerPerson): unknown => ({
    row: rig.storage.sql.exec("SELECT calls, day, items, heard FROM peer_senders WHERE account = ?", who.account.slice().buffer).toArray(),
    ids: rig.storage.sql.exec("SELECT exp, held, kept FROM peer_seen WHERE sender = ? ORDER BY seq", who.account.slice().buffer).toArray(),
  });

  it("holds one sender to 270 items and 6553600 bytes, a contact and a blocked one alike", async () => {
    const [ben, xia] = [await PeerPerson.make(), await PeerPerson.make()];
    for (const blocked of [false, true]) {
      await relay(ben.account, ben.person.heads, async (rig) => {
        rig.self.card = cardOf(ben);
        rig.self.blocks = blocked ? [xia.id] : [];
        await rig.desk.activate();
        await told(rig, ben, xia);
        const item = xia.seal({ to: ben.account, card: cardOf(ben), at: rig.clock.now });
        const put = async () => (await rig.desk.put(xia.account, xia.seal({ to: ben.account, card: cardOf(ben), at: rig.clock.now }))).answer;
        const hold = (items: number, bytes: number): void => {
          rig.storage.sql.exec("DELETE FROM peer_seen");
          rig.storage.sql.exec(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) INSERT INTO peer_seen (sender, id, exp, kid, held, kept, charged, size) SELECT ?, randomblob(16), ?, x'00', 1, 0, ?, iif(i = 1, ?, 0) FROM n",
            items,
            xia.account.slice().buffer,
            rig.clock.now + DAY,
            blocked ? 0 : 1,
            bytes,
          );
        };
        hold(269, 0);
        expect([await put(), await put()]).toEqual(["held", "busy"]);
        hold(1, 6_553_600 - item.length);
        expect([await put(), await put()]).toEqual(["held", "busy"]);
        hold(1, 6_553_600 - item.length + 1);
        expect(await put()).toBe("busy");
        expect(stored(rig, xia)).toBe(blocked ? 0 : 2);
      });
    }
  });

  it("stores and hands on a contact's hello that no test pair names, and none once it is moved, blocked or removed, answering alike", async () => {
    const [ben, xia, yan] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await relay(ben.account, ben.person.heads, async (rig) => {
      rig.self.card = cardOf(ben);
      await rig.desk.activate();
      await told(rig, ben, xia);
      const put = (who: PeerPerson) => rig.desk.put(who.account, who.seal({ to: ben.account, card: cardOf(ben), at: rig.clock.now }));
      expect(await put(xia)).toEqual({ answer: "held" });
      expect(stored(rig, xia)).toBe(1);
      rig.tunnel.open = true;
      await rig.desk.homeOpened();
      expect(taken(rig, "peer_item").map((frame) => frame.from)).toEqual([xia.id]);
      // The runtime's own walk made Xia moved: held as before, and nothing more stored. Back to `ok` on a device's new pin, admitted again.
      await rig.desk.fromHome({ type: "peer_state", account: xia.id, state: "moved" });
      expect(await put(xia)).toEqual({ answer: "held" });
      expect(stored(rig, xia)).toBe(1);
      await rig.desk.fromHome({ type: "peer_state", account: xia.id, state: "ok" });
      expect(await put(xia)).toEqual({ answer: "held" });
      expect(stored(rig, xia)).toBe(2);
      // Blocked: what she left is dropped, and nothing new is stored.
      await rig.desk.fromHome({ type: "peer_list", list: "blocked", op: "add", account: xia.id });
      expect(await put(xia)).toEqual({ answer: "held" });
      expect(stored(rig, xia)).toBe(0);
      await rig.desk.fromHome({ type: "peer_list", list: "blocked", op: "remove", account: xia.id });
      // Removed, she is a stranger: from here on her answers and what is kept of her move exactly as Yan's, who was never a contact.
      await rig.desk.fromHome({ type: "peer_list", list: "contacts", op: "remove", account: xia.id });
      rig.tunnel.open = false;
      rig.clock.now = (Math.floor(rig.clock.now / DAY) + 1) * DAY + 1;
      const said = async (who: PeerPerson): Promise<string[]> => {
        const answers: string[] = [];
        for (let n = 0; n < 31; n += 1) {
          answers.push((await put(who)).answer);
        }
        return answers;
      };
      const [fromXia, fromYan] = [await said(xia), await said(yan)];
      expect(fromXia).toEqual(fromYan);
      expect(fromXia).toEqual([...Array.from({ length: 30 }, () => "held"), "busy"]);
      expect([stored(rig, xia), stored(rig, yan)]).toEqual([0, 0]);
      expect((keptOf(rig, xia) as { ids: unknown[] }).ids.slice(-30)).toEqual((keptOf(rig, yan) as { ids: unknown[] }).ids);
      expect((keptOf(rig, xia) as { row: { items: number }[] }).row[0]?.items).toBe(30);
      expect((keptOf(rig, yan) as { row: { items: number }[] }).row[0]?.items).toBe(30);
      // And production refuses the route at a relay, contact or not.
      await told(rig, ben, yan);
      rig.production = true;
      expect(await put(yan)).toEqual({ answer: "refused", code: "not_available" });
    });
  });
});

describe("a line cut to the tunnel's frame", () => {
  /** The cut as it was first written: the longest prefix whose whole frame fits, found by measuring each. */
  function slow(line: readonly string[], frame: (line: readonly string[]) => PeerToHomeFrame): string[] {
    let count = Math.min(line.length, 256);
    while (count > 0 && new TextEncoder().encode(JSON.stringify(frame(line.slice(0, count)))).length > 131_072 - 64) {
      count -= 1;
    }
    return line.slice(0, count);
  }

  it("is the same as measuring every prefix, in one pass", () => {
    const base = { type: "peer_put_result" as const, id: 1, answer: "stale_key" as const, card: "C".repeat(5462), first: "F".repeat(2731) };
    const frame = (line: readonly string[]): PeerToHomeFrame => ({ ...base, line });
    for (const line of [
      [],
      ["A"],
      Array.from({ length: 300 }, (_, at) => "B".repeat(1 + (at % 7))),
      Array.from({ length: 60 }, () => "S".repeat(2731)),
      Array.from({ length: 200 }, (_, at) => "Q".repeat(400 + at)),
    ]) {
      expect(fitLine(line, frame)).toEqual(slow(line, frame));
    }
    // And a frame already past the limit with no statement carries none.
    expect(fitLine(["A"], () => ({ ...base, card: "C".repeat(140_000), line: [] }))).toEqual([]);
  });
});

// Rule 40 at a relay as a property: the same random sequence with X blocked from the start, admitted, and not admitted. X's answers, what is kept of X
// and when X's ids stop counting as held must be the same in every run, through tunnels that come and go and a runtime that answers at random.
describe.skipIf(testBuild() === undefined)(
  "a sender that is blocked or not admitted, over random sequences through a relay's desk",
  { timeout: 900_000 },
  () => {
    type Who = "x" | "h";
    type Step =
      | { readonly do: "put"; readonly who: Who; readonly id: Uint8Array; readonly life: number }
      | { readonly do: "open" | "close" | "answer" | "midnight" | "snapshot" }
      | { readonly do: "wait"; readonly ms: number };

    /** A small seeded generator (mulberry32), as ./peers-indistinct.test.ts has it. */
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

    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a sequence drawn from its seed, one kind of step at a time
    function plan(seed: number, length: number, snapshots = false): { readonly steps: readonly Step[]; readonly outcomes: readonly number[] } {
      const random = seeded(seed);
      const pick = (below: number): number => Math.floor(random() * below);
      const sent: Record<Who, Uint8Array[]> = { x: [], h: [] };
      const put = (who: Who, again: boolean): Step => {
        const old = sent[who][pick(sent[who].length)];
        const id = again && old !== undefined ? old : Uint8Array.from({ length: 16 }, () => pick(256));
        sent[who].push(id);
        return { do: "put", who, id, life: [HOUR, DAY, 7 * DAY][pick(3)] ?? DAY };
      };
      const steps: Step[] = [];
      while (steps.length < length) {
        // The runtime's lists told whole, which name H and not X: only where a run asks for them, so the other sequences stay as they were.
        if (snapshots && random() < 0.03) {
          steps.push({ do: "snapshot" });
        }
        const roll = random();
        if (roll < 0.35) {
          steps.push(put("x", random() < 0.15));
        } else if (roll < 0.45) {
          // Past X's day, now and then: 31 new ids.
          steps.push(...Array.from({ length: random() < 0.2 ? 31 : 1 }, () => put("x", false)));
        } else if (roll < 0.6) {
          steps.push(put("h", random() < 0.1));
        } else if (roll < 0.68) {
          steps.push({ do: "open" });
        } else if (roll < 0.74) {
          steps.push({ do: "close" });
        } else if (roll < 0.88) {
          steps.push({ do: "answer" });
        } else if (roll < 0.96) {
          steps.push({ do: "wait", ms: (pick(20) + 1) * HOUR });
        } else {
          steps.push({ do: "midnight" });
        }
      }
      return { steps, outcomes: Array.from({ length: 4096 }, () => pick(5)) };
    }

    const outcomeNames = ["opened", "dropped", "unknown_key", "moved", "opened"] as const;

    /**
     * One run. `postMove`: the case after a move to the computer, where the relay holds X's contact from the cloud's days and the runtime holds none: it
     * answers every one of X's envelopes `moved` and never says otherwise.
     */
    async function play(
      made: ReturnType<typeof plan>,
      start: number,
      flag: "plain" | "blocked" | "unadmitted",
      postMove = false,
      pinX = flag !== "unadmitted",
    ): Promise<unknown> {
      const [ben, x, h] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one run of a sequence: each kind of step and what is read after it
      return relay(ben.account, ben.person.heads, async (rig) => {
        rig.clock.now = start;
        rig.self.card = cardOf(ben);
        rig.self.testPeers = [h.id, ...(flag === "unadmitted" ? [] : [x.id])];
        rig.self.blocks = flag === "blocked" ? [x.id] : [];
        await rig.desk.activate();
        // An unadmitted X has no pin: from 1.6 a contact neither moved nor changed is admitted (the people spec, rule 38).
        if (pinX) {
          await told(rig, ben, x);
        }
        const pinH = await told(rig, ben, h);
        const people = { x, h };
        const said: string[] = [];
        const held: string[] = [];
        let tunnels = 0;
        let answered = 0;
        for (const step of made.steps) {
          switch (step.do) {
            case "put": {
              const envelope = people[step.who].seal({
                to: ben.account,
                card: cardOf(ben),
                id: step.id,
                // A quarter of the items are near the longest there may be: a relay counts the bytes alike for every sender.
                body: new Uint8Array((step.id[0] ?? 0) < 64 ? 60_000 : 0),
                at: rig.clock.now,
                exp: rig.clock.now + step.life,
              });
              const answer = await rig.desk.put(people[step.who].account, envelope);
              said.push(`${step.who} ${answer.answer}`);
              break;
            }
            case "open":
              tunnels += 1;
              rig.tunnel.id = `t${tunnels}`;
              rig.tunnel.open = true;
              await rig.desk.homeOpened();
              break;
            case "close":
              rig.tunnel.open = false;
              break;
            case "answer": {
              // The runtime answers what it was handed: H's alone in a run where X is blocked or not admitted, X's too in the others.
              await rig.desk.homeAlarm();
              for (const frame of taken(rig, "peer_item")) {
                const drawn = outcomeNames[made.outcomes[answered % made.outcomes.length] ?? 0] ?? "opened";
                const outcome = postMove && frame.from === x.id ? "moved" : drawn;
                answered += 1;
                await rig.desk.fromHome({ type: "peer_ack", from: frame.from, id: idOf(frame, rig.keys), outcome });
                if (outcome === "moved" && !(postMove && frame.from === x.id)) {
                  await rig.desk.fromHome({ type: "peer_state", account: frame.from, state: "ok" });
                }
              }
              break;
            }
            case "midnight":
              rig.clock.now = (Math.floor(rig.clock.now / DAY) + 1) * DAY + 1;
              break;
            case "snapshot":
              for (const part of snapshotParts([{ account: h.id, pin: b64(pinH), state: "ok" }], [], [])) {
                await rig.desk.fromHome(part);
              }
              break;
            default:
              rig.clock.now += step.ms;
          }
          const own = seen(rig, x.account);
          held.push(`${own.held}/${own.kept}/${own.all}`);
        }
        const sender = x.account.slice().buffer;
        return {
          said: said.filter((each) => each.startsWith("x ")),
          held,
          row: rig.storage.sql.exec("SELECT calls, day, items, heard FROM peer_senders WHERE account = ?", sender).toArray(),
          ids: rig.storage.sql.exec("SELECT hex(id) AS id, exp, held, kept, size FROM peer_seen WHERE sender = ? ORDER BY id", sender).toArray(),
        };
      });
    }

    it("answers X the same, and keeps the same of X, whichever way its flag stands: 12 sequences, four runs of each", async () => {
      const words = new Set<string>();
      for (let seed = 1; seed <= 12; seed += 1) {
        const made = plan(seed, 120);
        const start = Date.now() + HOUR;
        const plain = (await play(made, start, "plain")) as { readonly said: readonly string[] };
        expect(await play(made, start, "blocked"), `seed ${seed}, X blocked`).toEqual(plain);
        // An unadmitted X has no pin, so it is compared with a plain run whose X, in a test pair, has none either: the two differ in admission alone.
        expect(await play(made, start, "unadmitted"), `seed ${seed}, X unadmitted`).toEqual(await play(made, start, "plain", false, false));
        for (const each of plain.said) {
          words.add(each);
        }
      }
      // The runs reached what they are for: X was taken and told `busy` (its day's 30), in runs that agreed on every answer.
      expect([...words].sort()).toEqual(["x busy", "x held"]);
    });

    it("answers X the same after a move to the computer, whose runtime holds no contact for X and answers it moved: 8 sequences of days, four runs each", async () => {
      const words = new Set<string>();
      for (let seed = 101; seed <= 108; seed += 1) {
        const made = plan(seed, 140, true);
        const start = Date.now() + HOUR;
        const plain = (await play(made, start, "plain", true)) as { readonly said: readonly string[]; readonly held: readonly string[] };
        expect(await play(made, start, "blocked", true), `seed ${seed}, X blocked, after a move`).toEqual(plain);
        expect(await play(made, start, "unadmitted", true), `seed ${seed}, X unadmitted, after a move`).toEqual(await play(made, start, "plain", true, false));
        for (const each of plain.said) {
          words.add(each);
        }
      }
      expect([...words].sort()).toEqual(["x busy", "x held"]);
    });
  },
);
