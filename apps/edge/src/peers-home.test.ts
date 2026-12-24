// The desk of a Sylo on the person's computer (./peers.ts with a `relay`; the home spec, rules 77 and 78; the people spec, rule 48), over a real object's
// storage and the real crypto core, with the relay stood in for: every pin, line and card the relay hands is checked here against this computer's own
// chain and the pin it keeps, an item is held until a full device releases the `peers` secret, opened once however often it is handed, and answered;
// a pin no device of the person signed, an older pin, a card of another identity and a removed contact's pin are refused; and a device's `hello` is
// sealed here and handed to the relay, which runs the checks that protect other people.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { PeerResultFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { encodeRelayFrame, type PeerCardFrame, type PeerItemFrame, type PeerPutResultFrame, type PeerToRelayFrame } from "./home/frames.ts";
import { PeersDesk, type PeersHost } from "./peers.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { noLists, PeerPerson, testBuild } from "./test-peers.ts";

const b64 = encodeBase64url;

const CARDS = new WeakMap<PeerPerson, Uint8Array>();
/** Each person's card of their current epoch, made once. */
function cardOf(who: PeerPerson): Uint8Array {
  const card = CARDS.get(who) ?? who.card();
  CARDS.set(who, card);
  return card;
}

interface Rig {
  readonly desk: PeersDesk;
  readonly keys: SyloKeys;
  readonly storage: DurableObjectStorage;
  readonly told: PeerToRelayFrame[];
  readonly came: string[];
  /** What the relay answers the next `peer_ready`s and `peer_put`s, and every envelope handed to it. */
  readonly cards: PeerCardFrame[];
  readonly results: Omit<PeerPutResultFrame, "type" | "id">[];
  readonly handed: Uint8Array[];
  rekeys: number;
}

