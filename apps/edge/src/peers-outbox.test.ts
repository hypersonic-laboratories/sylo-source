// The outbox (./peers-outbox.ts) over a real object's storage, the real desk and the real crypto core, with the backend and the other Sylo's route answered by
// hand: what is kept and what is refused, when an item is sealed, put, put again and given up, what survives a stop in the middle of a call, and what nothing in
// the clear ever holds (the people spec, rules 66 to 69 and 73). At home its relay stands in for the route (rule 48).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { PeerItemRecord, PeersReason } from "@sylo/protocol/client/requests";
import { describe, expect, it, vi } from "vitest";
import { History } from "./history.ts";
import { PEER_TABLES, type PeerAnswer } from "./peer-store.ts";
import { PeersDesk, type PeersHost, type PeersRelay } from "./peers.ts";
import { KEPT_BYTES, peerItemContext } from "./peers-outbox.ts";
import type { SealedStore } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import type { SyloBackend } from "./sylo-backend.ts";
import { type LiveIntent, SyloKeys } from "./sylo-keys.ts";
import { PeerPerson, testBuild } from "./test-peers.ts";

const b64 = encodeBase64url;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WORDS = "Could you water the plants on Friday";

interface Call {
  readonly to: string;
  readonly id: string;
  readonly at: number;
  readonly exp: number;
  readonly kid: string;
  readonly size: number;
  readonly envelope: Uint8Array;
}

interface Rig {
  desk: PeersDesk;
  readonly keys: SyloKeys;
  readonly storage: DurableObjectStorage;
  readonly clock: { now: number };
  readonly self: { restricted: boolean; termsOk: boolean; card: Uint8Array | undefined; down: boolean };
  /** The accounts of the person's own `contact` records, or none where they can't be read. */
  contacts: readonly string[] | undefined;
  readonly records: Map<string, { line: readonly Uint8Array[]; card?: Uint8Array }>;
  readonly calls: Call[];
  /** What the other Sylo answers next; `held` past the last. A function runs while the call is out. */
  readonly answers: (PeerAnswer | (() => Promise<PeerAnswer>))[];
  refuses: boolean;
  readonly logs: unknown[];
  readonly copies: { puts: number; readonly drops: string[] };
  readonly wakes: number[];
  rekeys: number;
  relay?: PeersRelay;
  /** Another desk on the same storage, as after a stop. */
  restart(): void;
}