/** A desk at home in a fresh object's storage, holding `who`'s chain, with a relay a test answers by hand. */
async function home<T>(who: PeerPerson, run: (rig: Rig) => Promise<T>): Promise<T> {
  const stub = syloStub(env, `${b64(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  return runInDurableObject(stub, async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", who.account, state.storage, () => Date.now());
    const rig: Rig = {
      desk: undefined as unknown as PeersDesk,
      keys,
      storage: state.storage,
      told: [],
      came: [],
      cards: [],
      results: [],
      handed: [],
      rekeys: 0,
    };
    const host: PeersHost = {
      storage: state.storage,
      keys,
      backend: undefined,
      route: { notHere: "home" },
      heads: () => async (from) => who.person.heads.slice(from),
      refusesRoute: () => false,
      now: () => Date.now(),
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
      changed: () => undefined,
      // The relay stores the items and asks for the alert: the runtime never does.
      alert: () => {
        throw new Error("the runtime asked for an alert");
      },
      came: (item) => {
        rig.came.push(item.id);
      },
      relay: {
        ready: async () => rig.cards.shift(),
        hand: async (_to, envelope) => {
          rig.handed.push(envelope);
          const result = rig.results.shift();
          return result === undefined ? undefined : { type: "peer_put_result", id: 1, ...result };
        },
        tell: (frame) => {
          rig.told.push(frame);
          return true;
        },
      },
    };
    (rig as { desk: PeersDesk }).desk = new PeersDesk(host);
    await keys.loadChain(host.heads());
    return run(rig);
  });
}

/** A `peers` secret released to the desk's keys, as a full device's sub-intent releases one. */
async function release(rig: Rig, who: PeerPerson): Promise<void> {
  // The session's keys first, where none are held: a pass runs only while `core` is held (rule 43).
  const frames = [...(rig.keys.holds("core") ? [] : [who.person.session(rig.keys.activationKey)]), who.peersIntent(rig.keys.activationKey)];
  for (const frame of frames) {
    const opened = await rig.keys.openSession(
      decodeBase64url(frame.intent) ?? new Uint8Array(),
      decodeBase64url(frame.sealedKeys) ?? new Uint8Array(),
      async () => who.person.heads,
    );
    expect(opened).toMatchObject({ ok: true });
  }
}

/** The number a pin of `who`'s was signed at; 0 for one `who`'s chain doesn't take, which the relay would hand all the same. */
function pinnedAt(who: PeerPerson, pin: Uint8Array): number {
  try {
    return who.pinned(pin).n;
  } catch {
    return 0;
  }
}

/** What the relay hands for an item `from` sealed to `to`: the envelope, the pin, and `from`'s record. */
function handed(
  from: PeerPerson,
  to: PeerPerson,
  pin: Uint8Array,
  options: { readonly envelope?: Uint8Array; readonly cards?: readonly Uint8Array[] } = {},
): PeerItemFrame {
  return {
    type: "peer_item",
    from: from.id,
    at: Date.now(),
    item: b64(options.envelope ?? from.seal({ to: to.account, card: cardOf(to) })),
    pin: b64(pin),
    first: b64(from.line[0] as Uint8Array),
    // From the pinned number on, as the relay reads the record: a pin at 0 has statement 0 again.
    line: from.line.slice(pinnedAt(to, pin)).map(b64),
    cards: (options.cards ?? [cardOf(from)]).map(b64),
  };
}

const acks = (rig: Rig): string[] => rig.told.flatMap((frame) => (frame.type === "peer_ack" ? [frame.outcome] : []));
const states = (rig: Rig): string[] => rig.told.flatMap((frame) => (frame.type === "peer_state" ? [frame.state] : []));

/** A full device of `who`'s pins `contact` over its channel (the client protocol, rule 1113): the one way a contact enters a home's list. */
async function pinned(rig: Rig, who: PeerPerson, contact: PeerPerson, pin: Uint8Array = who.pinFor(contact, cardOf(contact))): Promise<Uint8Array> {
  expect(await rig.desk.set({ type: "contacts_set", requestId: "p", list: "contacts", op: "add", account: contact.id, pin: b64(pin) })).toMatchObject({
    ok: true,
  });
  return pin;
}

describe.skipIf(testBuild() === undefined)("a home's opening of what its relay hands", { timeout: 300_000 }, () => {
  it("checks the pin and the record itself, holds the item until a release, opens it once however often it is handed, and answers", async () => {
    const [ben, xia] = [await PeerPerson.make(), await PeerPerson.make()];
    await home(ben, async (rig) => {
      rig.desk.homeSelf({ type: "peer_self", at: Date.now(), restricted: false, termsOk: true, testPeers: [xia.id], card: b64(cardOf(ben)) });
      const pin = await pinned(rig, ben, xia);
      const item = handed(xia, ben, pin);
      await rig.desk.homeItem(item);
      // No secret: no answer yet, and the devices see something to open.
      expect(acks(rig)).toEqual([]);
      expect(rig.desk.frame()).toMatchObject({ openable: 1, contacts: 1, testPeers: [xia.id] });
      await release(rig, ben);
      await rig.desk.keysCame();
      expect(acks(rig)).toEqual(["opened"]);
      expect(rig.came).toHaveLength(1);
      expect(rig.desk.frame().openable).toBe(0);
      // A relay that hands the same envelope again gets it opened once: answered, and told no device again.
      await release(rig, ben);
      await rig.desk.homeItem(item);
      expect(acks(rig)).toEqual(["opened", "opened"]);
      expect(rig.came).toHaveLength(1);
      // From 1.6 a contact is admitted for `hello` though no test pair names it (the people spec, rule 38): its hello opens.
      rig.desk.homeSelf({ type: "peer_self", at: Date.now(), restricted: false, termsOk: true, testPeers: [] });
      await rig.desk.homeItem(handed(xia, ben, pin));
      expect(acks(rig)).toEqual(["opened", "opened", "opened"]);
      expect(rig.came).toHaveLength(2);
      // An item of a kind or a sender this account doesn't admit opens and is dropped: a kind with words from a contact, and a hello from a contact blocked.
      await rig.desk.homeItem(handed(xia, ben, pin, { envelope: xia.seal({ to: ben.account, card: cardOf(ben), kind: "note", body: Uint8Array.of(1) }) }));
      expect(await rig.desk.set({ type: "contacts_set", requestId: "b", list: "blocked", op: "add", account: xia.id })).toMatchObject({ ok: true });
      await rig.desk.homeItem(handed(xia, ben, pin));
      expect(acks(rig)).toEqual(["opened", "opened", "opened", "dropped", "dropped"]);
      expect(rig.came).toHaveLength(2);
    });
  });

  it("takes no contact from the relay, no pin behind the one it keeps, and lets no line or card the relay supplies change a contact's state", async () => {
    const [ben, xia, zed] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await home(ben, async (rig) => {
      rig.desk.homeSelf({ type: "peer_self", at: Date.now(), restricted: false, termsOk: true, testPeers: [xia.id, zed.id] });
      await release(rig, ben);
      // A pin for an account with no contact here, even one Ben's own device signed: no contact is made. The answer is `moved`, so the relay keeps the
      // envelope unhanded, and nothing of the relay's lists is touched from an answer.
      await rig.desk.homeItem(handed(xia, ben, ben.pinFor(xia, cardOf(xia))));
      await rig.desk.homeItem(handed(xia, ben, zed.pinFor(xia, cardOf(xia))));
      expect(acks(rig)).toEqual(["moved", "moved"]);
      expect(rig.told.filter((frame) => frame.type !== "peer_ack")).toEqual([]);
      expect(rig.desk.frame().contacts).toBe(0);
      // A pin of Ben's own device, and later a newer one past a `set` statement: the older one handed after is no pin over it.
      const first = await pinned(rig, ben, xia);
      xia.restate();
      const newer = ben.pinFor(xia, cardOf(xia), ben.pinned(first));
      await rig.desk.homeItem(handed(xia, ben, newer));
      await rig.desk.homeItem(handed(xia, ben, first));
      expect(acks(rig)).toEqual(["moved", "moved", "opened", "opened"]);
      const kept = rig.storage.sql.exec("SELECT pin FROM peer_contacts").one().pin as ArrayBuffer;
      expect(new Uint8Array(kept)).toEqual(newer);
      // A card that isn't Xia's, garbage for a card, and a statement 0 of another line, as a relay could make them up: each is not used, the contact's
      // state stays as it was, and the item opens under the card the runtime verified itself.
      const state = (): unknown => rig.storage.sql.exec("SELECT state, card_epoch FROM peer_contacts").one();
      const before = state();
      await rig.desk.homeItem(handed(xia, ben, newer, { cards: [cardOf(zed)] }));
      await rig.desk.homeItem(handed(xia, ben, newer, { cards: [new Uint8Array([1, 2, 3])] }));
      await rig.desk.homeItem({ ...handed(xia, ben, newer), first: b64(zed.line[0] as Uint8Array), line: zed.line.map(b64) });
      expect(acks(rig).slice(4)).toEqual(["opened", "opened", "opened"]);
      expect(state()).toEqual(before);
      expect(states(rig).filter((each) => each !== "ok")).toEqual([]);
    });
  });

  it("forgets a contact only on a device's word, tells the relay the removal again at a tunnel's start, and takes it again only from a device", async () => {
    const [ben, xia] = [await PeerPerson.make(), await PeerPerson.make()];
    await home(ben, async (rig) => {
      rig.desk.homeSelf({ type: "peer_self", at: Date.now(), restricted: false, termsOk: true, testPeers: [xia.id] });
      const pin = await pinned(rig, ben, xia);
      // Each change a device makes over its channel is told the relay, which keeps the lists for its store-time checks, with the contact's state.
      expect(rig.told).toEqual([
        { type: "peer_list", list: "contacts", op: "add", account: xia.id, pin: b64(pin) },
        { type: "peer_state", account: xia.id, state: "ok" },
      ]);
      expect(await rig.desk.set({ type: "contacts_set", requestId: "r", list: "contacts", op: "remove", account: xia.id })).toMatchObject({ ok: true });
      await release(rig, ben);
      await rig.desk.homeItem(handed(xia, ben, pin));
      expect(acks(rig)).toEqual(["moved"]);
      expect(rig.desk.frame().contacts).toBe(0);
      // At a tunnel's start the relay is told the lists whole: the removed contact isn't named, which drops it there too.
      rig.desk.homeLists();
      expect(rig.told.at(-1)).toEqual({
        type: "peer_snapshot",
        part: 0,
        last: true,
        contacts: [],
        pins: [],
        states: [],
        blocked: [],
        muted: [],
      });
      // A device adds it again: taken.
      await pinned(rig, ben, xia, pin);
      await rig.desk.homeItem(handed(xia, ben, pin));
      expect(acks(rig)).toEqual(["moved", "opened"]);
    });
  });

  it("tells the relay a device's removal of a contact this computer never held, and answers the device ok", async () => {
    const [ben, xia] = [await PeerPerson.make(), await PeerPerson.make()];
    await home(ben, async (rig) => {
      expect(await rig.desk.set({ type: "contacts_set", requestId: "r", list: "contacts", op: "remove", account: xia.id })).toEqual({
        type: "contacts_result",
        requestId: "r",
        ok: true,
      });
      expect(rig.told).toEqual([{ type: "peer_list", list: "contacts", op: "remove", account: xia.id }]);
    });
  });

  it("opens nothing of a sender blocked only at the backend, whose block reaches it from the relay with the account's own read", async () => {
    const [ben, xia] = [await PeerPerson.make(), await PeerPerson.make()];
    await home(ben, async (rig) => {
      const self = { type: "peer_self", at: Date.now(), restricted: false, termsOk: true, testPeers: [xia.id] } as const;
      // The relay's blocked list in two parts: taken whole at the second, and not before.
      rig.desk.homeSelf({ ...self, blocked: [b64(new Uint8Array(32).fill(3))], more: true });
      rig.desk.homeSelf({ ...self, blocked: [xia.id] });
      const pin = await pinned(rig, ben, xia);
      await release(rig, ben);
      await rig.desk.homeItem(handed(xia, ben, pin));
      expect(acks(rig)).toEqual(["dropped"]);
      expect(rig.came).toEqual([]);
      // Its devices list no block of their own: the relay's list is its own, and lifted when the relay's next read no longer holds it.
      expect(rig.desk.frame().blocked).toBe(0);
      rig.desk.homeSelf({ ...self, blocked: [] });
      await rig.desk.homeItem(handed(xia, ben, pin));
      expect(acks(rig)).toEqual(["dropped", "opened"]);
    });
  });

  it("takes the relay's blocked list only whole: a list a tunnel's end cut short is dropped, and the next comes whole and once each", async () => {
    const [ben] = [await PeerPerson.make()];
    await home(ben, async (rig) => {
      const self = { type: "peer_self", at: Date.now(), restricted: false, termsOk: true, testPeers: [] } as const;
      const told = (): string[] =>
        rig.storage.sql
          .exec("SELECT account FROM peer_told_blocks ORDER BY account")
          .toArray()
          .map((row) => b64(new Uint8Array(row.account as ArrayBuffer)));
      const [a, b, c] = [b64(new Uint8Array(32).fill(1)), b64(new Uint8Array(32).fill(2)), b64(new Uint8Array(32).fill(3))];
      rig.desk.homeSelf({ ...self, blocked: [a] });
      expect(told()).toEqual([a]);
      // A part, then the tunnel goes: nothing of it is taken.
      rig.desk.homeSelf({ ...self, blocked: [b], more: true });
      rig.desk.homeClosed();
      // The next tunnel's list, whole, with an account told twice: exactly that list.
      rig.desk.homeSelf({ ...self, blocked: [c, a], more: true });
      rig.desk.homeSelf({ ...self, blocked: [c] });
      expect(told()).toEqual([a, c].sort());
    });
  });

  it("takes no blocked list of more parts than the relay's can have: the one before stands, and is never cut", async () => {
    const [ben] = [await PeerPerson.make()];
    await home(ben, async (rig) => {
      const self = { type: "peer_self", at: Date.now(), restricted: false, termsOk: true, testPeers: [] } as const;
      const told = (): number => Number(rig.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_told_blocks").one().n);
      const account = (fill: number): string => b64(new Uint8Array(32).fill(fill));
      rig.desk.homeSelf({ ...self, blocked: [account(1), account(2)] });
      expect(told()).toBe(2);
      // Ten parts: past the bound, so none of it is taken, not even its first six.
      for (let part = 0; part < 10; part += 1) {
        rig.desk.homeSelf({ ...self, blocked: [account(10 + part)], ...(part < 9 ? { more: true } : {}) });
      }
      expect(told()).toBe(2);
      // Six parts, the most: taken whole.
      for (let part = 0; part < 6; part += 1) {
        rig.desk.homeSelf({ ...self, blocked: [account(30 + part)], ...(part < 5 ? { more: true } : {}) });
      }
      expect(told()).toBe(6);
    });
  });

  it("tells its relay its lists whole at a tunnel's start, in parts that each fit a frame", async () => {
    const [ben, xia] = [await PeerPerson.make(), await PeerPerson.make()];
    await home(ben, async (rig) => {
      const pin = await pinned(rig, ben, xia);
      const many = Array.from({ length: 3000 }, (_, at) => b64(Uint8Array.from({ length: 32 }, (__, byte) => (at >> (byte % 2 === 0 ? 0 : 8)) & 255)));
      for (const account of new Set(many)) {
        await rig.desk.set({ type: "contacts_set", requestId: "b", list: "blocked", op: "add", account });
      }
      rig.told.splice(0);
      rig.desk.homeLists();
      const parts = rig.told.filter((frame) => frame.type === "peer_snapshot");
      expect(parts.map((part) => [part.part, part.last])).toEqual([
        [0, false],
        [1, true],
      ]);
      expect(parts.flatMap((part) => part.contacts)).toEqual([xia.id]);
      expect(parts.flatMap((part) => part.pins)).toEqual([b64(pin)]);
      expect(new Set(parts.flatMap((part) => part.blocked)).size).toBe(new Set(many).size);
      for (const part of parts) {
        expect(() => encodeRelayFrame("to_relay", part)).not.toThrow();
      }
    });
  });

  it("takes when the relay stored an item no later than its own clock, and no earlier than when it first saw the id", async () => {
    const [ben, xia] = [await PeerPerson.make(), await PeerPerson.make()];
    await home(ben, async (rig) => {
      rig.desk.homeSelf({ type: "peer_self", at: Date.now(), restricted: false, termsOk: true, testPeers: [xia.id] });
      const pin = await pinned(rig, ben, xia);
      const envelope = xia.seal({ to: ben.account, card: cardOf(ben) });
      const seen = Date.now();
      // The relay says it stored it a day ago, then a day ahead: neither is taken.
      await rig.desk.homeItem({ ...handed(xia, ben, pin, { envelope }), at: seen - 86_400_000 });
      await rig.desk.homeItem({ ...handed(xia, ben, pin, { envelope }), at: seen + 86_400_000 });
      const stored = rig.desk.homeStored();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toBeGreaterThanOrEqual(seen);
      expect(stored[0]).toBeLessThanOrEqual(Date.now());
    });
  });
});

describe.skipIf(testBuild() === undefined)("a home's sending through its relay", { timeout: 300_000 }, () => {
  async function send(rig: Rig, to: PeerPerson): Promise<PeerResultFrame> {
    return rig.desk.send({ type: "peer_send", requestId: "s", kind: "hello", to: to.id }, { key: rig, full: true });
  }

  function ready(rig: Rig, ben: PeerPerson, xia: PeerPerson, card: Uint8Array = cardOf(xia), pin = ben.pinFor(xia, cardOf(xia))): void {
    rig.cards.push({
      type: "peer_card",
      id: 1,
      pin: b64(pin),
      first: b64(xia.line[0] as Uint8Array),
      line: xia.line.map(b64),
      card: b64(card),
      own: b64(cardOf(ben)),
    });
  }

  it("takes the relay's refusal, checks what it hands itself, asks for its own secret, seals and hands the item over", async () => {
    const [ben, xia, zed] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await home(ben, async (rig) => {
      // No tunnel, then the relay's refusal of rule 42's first three steps, as it said it.
      expect(await send(rig, xia)).toMatchObject({ result: "waiting" });
      rig.cards.push({ type: "peer_card", id: 1, code: "restricted" });
      expect(await send(rig, xia)).toMatchObject({ result: "restricted" });
      // A contact no device pinned here: none, whatever the relay hands.
      ready(rig, ben, xia);
      expect(await send(rig, xia)).toMatchObject({ result: "no_contact" });
      // A card that doesn't verify under the pin is not used: `no_card`, before its own keys are looked at, and the contact's state stays.
      await pinned(rig, ben, xia);
      ready(rig, ben, xia, cardOf(zed));
      expect(await send(rig, xia)).toMatchObject({ result: "no_card" });
      expect(states(rig).filter((each) => each !== "ok")).toEqual([]);
      expect(rig.handed).toEqual([]);
    });
    await home(ben, async (rig) => {
      await pinned(rig, ben, xia);
      // With no secret of its own card's epoch: `no_keys`, and the devices are asked for one.
      ready(rig, ben, xia);
      expect(await send(rig, xia)).toMatchObject({ result: "no_keys" });
      expect(rig.rekeys).toBe(1);
      await release(rig, ben);
      ready(rig, ben, xia);
      rig.results.push({ answer: "held" });
      const sent = await send(rig, xia);
      expect(sent).toMatchObject({ result: "sent" });
      // Sealed to the card it verified, as this account, with the id it reports.
      const header = rig.keys.envelopeHeader(rig.handed[0] ?? new Uint8Array());
      expect(b64(header?.ctx.to as Uint8Array)).toBe(xia.id);
      expect(b64(header?.ctx.from as Uint8Array)).toBe(ben.id);
      expect(b64(header?.ctx.id as Uint8Array)).toBe(sent.id);
      // The secret went with the send.
      expect(rig.keys.peersHeld()).toBeUndefined();
    });
  });

  it("seals the same item again to a newer card a stale_key brings that it verifies itself, and uses no card of another identity", async () => {
    const [ben, xia, zed] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await home(ben, async (rig) => {
      await pinned(rig, ben, xia);
      await release(rig, ben);
      ready(rig, ben, xia);
      const turned = xia.turn();
      rig.results.push({ answer: "stale_key", card: b64(turned) }, { answer: "held" });
      expect(await send(rig, xia)).toMatchObject({ result: "sent" });
      expect(rig.handed).toHaveLength(2);
      const ids = rig.handed.map((envelope) => b64(rig.keys.envelopeHeader(envelope)?.ctx.id as Uint8Array));
      expect(ids[0]).toBe(ids[1]);
      // A card of another identity: not used, so the send waits, and the contact's state stays as it was.
      await release(rig, ben);
      ready(rig, ben, xia, turned);
      rig.results.push({ answer: "stale_key", card: b64(cardOf(zed)) });
      expect(await send(rig, xia)).toMatchObject({ result: "waiting" });
      expect(states(rig).filter((each) => each !== "ok")).toEqual([]);
      expect(rig.storage.sql.exec("SELECT state FROM peer_contacts").one().state).toBe("ok");
    });
  });
});