const hosts = (rig: Rig, ana: PeerPerson): PeersHost => ({
  storage: rig.storage,
  keys: rig.keys,
  backend: {
    peopleSelf: async () =>
      rig.self.down
        ? { ok: false, status: 503, code: "unavailable" }
        : {
            ok: true,
            body: {
              blocks: [],
              restricted: rig.self.restricted,
              terms_ok: rig.self.termsOk,
              ...(rig.self.card === undefined ? {} : { card: b64(rig.self.card) }),
            },
          },
    person: async (contact, n) => {
      const record = rig.records.get(b64(contact));
      const [first] = record?.line ?? [];
      return record === undefined || first === undefined
        ? { ok: false, status: 404, code: "person_unknown" }
        : {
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
  route:
    rig.relay === undefined
      ? {
          put: async (_from, to, envelope) => {
            const header = rig.keys.envelopeHeader(envelope);
            rig.calls.push({
              to: b64(to),
              id: b64(header?.ctx.id as Uint8Array),
              at: Number(header?.ctx.at),
              exp: Number(header?.ctx.exp),
              kid: b64(header?.kid ?? new Uint8Array()),
              size: envelope.length,
              envelope,
            });
            const next = rig.answers.shift() ?? { answer: "held" };
            return typeof next === "function" ? next() : next;
          },
        }
      : { notHere: "home" },
  ...(rig.relay === undefined ? {} : { relay: rig.relay }),
  heads: () => async (from) => ana.person.heads.slice(from),
  refusesRoute: () => rig.refuses,
  contacts: async () => rig.contacts,
  now: () => rig.clock.now,
  log: (event, fields) => void rig.logs.push([event, fields]),
  waiting: () => undefined,
  wake: (at) => void rig.wakes.push(at),
  copies: {
    put: () => {
      rig.copies.puts += 1;
    },
    drop: (ctx) => void rig.copies.drops.push(ctx.id),
  },
  rekey: () => {
    rig.rekeys += 1;
  },
  changed: () => undefined,
  came: () => undefined,
});

/** Ana's Sylo with its session's keys, her card, and every one of `contacts` pinned. */
async function rigged(ana: PeerPerson, contacts: readonly PeerPerson[], run: (rig: Rig) => Promise<void>, relay?: PeersRelay): Promise<void> {
  const stub = syloStub(env, `${b64(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const clock = { now: Date.now() };
    const keys = new SyloKeys(cryptoModule, "local", ana.account, state.storage, () => clock.now);
    const rig: Rig = {
      desk: undefined as unknown as PeersDesk,
      keys,
      storage: state.storage,
      clock,
      self: { restricted: false, termsOk: true, card: ana.card(), down: false },
      contacts: contacts.map((contact) => contact.id),
      records: new Map(),
      calls: [],
      answers: [],
      refuses: false,
      logs: [],
      copies: { puts: 0, drops: [] },
      wakes: [],
      rekeys: 0,
      ...(relay === undefined ? {} : { relay }),
      restart: () => {
        rig.desk = new PeersDesk(hosts(rig, ana));
      },
    };
    rig.restart();
    await keys.loadChain(async (from) => ana.person.heads.slice(from));
    await session(rig, ana);
    for (const contact of contacts) {
      await pinned(rig, ana, contact);
    }
    await run(rig);
  });
}

async function open(rig: Rig, ana: PeerPerson, frame: { readonly intent: string; readonly sealedKeys: string }, reason?: PeersReason): Promise<void> {
  const opened = await rig.keys.openSession(
    decodeBase64url(frame.intent) ?? new Uint8Array(),
    decodeBase64url(frame.sealedKeys) ?? new Uint8Array(),
    async () => ana.person.heads,
    [],
    reason,
  );
  expect(opened).toMatchObject({ ok: true });
}

/** The keys of a session, `core` among them, for an hour from the rig's clock. */
const session = (rig: Rig, ana: PeerPerson): Promise<void> =>
  open(rig, ana, ana.person.session(rig.keys.activationKey, { nbf: rig.clock.now - 1000, exp: rig.clock.now + HOUR - 1000 }));

/** A release of the `peers` secret, and everything it did. */
async function release(rig: Rig, ana: PeerPerson, reason: PeersReason = "send"): Promise<void> {
  await open(rig, ana, ana.peersIntent(rig.keys.activationKey, undefined, rig.clock.now), reason);
  await rig.desk.keysCame(reason);
}

async function pinned(rig: Rig, ana: PeerPerson, contact: PeerPerson): Promise<void> {
  rig.records.set(contact.id, { line: contact.line, card: contact.card() });
  const pin = b64(ana.pinFor(contact, contact.card()));
  expect(await rig.desk.set({ type: "contacts_set", requestId: "pin", list: "contacts", op: "add", account: contact.id, pin })).toMatchObject({ ok: true });
  await rig.desk.outbox.run();
}

/** Removed or blocked as the app does it: the device deletes its `contact` record too (rule 59). */
const remove = (rig: Rig, contact: PeerPerson, list: "contacts" | "blocked" = "contacts"): Promise<unknown> => {
  rig.contacts = rig.contacts?.filter((account) => account !== contact.id);
  return rig.desk.set({ type: "contacts_set", requestId: "set", list, op: list === "blocked" ? "add" : "remove", account: contact.id });
};

async function tell(rig: Rig, to: PeerPerson, text: string = WORDS): Promise<string> {
  const kept = await rig.desk.outbox.keep({ kind: "request", to: to.account, text, after: 7 });
  if (!kept.ok) {
    throw new Error(`not kept: ${kept.code}`);
  }
  await rig.desk.outbox.run();
  return kept.record;
}

const stateOf = (rig: Rig, record: string): string | undefined => rig.desk.outbox.cards().find((card) => card.record === record)?.state;
const pass = async (rig: Rig, ms: number): Promise<void> => {
  rig.clock.now += ms;
  await rig.desk.outbox.run();
};

/** Every cell of this object's own tables, as text. */
function clear(rig: Rig): string {
  const latin = new TextDecoder("latin1");
  const cells = [...PEER_TABLES].flatMap((table) => rig.storage.sql.exec(`SELECT * FROM ${table}`).toArray());
  const text = cells.flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? latin.decode(value) : String(value))));
  return [...text, ...[...rig.storage.kv.list()].map((entry) => JSON.stringify(entry))].join("\n");
}

describe.skipIf(testBuild() === undefined)("keeping an item to send", { timeout: 120_000 }, () => {
  it("keeps it sealed with no secret held, asks for one, and seals and sends it with its whole life ahead when a release to send comes", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const record = await tell(rig, ben);
      expect(record).toMatch(/^[A-Za-z0-9_-]{22}$/u);
      expect(rig.calls).toEqual([]);
      expect(stateOf(rig, record)).toBe("sending");
      expect(rig.desk.waits()).toMatchObject({ send: true });
      expect(rig.rekeys).toBe(1);
      // A second one that waits asks an older app for nothing more.
      await tell(rig, ben, "And the balcony");
      expect(rig.rekeys).toBe(1);
      rig.clock.now += 10 * MINUTE;
      await release(rig, ana);
      expect(rig.calls).toHaveLength(2);
      expect(rig.calls[0]).toMatchObject({ to: ben.id, at: rig.clock.now, exp: rig.clock.now + 7 * DAY });
      expect(stateOf(rig, record)).toBe("sent");
      expect(rig.keys.peersHeld()).toBeUndefined();
      expect(rig.desk.waits()).toMatchObject({ send: false });
      expect(rig.storage.sql.exec("SELECT * FROM peer_outbox").toArray()).toEqual([]);
      expect(rig.storage.kv.get("peers.reach")).toMatchObject({ items: 2, calls: 2 });
    });
  });

  it("goes with an open release too", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const record = await tell(rig, ben);
      await release(rig, ana, "open");
      expect(stateOf(rig, record)).toBe("sent");
    });
  });

  it("keeps nothing and says why for its own standing, the contact and the text, and waits for everything else", async () => {
    const [ana, ben, cat] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const keep = (to: PeerPerson, text = WORDS) => rig.desk.outbox.keep({ kind: "ask", to: to.account, text, after: 0 });
      const none = () => rig.storage.sql.exec("SELECT COUNT(*) AS n FROM people_items").one().n;
      rig.refuses = true;
      expect(await keep(ben)).toEqual({ ok: false, code: "not_available" });
      rig.refuses = false;
      for (const [change, code] of [
        [{ restricted: true }, "restricted"],
        [{ restricted: false, termsOk: false }, "terms_required"],
      ] as const) {
        Object.assign(rig.self, change);
        rig.clock.now += 10 * MINUTE + 1;
        expect(await keep(ben)).toEqual({ ok: false, code });
      }
      rig.self.termsOk = true;
      rig.clock.now += 10 * MINUTE + 1;
      expect(await keep(cat)).toEqual({ ok: false, code: "no_contact" });
      // The body's 60000 bytes are the only bound: 59991 of text is taken whole, one more is refused and never cut.
      expect(await keep(ben, "a".repeat(59_992))).toEqual({ ok: false, code: "too_large" });
      expect(await keep(ben, " \n ")).toEqual({ ok: false, code: "malformed_item_body" });
      expect(await keep(ben, "to\u202Eward")).toEqual({ ok: false, code: "malformed_item_body" });
      expect(await keep(ben, "\uD800")).toEqual({ ok: false, code: "malformed_item_body" });
      expect(none()).toBe(0);
      expect(await keep(ben, "a".repeat(59_991))).toMatchObject({ ok: true });
      // A standing that can't be read, and a day whose reach is used up, only wait.
      rig.self.down = true;
      rig.clock.now += 10 * MINUTE + 1;
      expect(await keep(ben)).toMatchObject({ ok: true });
      expect(none()).toBe(2);
    });
  });

  it("holds no word in any clear column, key or log, and a record sealed at rest", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const record = await tell(rig, ben);
      const kept = clear(rig);
      rig.answers.push({ answer: "busy" });
      await release(rig, ana);
      const latin = new TextDecoder("latin1");
      const sealed = rig.storage.sql
        .exec("SELECT sealed FROM people_items")
        .toArray()
        .map((row) => latin.decode(row.sealed as ArrayBuffer))
        .join("");
      for (const text of [kept, clear(rig), sealed]) {
        expect(text).not.toContain("plants");
        expect(text).not.toMatch(/\b(?:request|ask|answer|withdraw)\b/u);
      }
      const logs = JSON.stringify(rig.logs);
      expect(logs).toContain("peers.outbox");
      for (const secret of ["plants", ben.id, ana.id, record, rig.calls[0]?.id ?? "none"]) {
        expect(logs).not.toContain(secret);
      }
    });
  });
});

describe.skipIf(testBuild() === undefined)("putting it", { timeout: 120_000 }, () => {
  it("puts the same envelope again after `busy`, with no key held, at one minute, five, fifteen and then every hour, and starts over once it is held", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const record = await tell(rig, ben);
      rig.answers.push(...Array.from({ length: 6 }, (): PeerAnswer => ({ answer: "busy" })));
      await release(rig, ana);
      expect(stateOf(rig, record)).toBe("sent");
      expect(rig.wakes.at(-1)).toBe(rig.clock.now + MINUTE);
      for (const wait of [MINUTE, 5 * MINUTE, 15 * MINUTE, HOUR, HOUR]) {
        const before = rig.calls.length;
        await pass(rig, wait - 1);
        expect(rig.calls).toHaveLength(before);
        await pass(rig, 1);
        expect(rig.calls).toHaveLength(before + 1);
      }
      // The session ended long ago: `held` is noted with no key, and reaches the record when a session's keys are back.
      expect(rig.keys.holds("core")).toBe(false);
      await pass(rig, HOUR);
      expect(new Set(rig.calls.map((call) => b64(call.envelope))).size).toBe(1);
      expect(rig.storage.sql.exec("SELECT done, envelope FROM peer_outbox").toArray()).toEqual([{ done: "held", envelope: null }]);
      expect(rig.storage.sql.exec("SELECT * FROM peer_waits").toArray()).toEqual([]);
      expect(rig.storage.kv.get("peers.reach")).toMatchObject({ calls: expect.any(Number) });
      await session(rig, ana);
      await pass(rig, 0);
      expect(rig.storage.sql.exec("SELECT * FROM peer_outbox").toArray()).toEqual([]);
      const calls = rig.calls.length;
      await pass(rig, 10 * HOUR);
      expect(rig.calls).toHaveLength(calls);
    });
  });

  it("lets a shorter item past a long one that was answered later, puts the shortest first after the wait, and holds each receiver apart", async () => {
    const [ana, ben, cat] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben, cat], async (rig) => {
      await tell(rig, ben, "l".repeat(5000));
      rig.answers.push({ answer: "busy" });
      await release(rig, ana);
      const [long] = rig.calls;
      await tell(rig, ben, "s".repeat(50));
      await tell(rig, ben, "x".repeat(6000));
      await tell(rig, cat, "c".repeat(6000));
      rig.clock.now += 1000;
      await release(rig, ana);
      // The short one and Cat's went at once; the longer one waits with the first.
      expect(rig.calls.slice(1).map((call) => [call.to, call.size < 1000])).toEqual([
        [ben.id, true],
        [cat.id, false],
      ]);
      rig.answers.push({ answer: "busy" });
      await pass(rig, MINUTE);
      expect(rig.calls.slice(3).map((call) => call.id)).toEqual([long?.id]);
      await pass(rig, 5 * MINUTE);
      expect(rig.calls.slice(4).map((call) => call.id === long?.id)).toEqual([true, false]);
    });
  });

  it("reads `gone` as sent and then expired, and puts nothing more; any other refusal fails it", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const [gone, refused] = [await tell(rig, ben), await tell(rig, ben)];
      rig.answers.push({ answer: "gone" }, { answer: "refused", code: "too_large" });
      await release(rig, ana);
      expect([stateOf(rig, gone), stateOf(rig, refused)]).toEqual(["sent", "failed"]);
      await pass(rig, 7 * DAY);
      expect([stateOf(rig, gone), stateOf(rig, refused)]).toEqual(["expired", "failed"]);
      expect(rig.calls).toHaveLength(2);
    });
  });

  it("seals to the newer card a `stale_key` brings and puts it once more; a second one waits for the next release, under the same id and times", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      await tell(rig, ben);
      const newer = ben.turn();
      rig.answers.push({ answer: "stale_key", card: newer }, { answer: "stale_key", card: newer });
      await release(rig, ana);
      expect(rig.calls).toHaveLength(2);
      expect(rig.calls[1]?.kid).not.toBe(rig.calls[0]?.kid);
      expect(rig.desk.waits()).toMatchObject({ send: true });
      await pass(rig, HOUR - 1);
      expect(rig.calls).toHaveLength(2);
      await session(rig, ana);
      await release(rig, ana);
      expect(rig.calls).toHaveLength(3);
      expect(new Set(rig.calls.map((call) => `${call.id} ${call.at} ${call.exp}`)).size).toBe(1);
      expect(rig.storage.kv.get("peers.reach")).toMatchObject({ items: 1 });
    });
  });

  it("says its own clock is wrong only while the end is more than a day off, stays Sending, and signs with new times once the clock was put right", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const right = rig.clock.now;
      rig.clock.now += 2 * HOUR;
      await session(rig, ana);
      const record = await tell(rig, ben);
      rig.answers.push({ answer: "refused", code: "bad_envelope" });
      await release(rig, ana);
      expect(rig.desk.outbox.cards()).toEqual([{ record, state: "sending", clock: true }]);
      rig.clock.now = right + MINUTE;
      await rig.desk.outbox.run();
      expect(rig.desk.waits()).toMatchObject({ send: true });
      await release(rig, ana);
      expect(rig.calls).toHaveLength(2);
      expect(rig.calls[1]).toMatchObject({ id: rig.calls[0]?.id, at: right + MINUTE });
      expect(rig.desk.outbox.cards()).toEqual([{ record, state: "sent", clock: false }]);
    });
  });

  it("never sends one item twice: an object that stopped while the call was out puts the same envelope again, and the card reads Sent", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const record = await tell(rig, ben);
      // The call never comes back to the desk that made it.
      rig.answers.push(() => new Promise(() => undefined));
      void release(rig, ana);
      await vi.waitFor(() => expect(rig.calls).toHaveLength(1));
      rig.restart();
      await rig.desk.outbox.run();
      expect(rig.calls).toHaveLength(2);
      expect(rig.calls[1]?.envelope).toEqual(rig.calls[0]?.envelope);
      expect(stateOf(rig, record)).toBe("sent");
      expect(rig.storage.kv.get("peers.reach")).toMatchObject({ items: 1, calls: 2 });
      rig.restart();
      await rig.desk.outbox.run();
      expect(rig.calls).toHaveLength(2);
    });
  });

  it("stops at the day's 1000 new items and 600 calls, and goes on the next UTC day; what was counted once is no new item", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const day = Math.floor(rig.clock.now / DAY);
      const [first, second] = [await tell(rig, ben), await tell(rig, ben)];
      rig.storage.kv.put("peers.reach", { day, items: 999, calls: 0 });
      await release(rig, ana);
      expect([stateOf(rig, first), stateOf(rig, second)]).toEqual(["sent", "sending"]);
      expect(rig.storage.kv.get("peers.reach")).toMatchObject({ items: 1000, calls: 1 });
      expect(rig.wakes.at(-1)).toBe((day + 1) * DAY);
      rig.clock.now = (day + 1) * DAY;
      rig.storage.kv.put("peers.reach", { day: day + 1, items: 0, calls: 600 });
      await rig.desk.outbox.run();
      expect(rig.calls).toHaveLength(1);
      rig.clock.now = (day + 2) * DAY;
      await rig.desk.outbox.run();
      expect(rig.calls).toHaveLength(2);
      expect(stateOf(rig, second)).toBe("sent");
    });
  });
});

describe.skipIf(testBuild() === undefined)("its end", { timeout: 120_000 }, () => {
  it("fails when it was never sealed 7 days after it was kept, expires 7 days after it was sealed, and is deleted 30 days after that", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const sent = await tell(rig, ben);
      await release(rig, ana);
      const never = await tell(rig, ben);
      await pass(rig, 7 * DAY - 1);
      expect([stateOf(rig, sent), stateOf(rig, never)]).toEqual(["sent", "sending"]);
      await pass(rig, 1);
      expect([stateOf(rig, sent), stateOf(rig, never)]).toEqual(["expired", "failed"]);
      expect(rig.wakes.at(-1)).toBe(rig.clock.now + 30 * DAY);
      await pass(rig, 30 * DAY - 1);
      expect(rig.desk.outbox.cards()).toHaveLength(2);
      await pass(rig, 1);
      expect(rig.desk.outbox.cards()).toEqual([]);
      expect(rig.storage.sql.exec("SELECT * FROM people_items").toArray()).toEqual([]);
      expect([...rig.copies.drops].sort()).toEqual([sent, never].sort());
    });
  });

  it("past its bound in bytes lets the records that closed first go, and never an open one", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const records = [await tell(rig, ben), await tell(rig, ben), await tell(rig, ben)] as const;
      for (const record of records.slice(0, 2)) {
        rig.clock.now += 1;
        expect(await rig.desk.outbox.withdraw(record)).toEqual({ ok: true });
      }
      rig.storage.sql.exec("UPDATE peer_cards SET size = ? WHERE record = ?", KEPT_BYTES, records[2]);
      rig.storage.sql.exec("UPDATE peer_cards SET size = 0 WHERE record = ?", records[1]);
      await rig.desk.outbox.run();
      expect(
        rig.desk.outbox
          .cards()
          .map((card) => card.record)
          .sort(),
      ).toEqual(records.slice(1).sort());
    });
  });

  it.each(["contacts", "blocked"] as const)(
    "ends what waits when the contact is taken out of or put on a list (%s): Couldn't send with no put, else Sent",
    async (list) => {
      const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
      await rigged(ana, [ben], async (rig) => {
        const put = await tell(rig, ben);
        rig.answers.push({ answer: "busy" });
        await release(rig, ana);
        const waiting = await tell(rig, ben);
        expect(await remove(rig, ben, list)).toMatchObject({ ok: true });
        expect([stateOf(rig, put), stateOf(rig, waiting)]).toEqual(["sent", "failed"]);
        await pass(rig, HOUR - 1);
        await release(rig, ana).catch(() => undefined);
        expect(rig.calls).toHaveLength(1);
      });
    },
  );

  it("removed while its call is out it stays ended, whatever the call answers", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const record = await tell(rig, ben);
      rig.answers.push(async () => {
        await remove(rig, ben);
        return { answer: "busy" };
      });
      await release(rig, ana);
      await pass(rig, 10 * MINUTE);
      expect(rig.calls).toHaveLength(1);
      expect(stateOf(rig, record)).toBe("sent");
    });
  });

  it("waits for a contact that moved until a device pins the new identity, before and after a put, and refuses a new one meanwhile", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const put = await tell(rig, ben);
      rig.answers.push({ answer: "busy" });
      await release(rig, ana);
      const waiting = await tell(rig, ben, "x".repeat(3000));
      rig.storage.sql.exec("UPDATE peer_contacts SET state = 'moved'");
      expect(await rig.desk.outbox.keep({ kind: "ask", to: ben.account, text: WORDS, after: 0 })).toEqual({ ok: false, code: "contact_moved" });
      await pass(rig, 5 * MINUTE);
      await release(rig, ana);
      expect(rig.calls).toHaveLength(1);
      expect([stateOf(rig, put), stateOf(rig, waiting)]).toEqual(["sent", "sending"]);
      rig.storage.sql.exec("UPDATE peer_contacts SET state = 'ok'");
      await rig.desk.outbox.run();
      await release(rig, ana);
      expect(rig.calls).toHaveLength(3);
      expect(stateOf(rig, waiting)).toBe("sent");
    });
  });

  it("keeps an item and a `withdraw` for a contact whose pin is only missing, as after a move home, and sends them once a device pins it", async () => {
    const [ana, ben, cat] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const put = await tell(rig, ben);
      await release(rig, ana);
      expect(rig.calls).toHaveLength(1);
      rig.storage.sql.exec("DELETE FROM peer_contacts");
      const keep = (to: PeerPerson) => rig.desk.outbox.keep({ kind: "ask", to: to.account, text: WORDS, after: 0 });
      expect(await keep(ben)).toMatchObject({ ok: true });
      expect(await rig.desk.outbox.withdraw(put)).toEqual({ ok: true });
      expect(await keep(cat)).toEqual({ ok: false, code: "no_contact" });
      // Records that can't be read now are no word that there is none: it waits.
      rig.contacts = undefined;
      expect(await keep(ben)).toMatchObject({ ok: true });
      rig.contacts = [];
      expect(await keep(ben)).toEqual({ ok: false, code: "no_contact" });
      await release(rig, ana);
      expect(rig.calls).toHaveLength(1);
      await pinned(rig, ana, ben);
      await release(rig, ana);
      expect(rig.calls).toHaveLength(4);
      expect(stateOf(rig, put)).toBe("withdrawn");
    });
  });

  it("waits for a pin the person's own rotation dropped", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const before = await tell(rig, ben);
      vi.spyOn(rig.keys, "rotations").mockReturnValue(1);
      const after = await tell(rig, ben);
      expect([stateOf(rig, before), stateOf(rig, after)]).toEqual(["sending", "sending"]);
      rig.clock.now += 11 * MINUTE;
      await pinned(rig, ana, ben);
      await release(rig, ana);
      expect(rig.calls).toHaveLength(2);
    });
  });

  it("reads whose a `contact` record is and nothing else of it, and says so when they can't be read", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const id = b64(crypto.getRandomValues(new Uint8Array(16)));
      const body = new TextEncoder().encode(JSON.stringify({ account: ben.id, card: { name: "Ben", creature: "otter" } }));
      const envelope = b64(rig.keys.seal({ use: "record", scope: "core", kind: "contact", id, version: 1 }, body));
      let down: boolean = false;
      const backend = {
        listRecords: async (_intent: unknown, scope: string, kind: string) =>
          down
            ? { ok: false, code: "unreachable" }
            : { ok: true, body: { records: `${scope}/${kind}` === "core/contact" ? [{ id, version: 1, envelope }] : [] } },
      } as unknown as SyloBackend;
      const history = new History({} as SealedStore, rig.keys, backend, () => undefined);
      expect(await history.contactAccounts({} as LiveIntent)).toEqual([ben.id]);
      down = true;
      expect(await history.contactAccounts({} as LiveIntent)).toBeUndefined();
    });
  });

  it("wakes again for an item never sealed: after a standing that couldn't be read, and at the next UTC day when the day's reach is used up", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      // the next noon, so no day ends within the test: never one gone by, before Ana's keys were made
      rig.clock.now = Math.ceil(rig.clock.now / DAY - 0.5) * DAY + 12 * HOUR;
      await session(rig, ana);
      rig.self.down = true;
      rig.clock.now += 11 * MINUTE;
      await tell(rig, ben);
      expect(rig.desk.outbox.due()).toBe(rig.clock.now + 10 * MINUTE);
      rig.self.down = false;
      await pass(rig, 10 * MINUTE);
      expect(rig.desk.waits()).toMatchObject({ send: true });
      const day = Math.floor(rig.clock.now / DAY);
      for (const used of [
        { day, items: 1000, calls: 5 },
        { day, items: 5, calls: 600 },
      ]) {
        rig.storage.kv.put("peers.reach", used);
        expect(rig.desk.waits()).toMatchObject({ send: false });
        expect(rig.desk.outbox.due()).toBe((day + 1) * DAY);
      }
    });
  });

  it("seals an item counted once again when the day's new items are used up: it is one more call and no new item", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const record = await tell(rig, ben);
      const newer = ben.turn();
      rig.answers.push({ answer: "stale_key", card: newer }, { answer: "stale_key", card: newer });
      await release(rig, ana);
      const fresh = await tell(rig, ben);
      rig.storage.kv.put("peers.reach", { day: Math.floor(rig.clock.now / DAY), items: 1000, calls: 5 });
      expect(rig.desk.waits()).toMatchObject({ send: true });
      await release(rig, ana);
      expect(rig.calls).toHaveLength(3);
      expect(rig.storage.sql.exec("SELECT record FROM peer_outbox WHERE done IS NULL").toArray()).toEqual([{ record: fresh }]);
      expect(stateOf(rig, record)).toBe("sent");
    });
  });

  it("isn't Sent while its first put is out: one then refused for a clock ends as Couldn't send", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const record = await tell(rig, ben);
      const other = await tell(rig, ben);
      let state: string | undefined;
      rig.answers.push(async () => {
        await rig.desk.outbox.withdraw(other);
        state = stateOf(rig, record);
        return { answer: "refused", code: "bad_envelope" };
      });
      await release(rig, ana);
      expect(state).toBe("sending");
      expect(stateOf(rig, record)).toBe("sending");
      rig.answers.push(...Array.from({ length: 400 }, (): PeerAnswer => ({ answer: "refused", code: "bad_envelope" })));
      await pass(rig, 7 * DAY);
      expect(stateOf(rig, record)).toBe("failed");
    });
  });
});

/** A record as it is kept, opened. */
function recordOf(rig: Rig, record: string): PeerItemRecord {
  const row = rig.storage.sql.exec("SELECT version, sealed FROM people_items WHERE id = ?", record).one();
  const opened = rig.keys.open(peerItemContext(record, Number(row.version)), new Uint8Array(row.sealed as ArrayBuffer));
  return JSON.parse(new TextDecoder().decode(opened)) as PeerItemRecord;
}

/** Ana's `peers` epoch turns, and her Sylo learns of the new card. */
async function turned(rig: Rig, ana: PeerPerson): Promise<Uint8Array> {
  const card = ana.turn();
  rig.self.card = card;
  await rig.keys.loadChain(async (from) => ana.person.heads.slice(from));
  rig.clock.now += 10 * MINUTE + 1;
  await rig.desk.outbox.run();
  return card;
}

describe.skipIf(testBuild() === undefined)("the signed item in the record", { timeout: 120_000 }, () => {
  /** What the signed item kept in `part` says, checked under the sender's card: it is hers, for that receiver, and the one the call carried. */
  const checked = (rig: Rig, ana: PeerPerson, record: string, card: Uint8Array, part: "item" | "withdraw" = "item") => {
    const signed = decodeBase64url(recordOf(rig, record)[part]?.signed ?? "") ?? new Uint8Array();
    const said = ana.person.crypto.checkPeerItem({ item: signed, card });
    return said.ok ? { id: b64(said.id), to: b64(said.to), from: b64(said.from), kind: said.kind, at: said.at, exp: said.exp, epoch: said.epoch } : said.code;
  };

  it("takes the place of the body at the first seal, and is the one the receiver opens", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const record = await tell(rig, ben);
      expect(recordOf(rig, record).item).toMatchObject({ body: expect.any(String) });
      expect(recordOf(rig, record).item.signed).toBeUndefined();
      rig.answers.push({ answer: "busy" });
      await release(rig, ana);
      const kept = recordOf(rig, record).item;
      expect(kept.body).toBeUndefined();
      const [call] = rig.calls;
      const said = { id: call?.id, to: ben.id, from: ana.id, kind: "request", at: call?.at, exp: call?.exp, epoch: 1 };
      expect(checked(rig, ana, record, ana.card())).toEqual(said);
      expect(new TextDecoder().decode(rig.keys.keptItemBody(decodeBase64url(kept.signed ?? "") ?? new Uint8Array()))).toContain(WORDS);
      // A put again, a `held` and the record's end change nothing of it, and nothing of it is in the clear.
      await pass(rig, MINUTE);
      expect(rig.calls).toHaveLength(2);
      expect(recordOf(rig, record).item).toEqual({ ...kept, end: "held" });
      const cells = clear(rig);
      expect(cells).not.toContain(kept.signed);
      expect(cells).not.toContain("plants");
    });
  });

  it("is written in one step with the envelope: where the record can't be written, no envelope is kept", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const record = await tell(rig, ben);
      const seal = vi.spyOn(rig.keys, "seal").mockImplementation(() => {
        throw new Error("broke off");
      });
      await release(rig, ana);
      expect(rig.storage.sql.exec("SELECT at, envelope FROM peer_outbox").one()).toEqual({ at: null, envelope: null });
      expect(rig.calls).toEqual([]);
      seal.mockRestore();
      await release(rig, ana);
      expect(checked(rig, ana, record, ana.card())).toMatchObject({ id: rig.calls[0]?.id, at: rig.calls[0]?.at });
    });
  });

  it("stays the very same to a newer card of the receiver's, and the record isn't written again for it", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const record = await tell(rig, ben);
      let first: PeerItemRecord["item"] | undefined;
      const newer = ben.turn();
      rig.answers.push(async () => {
        first = recordOf(rig, record).item;
        return { answer: "stale_key", card: newer };
      });
      rig.answers.push({ answer: "stale_key", card: newer });
      await release(rig, ana);
      expect(rig.calls).toHaveLength(2);
      const puts = rig.copies.puts;
      expect(first?.signed).toBeDefined();
      expect(recordOf(rig, record).item).toEqual(first);
      rig.clock.now += HOUR - MINUTE;
      await session(rig, ana);
      rig.answers.push({ answer: "busy" });
      await release(rig, ana);
      expect(rig.calls).toHaveLength(3);
      expect(recordOf(rig, record).item).toEqual(first);
      expect(rig.copies.puts).toBe(puts);
    });
  });

  it("is signed anew, with the same id, times and words, once the person's own keys turned: the old one is not sent again", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const old = ana.card();
      const record = await tell(rig, ben);
      rig.answers.push({ answer: "busy" });
      await release(rig, ana);
      const before = recordOf(rig, record).item;
      const card = await turned(rig, ana);
      // Nothing under the older card is put, and until a release brings the new secret the record keeps the item that went.
      expect(rig.calls).toHaveLength(1);
      expect(recordOf(rig, record).item).toEqual(before);
      await session(rig, ana);
      await release(rig, ana);
      expect(rig.calls).toHaveLength(2);
      const after = recordOf(rig, record).item;
      expect(after.signed).not.toBe(before.signed);
      const said = { id: rig.calls[0]?.id, at: rig.calls[0]?.at, exp: rig.calls[0]?.exp };
      expect(rig.calls[1]).toMatchObject(said);
      expect(checked(rig, ana, record, card)).toMatchObject({ ...said, epoch: 2 });
      expect(checked(rig, ana, record, old)).toBe("unknown_key");
      const words = (signed: string | undefined) => rig.keys.keptItemBody(decodeBase64url(signed ?? "") ?? new Uint8Array());
      expect(words(after.signed)).toEqual(words(before.signed));
    });
  });

  it("is signed anew with new times once a clock was put right", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const right = rig.clock.now;
      rig.clock.now += 2 * HOUR;
      await session(rig, ana);
      const record = await tell(rig, ben);
      rig.answers.push({ answer: "refused", code: "bad_envelope" });
      await release(rig, ana);
      rig.clock.now = right + MINUTE;
      await rig.desk.outbox.run();
      await release(rig, ana);
      expect(rig.calls).toHaveLength(2);
      expect(checked(rig, ana, record, ana.card())).toMatchObject({ id: rig.calls[0]?.id, at: right + MINUTE, exp: right + MINUTE + 7 * DAY });
    });
  });

  it("comes into a record that was sealed before it was kept, when that item is sealed again", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const record = await tell(rig, ben);
      const { body } = recordOf(rig, record).item;
      rig.answers.push({ answer: "busy" });
      await release(rig, ana);
      // The record as the outbox wrote it before: the times and the body, and no signed item.
      const kept = recordOf(rig, record);
      const { signed, ...item } = kept.item;
      const version = Number(rig.storage.sql.exec("SELECT version FROM people_items").one().version);
      const older = rig.keys.seal(peerItemContext(record, version), new TextEncoder().encode(JSON.stringify({ ...kept, item: { ...item, body } })));
      rig.storage.sql.exec("UPDATE people_items SET sealed = ?", older.slice().buffer);
      rig.answers.push({ answer: "stale_key", card: ben.turn() });
      await pass(rig, MINUTE);
      expect(recordOf(rig, record).item).toEqual({ ...item, body });
      await release(rig, ana);
      expect(rig.calls).toHaveLength(3);
      expect(stateOf(rig, record)).toBe("sent");
      expect(recordOf(rig, record).item).toMatchObject({ ...item, signed });
      expect(recordOf(rig, record).item.body).toBeUndefined();
    });
  });

  it("is kept for a `withdraw` too, beside the item it takes back", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const record = await tell(rig, ben);
      await release(rig, ana);
      const { signed } = recordOf(rig, record).item;
      expect(await rig.desk.outbox.withdraw(record)).toEqual({ ok: true });
      expect(recordOf(rig, record).withdraw).toMatchObject({ body: expect.any(String) });
      await release(rig, ana);
      expect(rig.calls).toHaveLength(2);
      expect(checked(rig, ana, record, ana.card(), "withdraw")).toMatchObject({ id: rig.calls[1]?.id, kind: "withdraw", at: rig.calls[1]?.at });
      expect(recordOf(rig, record).withdraw?.body).toBeUndefined();
      expect(recordOf(rig, record).item.signed).toBe(signed);
    });
  });
});

describe.skipIf(testBuild() === undefined)("a put that breaks off", { timeout: 120_000 }, () => {
  it("leaves no item counted as out: its card reads Sent once the pass after it looked", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const record = await tell(rig, ben);
      const seal = rig.keys.sealPeerItem.bind(rig.keys);
      vi.spyOn(rig.keys, "sealPeerItem")
        .mockImplementationOnce(seal)
        .mockImplementationOnce(() => {
          throw new Error("broke off");
        });
      rig.answers.push({ answer: "stale_key", card: ben.turn() });
      await release(rig, ana);
      expect(rig.logs).toContainEqual(["peers.outbox", { step: "stopped" }]);
      // No call is left today, so no other put says it.
      rig.storage.kv.put("peers.reach", { day: Math.floor(rig.clock.now / DAY), items: 1, calls: 600 });
      await rig.desk.outbox.run();
      expect(stateOf(rig, record)).toBe("sent");
    });
  });
});

describe.skipIf(testBuild() === undefined)("taking it back", { timeout: 120_000 }, () => {
  it("deletes what waits when nothing was put, and sends a `withdraw` after a put; the card is withdrawn at once either way", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const waiting = await tell(rig, ben);
      expect(await rig.desk.outbox.withdraw(waiting, "op-1")).toEqual({ ok: true });
      expect(await rig.desk.outbox.withdraw(waiting, "op-1")).toEqual({ ok: true });
      expect(await rig.desk.outbox.withdraw(waiting, "op-2")).toEqual({ ok: false, code: "closed" });
      expect(rig.desk.waits()).toMatchObject({ send: false });
      const put = await tell(rig, ben);
      rig.answers.push({ answer: "busy" });
      await release(rig, ana);
      expect(await rig.desk.outbox.withdraw(put)).toEqual({ ok: true });
      expect(stateOf(rig, put)).toBe("withdrawn");
      await release(rig, ana);
      await pass(rig, HOUR - 1);
      // The item itself is put no more: what goes is another item, sealed no earlier than the one it takes back.
      expect(rig.calls).toHaveLength(2);
      expect(rig.calls[1]?.id).not.toBe(rig.calls[0]?.id);
      expect(rig.calls[1]?.at).toBeGreaterThanOrEqual(rig.calls[0]?.at ?? Number.POSITIVE_INFINITY);
      expect(stateOf(rig, put)).toBe("withdrawn");
      expect(await rig.desk.outbox.withdraw(b64(new Uint8Array(16)))).toMatchObject({ ok: false });
    });
  });

  it("sends nothing after a put when the contact was removed", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const put = await tell(rig, ben);
      await release(rig, ana);
      await remove(rig, ben);
      expect(await rig.desk.outbox.withdraw(put)).toEqual({ ok: true });
      expect(rig.storage.sql.exec("SELECT * FROM peer_outbox").toArray()).toEqual([]);
      expect(await rig.desk.outbox.keep({ kind: "ask", to: ben.account, text: WORDS, after: 0 })).toEqual({ ok: false, code: "no_contact" });
    });
  });
});

describe.skipIf(testBuild() === undefined)("the records alone, after a move or a reinstall", { timeout: 120_000 }, () => {
  it("give the rows again: what waited is sealed again under its id and times, and what ended is never put", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const [held, busy, back] = [await tell(rig, ben), await tell(rig, ben), await tell(rig, ben)];
      expect(await rig.desk.outbox.withdraw(back)).toEqual({ ok: true });
      rig.answers.push({ answer: "held" }, { answer: "busy" });
      await release(rig, ana);
      const unsealed = await tell(rig, ben);
      for (const table of ["peer_cards", "peer_outbox", "peer_waits"]) {
        rig.storage.sql.exec(`DELETE FROM ${table}`);
      }
      rig.restart();
      await rig.desk.outbox.run();
      expect([held, busy, back, unsealed].map((record) => stateOf(rig, record))).toEqual(["sent", "sent", "withdrawn", "sending"]);
      const before = rig.calls.length;
      rig.clock.now += 1000;
      await release(rig, ana);
      const after = rig.calls.slice(before);
      expect(after).toHaveLength(2);
      expect(after.find((call) => call.id === rig.calls[1]?.id)).toMatchObject({ at: rig.calls[1]?.at, exp: rig.calls[1]?.exp });
      expect(after.map((call) => call.id)).not.toContain(rig.calls[0]?.id);
    });
  });

  it("come back late from the backend beside what was made since, and what waited still goes", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const [lost, changed] = [await tell(rig, ben), await tell(rig, ben)];
      const listing = (page: number) => ({
        records: rig.storage.sql
          .exec("SELECT id, version, sealed FROM people_items")
          .toArray()
          .map((row) => ({ id: String(row.id), version: Number(row.version), envelope: b64(new Uint8Array(row.sealed as ArrayBuffer)) })),
        next: `page${page}`,
      });
      const kept = listing(1);
      let pages = 0;
      const backend = {
        listRecords: async () => {
          pages += 1;
          return { ok: true, body: pages === 1 ? kept : { records: [], next: `page${pages}` } };
        },
      } as unknown as SyloBackend;
      expect(await rig.desk.outbox.withdraw(changed)).toEqual({ ok: true });
      for (const table of ["people_items", "peer_cards"]) {
        rig.storage.sql.exec(`DELETE FROM ${table} WHERE ${table === "people_items" ? "id" : "record"} = ?`, lost);
      }
      const since = await tell(rig, ben);
      // A listing too long to finish gives the pages it read, and says it was cut short.
      const read = await new History({} as SealedStore, rig.keys, backend, () => undefined).peerItems({} as LiveIntent);
      expect(read.code).toBe("too_many_pages");
      expect(read.records.map((each) => each.record).toSorted()).toEqual([lost, changed].toSorted());
      rig.desk.outbox.restore(read.records);
      rig.desk.outbox.restore(read.records);
      await rig.desk.outbox.run();
      expect([lost, changed, since].map((record) => stateOf(rig, record))).toEqual(["sending", "withdrawn", "sending"]);
      await release(rig, ana);
      expect([lost, changed, since].map((record) => stateOf(rig, record))).toEqual(["sent", "withdrawn", "sent"]);
      expect(rig.calls).toHaveLength(2);
    });
  });

  it("a record an import brought takes the place of the row this object had, and one past its end is expired whatever it says", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    await rigged(ana, [ben], async (rig) => {
      const record = await tell(rig, ben);
      rig.answers.push({ answer: "busy" });
      await release(rig, ana);
      const imported = rig.storage.sql.exec("SELECT version, sealed FROM people_items").one();
      expect(await rig.desk.outbox.withdraw(record)).toEqual({ ok: true });
      // The older record comes back beside the row of the newer: with no key nothing goes out on that row's word.
      rig.storage.sql.exec("UPDATE people_items SET version = ?, sealed = ?", imported.version as number, imported.sealed as ArrayBuffer);
      rig.clock.now += 2 * HOUR;
      const calls = rig.calls.length;
      await rig.desk.outbox.run();
      expect(rig.calls).toHaveLength(calls);
      rig.clock.now += 7 * DAY;
      await session(rig, ana);
      await rig.desk.outbox.run();
      expect(stateOf(rig, record)).toBe("expired");
    });
  });
});

describe.skipIf(testBuild() === undefined)("at home", { timeout: 120_000 }, () => {
  it("the computer keeps and seals, its relay makes the call, and a refusal of the relay's own is no answer of the other person's", async () => {
    const [ana, ben] = [await PeerPerson.make(), await PeerPerson.make()];
    const puts: Uint8Array[] = [];
    const answers: { readonly answer: "held" | "busy" | "refused"; readonly code?: string }[] = [];
    let [away, cut] = [false, false];
    const relay: PeersRelay = {
      ready: async () =>
        away
          ? undefined
          : {
              type: "peer_card",
              id: 1,
              pin: b64(ana.pinFor(ben, ben.card())),
              first: b64(ben.line[0] ?? new Uint8Array()),
              line: [],
              card: b64(ben.card()),
              own: b64(ana.card()),
            },
      hand: async (_to, envelope, unsent) => {
        if (cut) {
          unsent?.();
          return undefined;
        }
        puts.push(envelope);
        return { type: "peer_put_result", id: 1, ...(answers.shift() ?? { answer: "held" }) };
      },
      tell: () => true,
    };
    await rigged(
      ana,
      [ben],
      async (rig) => {
        rig.desk.homeSelf({ type: "peer_self", at: rig.clock.now, restricted: false, termsOk: true, card: b64(ana.card()), testPeers: [] });
        const record = await tell(rig, ben);
        away = true;
        await release(rig, ana);
        expect(puts).toEqual([]);
        away = false;
        rig.clock.now += 10 * MINUTE;
        await rig.desk.outbox.run();
        // The tunnel closed between the seal and the put: nothing left this computer.
        cut = true;
        await release(rig, ana);
        expect(stateOf(rig, record)).toBe("sending");
        cut = false;
        rig.clock.now += 10 * MINUTE;
        // The day's calls are used up at the relay: nothing left, so the card still says Sending, until the next UTC day.
        answers.push({ answer: "busy", code: "send_limit" });
        await rig.desk.outbox.run();
        expect(puts).toHaveLength(1);
        expect(stateOf(rig, record)).toBe("sending");
        const day = Math.floor(rig.clock.now / DAY) + 1;
        rig.clock.now = day * DAY - 1;
        await rig.desk.outbox.run();
        expect(puts).toHaveLength(1);
        rig.clock.now = day * DAY;
        await rig.desk.outbox.run();
        expect(puts).toHaveLength(2);
        expect(stateOf(rig, record)).toBe("sent");
      },
      relay,
    );
  });
});
