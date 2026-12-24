// Two people's Sylos, end to end in workerd with the real crypto core (the people spec, rules 35 to 47; client protocol rules 1112 to 1115): A's `hello`
// reaches B sealed, waits there unread while B's Sylo holds no key, and opens only under the `peers` secret a full device of B's releases. Each person's Sylo is
// the real object with the release module; the tests' own part is the phone's (./test-peers.ts): the cards, the line, the pins and the sub-intents.
//
// What this leaves untested: a card and a line statement made by a real phone (the native core's own tests hold those), a rotation of the account's own chain
// with its link (the rotation vectors' chains hold no key a test can sign with: ./peers.test.ts checks what the desk does at one), and a Sylo on the person's
// computer (rule 48: ./two-people-home.test.ts).
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { PeerResultFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PeerAnswer } from "./peer-store.ts";
import { PeersDesk } from "./peers.ts";
import { servicesFor } from "./services/choose.ts";
import { peerRoute } from "./services/peers.ts";
import { type Sylo, syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { holdClock, releaseClock } from "./test-clock.ts";
import { connect } from "./test-device.ts";
import { cardNaming, noLists, PeerPerson, testBuild, testBuildRequired } from "./test-peers.ts";
import {
  asked,
  b64,
  DAY,
  HOUR,
  held,
  hello,
  itemsOf,
  latest,
  MINUTE,
  modes,
  nextRequest,
  online,
  open,
  person,
  pin,
  put,
  rows,
  sendHello,
  stored,
  stubOf,
  wordOf,
  world,
} from "./test-two-people.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  model.streamFn = undefined;
  releaseClock();
  vi.restoreAllMocks();
});

describe("the crypto module's test build", () => {
  it("is there wherever a CI run needs it, so these suites and ./peers.test.ts never pass by skipping", () => {
    if (testBuildRequired()) {
      expect(testBuild(), "build it with tools/ci/rust.sh wasm all").toBeDefined();
    }
    expect(typeof testBuildRequired()).toBe("boolean");
  });
});

describe.skipIf(testBuild() === undefined)("a hello between two people's Sylos", { timeout: 120_000 }, () => {
  it("reaches the other sealed, waits unread while their Sylo holds no key, opens only under their keys, and is told to their full devices", async () => {
    const made = await world(3);
    const [ana, ben, cat] = [person(made, 0), person(made, 1), person(made, 2)];
    const sender = await online(ana);
    expect(latest(sender.device)).toMatchObject({ blocked: 0, muted: 0, contacts: 0, testPeers: [ben.id], openable: 0, notOpened: 0 });
    // With no pin there is no contact, whoever the test pairs name.
    expect(await sendHello(sender, ben)).toMatchObject({ result: "no_contact", to: ben.id });
    await pin(sender, ana, ben);
    // Its Sylo holds no `peers` secret: it says so and asks the devices for one, and the device signs a sub-intent for this send.
    const first = await sendHello(sender, ben);
    expect(first).toMatchObject({ result: "no_keys" });
    expect((await sender.device.drain()).some((frame) => frame.type === "rekey")).toBe(true);
    const sent = await hello(sender, ana, ben);
    expect(sent).toMatchObject({ result: "sent", to: ben.id });
    expect(sent.id).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    // The secret was released for that one send, and went with it.
    expect((await held(ana)).some((each) => each.scope === "peers")).toBe(false);

    // At Ben's it is one sealed envelope and a row of what its header shows: nothing of the item in the clear, and no key to open it.
    const kept = await rows(ben, "SELECT sender, id, envelope FROM peer_items");
    expect(kept).toHaveLength(1);
    expect(b64(new Uint8Array(kept[0]?.sender as ArrayBuffer))).toBe(ana.id);
    expect(b64(new Uint8Array(kept[0]?.id as ArrayBuffer))).toBe(sent.id);
    const envelope = new Uint8Array(kept[0]?.envelope as ArrayBuffer);
    const everything = await stored(ben);
    expect(everything).not.toContain("hello");
    expect(await rows(ben, "SELECT * FROM peer_hellos")).toEqual([]);

    // Ben comes online. His Sylo holds his session's keys and still opens nothing: no pin for Ana yet, and no `peers` secret.
    const receiver = await online(ben);
    expect(latest(receiver.device)).toMatchObject({ contacts: 0, openable: 0, testPeers: [ana.id] });
    await pin(receiver, ben, ana);
    await vi.waitFor(() => expect(latest(receiver.device)).toMatchObject({ contacts: 1, openable: 1 }));
    expect(await rows(ben, "SELECT * FROM peer_hellos")).toEqual([]);
    expect(itemsOf(receiver.device.arrivals.map((arrival) => arrival.frame))).toEqual([]);

    // Cat reads neither: her Sylo holds nothing of it, her own `peers` secret opens nothing sealed to Ben, and Ben's envelope handed to her Sylo is refused.
    const outsider = await online(cat);
    expect(await rows(cat, "SELECT * FROM peer_items")).toEqual([]);
    expect(await put(cat, ana.account, envelope)).toEqual({ answer: "refused", code: "bad_envelope" });
    const opensAtCat = await runInDurableObject(stubOf(`${b64(crypto.getRandomValues(new Uint8Array(32)))}.main`), async (_instance, state) => {
      const keys = new SyloKeys(cryptoModule, "local", cat.account, state.storage);
      const frame = cat.peersIntent(keys.activationKey);
      const taken = await keys.openSession(
        decodeBase64url(frame.intent) ?? new Uint8Array(),
        decodeBase64url(frame.sealedKeys) ?? new Uint8Array(),
        async () => cat.person.heads,
      );
      expect(taken.ok).toBe(true);
      return keys.openPeerItem({ envelope, from: ana.account, newest: ana.card(), floor: 0, stored: Date.now() });
    });
    expect(opensAtCat).toEqual({ ok: false, code: "wrong_recipient" });
    outsider.device.close();

    // A full device of Ben's releases `peers`, since his Sylo reports an item it could open: the pass opens it, and forgets the secret.
    await open(receiver, ben);
    const came = itemsOf(receiver.device.arrivals.map((arrival) => arrival.frame));
    expect(came).toHaveLength(1);
    expect(came[0]).toMatchObject({ type: "peer_item", kind: "hello", from: ana.id, id: sent.id });
    expect(latest(receiver.device)).toMatchObject({ openable: 0, notOpened: 0 });
    expect(await rows(ben, "SELECT * FROM peer_items")).toEqual([]);
    // What it keeps of a hello: who, which, when and when it opened it, and nothing of the signed item.
    const hellos = await rows(ben, "SELECT * FROM peer_hellos");
    expect(hellos).toHaveLength(1);
    expect(Object.keys(hellos[0] ?? {}).sort()).toEqual(["at", "id", "opened", "sender", "seq"]);
    receiver.device.send({ type: "peer_items_get" });
    const listed = await receiver.device.until((frame) => frame.type === "peer_items");
    expect(listed.frame).toMatchObject({ type: "peer_items", items: [{ kind: "hello", from: ana.id, id: sent.id }] });
    sender.device.close();
    receiver.device.close();
  });

  it("takes a reason only from a connection that says `requests`: another's is an invalid frame, and nothing of the session is used", async () => {
    const made = await world(2);
    const ana = person(made, 0);
    const sender = await online(ana);
    sender.device.send({ ...ana.peersIntent(sender.activationKey), reason: "send" });
    const answer = await sender.device.until((frame) => frame.type === "error");
    expect(answer.frame).toMatchObject({ code: "invalid_frame" });
    expect((await held(ana)).some((each) => each.scope === "peers")).toBe(false);
    sender.device.close();
  });

  it("the object's alarm puts a kept item again with no key and no turn, and it waits sealed at the other person's Sylo", async () => {
    holdClock(Date.now());
    const made = await world(2);
    const [ana, ben] = [person(made, 0), person(made, 1)];
    const sender = await online(ana);
    await pin(sender, ana, ben);
    sender.device.close();
    // The outbox of the object itself, filled by a desk beside it on the same storage, whose route is down: no command keeps an item yet.
    await runInDurableObject(stubOf(ana.name), async (_instance, state) => {
      const keys = new SyloKeys(cryptoModule, "local", ana.account, state.storage);
      const heads = async (): Promise<readonly Uint8Array[]> => ana.person.heads;
      const desk = new PeersDesk({
        storage: state.storage,
        keys,
        backend: {
          peopleSelf: async () => ({ ok: true, body: { blocks: [], restricted: false, terms_ok: true, card: b64(ana.card()) } }),
          person: async () => ({
            ok: true,
            body: { account: ben.id, first: b64(ben.line[0] ?? new Uint8Array()), line: ben.line.map(b64), card: b64(ben.card()), at: 1 },
          }),
        },
        route: { put: async () => ({ answer: "busy" }) },
        heads: () => heads,
        refusesRoute: () => false,
        now: () => Date.now(),
        log: () => undefined,
        rekey: () => undefined,
        waiting: () => undefined,
        wake: (at) => void state.storage.setAlarm(at),
        tellCards: () => undefined,
        lists: noLists,
        newestSeq: async () => 0,
        sent: () => undefined,
        owesRecords: () => false,
        changed: () => undefined,
        came: () => undefined,
        alert: () => undefined,
      });
      const take = async (frame: { readonly intent: string; readonly sealedKeys: string }): Promise<void> => {
        const [intent, sealed] = [decodeBase64url(frame.intent), decodeBase64url(frame.sealedKeys)];
        expect(await keys.openSession(intent ?? new Uint8Array(), sealed ?? new Uint8Array(), heads)).toMatchObject({ ok: true });
      };
      await take(ana.person.session(keys.activationKey));
      expect(await desk.outbox.keep({ kind: "ask", to: ben.account, text: "Are the plants alive", after: 0 })).toMatchObject({ ok: true });
      await take(ana.peersIntent(keys.activationKey));
      await desk.keysCame("send");
      expect(state.storage.sql.exec("SELECT put FROM peer_outbox WHERE envelope IS NOT NULL").toArray()).toEqual([{ put: 1 }]);
    });
    expect(await rows(ben, "SELECT * FROM peer_items").catch(() => [])).toEqual([]);
    holdClock(Date.now() + MINUTE);
    await runDurableObjectAlarm(stubOf(ana.name));
    await vi.waitFor(async () => expect(await rows(ben, "SELECT sender FROM peer_items")).toHaveLength(1));
    expect(await stored(ben)).not.toContain("plants");
    expect(await stored(ana)).not.toContain("plants");
  });

  it("asks for one alert after the answers, a phone being connected or not: the kind alone, for a hello as for a request, and none for a muted sender", async () => {
    const made = await world(3, [
      [0, 1],
      [1, 2],
    ]);
    const [ana, ben, cat] = [person(made, 0), person(made, 1), person(made, 2)];
    const card = ben.card();
    const alerts = (): unknown[] => made.backend.notified.filter((each) => each.account === ben.id).map((each) => each.body);
    const lines: string[] = [];
    for (const name of ["log", "warn", "error", "info"] as const) {
      vi.spyOn(console, name).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    }
    const phone = await online(ben);
    const mute = { type: "contacts_set", requestId: nextRequest(), list: "muted", op: "add", account: cat.id } as const;
    expect(await asked(phone.device, mute, "contacts_result")).toMatchObject({ ok: true });
    const [first, second, quiet] = [
      ana.seal({ to: ben.account, card }),
      ana.seal({ to: ben.account, card, kind: "request", body: new Uint8Array([1]) }),
      cat.seal({ to: ben.account, card }),
    ];
    expect([await put(ben, cat.account, quiet), await put(ben, ana.account, first), await put(ben, ana.account, second)]).toEqual([
      { answer: "held" },
      { answer: "held" },
      { answer: "held" },
    ]);
    // Every answer is out before anything is asked.
    expect(alerts()).toEqual([]);
    await vi.waitFor(() => expect(alerts()).toEqual([{ kind: "people" }]), 6000);
    await vi.waitFor(() => expect(lines.some((line) => line.includes("peers.alert"))).toBe(true));
    expect(lines.filter((line) => [ana.id, ben.id, cat.id].some((id) => line.includes(id)))).toEqual([]);
    phone.device.close();
  });

  it("answers a blocked sender, and one that isn't admitted, exactly as any other, byte for byte, and counts nothing of theirs", async () => {
    holdClock(Date.now());
    const made = await world(3);
    const [ana, ben, cat] = [person(made, 0), person(made, 1), person(made, 2)];
    const card = ben.card();
    // Two Sylos of the same account, apart from each other: in one Ana is admitted, in the other she is blocked. Cat is in no test pair: not admitted in either.
    const open1 = await online(ben);
    await vi.waitFor(() => expect(made.backend.selfAsked.get(ben.id)).toBe(1));
    made.backend.peopleSelf.set(ben.id, { ...made.backend.peopleSelf.get(ben.id), blocks: [ana.id] });
    const blocking = await online(ben, ["contacts"], env as typeof modes);
    await vi.waitFor(() => expect(latest(blocking.device)).toMatchObject({ blocked: 1 }));
    const admitted = (from: Uint8Array, envelope: Uint8Array) => put(ben, from, envelope);
    const blocked = (from: Uint8Array, envelope: Uint8Array) => syloStub(env, ben.name).peerPut(from, envelope);
    const text = (answer: PeerAnswer): string => JSON.stringify(answer, (_key, value: unknown) => (value instanceof Uint8Array ? [...value] : value));

    /** The same calls from one sender: an item, the item again, another account's, one too large, one sealed to a key that is no epoch's, and a day's worth. */
    const calls = (from: PeerPerson): Uint8Array[] => {
      const item = from.seal({ to: ben.account, card });
      const other = from === ana ? cat : ana;
      return [
        item,
        item,
        from.seal({ to: other.account, card: other.card() }),
        new Uint8Array(65_537),
        from.seal({ to: ben.account, card: cardNaming(other.card(), other.account, ben.account) }),
        ...Array.from({ length: 30 }, () => from.seal({ to: ben.account, card })),
      ];
    };
    const fromAna = calls(ana);
    const [plain, hidden]: [string[], string[]] = [[], []];
    for (const envelope of fromAna) {
      plain.push(text(await admitted(ana.account, envelope)));
      hidden.push(text(await blocked(ana.account, envelope)));
    }
    expect(hidden).toEqual(plain);
    const answers = plain.map((each) => (JSON.parse(each) as { answer: string; code?: string }).code ?? (JSON.parse(each) as { answer: string }).answer);
    expect(answers.slice(0, 5)).toEqual(["held", "held", "bad_envelope", "too_large", "stale_key"]);
    // The 30th new item of the day is the last taken: the two after it are told `busy`.
    expect(answers.slice(5)).toEqual([...Array.from({ length: 29 }, () => "held"), "busy"]);
    expect(JSON.parse(plain[4] ?? "{}")).toMatchObject({ answer: "stale_key", card: [...card] });
    // And Cat, who isn't admitted, hears what Ana heard, from the Sylo that admits Ana.
    const unadmitted: string[] = [];
    for (const envelope of calls(cat)) {
      unadmitted.push(text(await admitted(cat.account, envelope)));
    }
    expect(unadmitted.map((each) => (JSON.parse(each) as { answer: string }).answer)).toEqual(
      plain.map((each) => (JSON.parse(each) as { answer: string }).answer),
    );

    // Where she is admitted her 30 items are held. Where she is blocked nothing of hers is stored or charged to Ben: her ids and her own counts, and no more.
    const count = (stub: DurableObjectStub<Sylo>, sql: string): Promise<number> =>
      runInDurableObject(stub, (_instance, state) => Number(state.storage.sql.exec(sql).one().n));
    const totals = (stub: DurableObjectStub<Sylo>): Promise<unknown> => runInDurableObject(stub, (_instance, state) => state.storage.kv.get("peers.totals"));
    expect(await count(stubOf(ben.name), "SELECT COUNT(*) AS n FROM peer_items")).toBe(30);
    expect(await totals(stubOf(ben.name))).toMatchObject({ items: 30 });
    expect(await count(stubOf(ben.name), "SELECT COUNT(*) AS n FROM peer_seen WHERE charged = 0")).toBe(30);
    expect(await count(syloStub(env, ben.name), "SELECT COUNT(*) AS n FROM peer_items")).toBe(0);
    expect(await totals(syloStub(env, ben.name))).toBeUndefined();
    expect(await count(syloStub(env, ben.name), "SELECT COUNT(*) AS n FROM peer_seen WHERE charged = 0")).toBe(30);
    expect(await count(syloStub(env, ben.name), "SELECT COUNT(*) AS n FROM peer_seen WHERE charged = 1")).toBe(0);
    // What is kept of Ana herself is the same in both, row for row, but for the one word that says what was charged to Ben.
    const own = (stub: DurableObjectStub<Sylo>): Promise<unknown> =>
      runInDurableObject(stub, (_instance, state) => {
        const sender = ana.account.buffer.slice(0) as ArrayBuffer;
        const sql = state.storage.sql;
        return {
          ids: sql.exec("SELECT hex(id) AS id, exp, hex(kid) AS kid, held, kept FROM peer_seen WHERE sender = ? ORDER BY id", sender).toArray(),
          row: sql.exec("SELECT calls, day, items, heard FROM peer_senders WHERE account = ?", sender).toArray(),
        };
      });
    expect(await own(syloStub(env, ben.name))).toEqual(await own(stubOf(ben.name)));
    expect(latest(blocking.device)).toMatchObject({ openable: 0, notOpened: 0 });

    // Blocked now where she was admitted: what the Sylo held from her is dropped unopened and charged to Ben no more, and her answers stay what they were.
    const before = [text(await admitted(ana.account, fromAna[0] ?? new Uint8Array())), text(await admitted(ana.account, ana.seal({ to: ben.account, card })))];
    expect(
      await asked(open1.device, { type: "contacts_set", requestId: nextRequest(), list: "blocked", op: "add", account: ana.id }, "contacts_result"),
    ).toMatchObject({ ok: true });
    expect(await count(stubOf(ben.name), "SELECT COUNT(*) AS n FROM peer_items")).toBe(0);
    expect(await totals(stubOf(ben.name))).toMatchObject({ items: 0 });
    const after = [text(await admitted(ana.account, fromAna[0] ?? new Uint8Array())), text(await admitted(ana.account, ana.seal({ to: ben.account, card })))];
    expect(after).toEqual(before);
    expect(before.map((each) => (JSON.parse(each) as { answer: string }).answer)).toEqual(["held", "busy"]);
    // Unblocked, her counts are what they were: still `busy` that day.
    expect(
      await asked(open1.device, { type: "contacts_set", requestId: nextRequest(), list: "blocked", op: "remove", account: ana.id }, "contacts_result"),
    ).toMatchObject({ ok: true });
    expect(await admitted(ana.account, ana.seal({ to: ben.account, card }))).toEqual({ answer: "busy" });
    open1.device.close();
    blocking.device.close();
  });

  it("holds each sender and everyone together to the receiver's limits, by its own clock and the UTC day", async () => {
    const start = Math.floor(Date.now() / DAY) * DAY + HOUR;
    holdClock(start);
    const made = await world(2);
    const [ana, ben] = [person(made, 0), person(made, 1)];
    const card = ben.card();
    const senders = Array.from({ length: 20 }, (_, n) => new Uint8Array(32).fill(n + 1));
    made.backend.peopleSelf.set(ben.id, { card, testPeers: [ana.id, ...senders.map(b64)] });
    const item = (from: Uint8Array = ana.account): Uint8Array => ana.seal({ from, to: ben.account, card, exp: Date.now() + 7 * DAY });
    const answer = async (from: Uint8Array = ana.account, envelope: Uint8Array = item(from)): Promise<string> => (await put(ben, from, envelope)).answer;
    const several = async (count: number, from?: Uint8Array): Promise<string[]> => {
      const answers: string[] = [];
      for (let n = 0; n < count; n += 1) {
        answers.push(await answer(from));
      }
      return [...new Set(answers)];
    };

    // One sender: 30 items a day, and the same item sent again and again answered at most 120 times an hour.
    expect(await several(30)).toEqual(["held"]);
    expect(await answer()).toBe("busy");
    // The same stored item sent again and again: `held` each time, 120 calls in the hour, and the 121st `busy`.
    const again = item(senders[19]);
    const repeated: string[] = [];
    for (let n = 0; n < 121; n += 1) {
      repeated.push(await answer(senders[19], again));
    }
    expect([...new Set(repeated.slice(0, 120))]).toEqual(["held"]);
    expect(repeated[120]).toBe("busy");
    expect(Number((await rows(ben, "SELECT COUNT(*) AS n FROM peer_items"))[0]?.n)).toBe(31);
    // An hour after the first of them the hour has room again.
    vi.setSystemTime(start + HOUR + MINUTE);
    expect(await answer(senders[19], again)).toBe("held");

    // Held at once, over four days, its day's 30 is all that stops it: past the 100 it might hold before 1.8.
    for (const day of [1, 2, 3]) {
      vi.setSystemTime(start + day * DAY);
      expect(await several(30)).toEqual(["held"]);
      expect(await answer()).toBe("busy");
    }
    const kept = await rows(ben, "SELECT COUNT(*) AS n FROM peer_seen WHERE held = 1 AND sender = (SELECT sender FROM peer_items ORDER BY seq LIMIT 1)");
    expect(Number(kept[0]?.n)).toBe(120);
  });

  it("holds everyone together to 300 items a day, whoever sends, and takes the next day's past the 500 held before 1.8", async () => {
    const start = Math.floor(Date.now() / DAY) * DAY + HOUR;
    holdClock(start);
    const made = await world(2);
    const [ana, ben] = [person(made, 0), person(made, 1)];
    const card = ben.card();
    const senders = Array.from({ length: 20 }, (_, n) => new Uint8Array(32).fill(n + 1));
    made.backend.peopleSelf.set(ben.id, { card, testPeers: [ana.id, ...senders.map(b64)] });
    const answer = async (from: Uint8Array): Promise<string> =>
      (await put(ben, from, ana.seal({ from, to: ben.account, card, exp: Date.now() + 7 * DAY }))).answer;
    const fill = async (from: Uint8Array | undefined, count: number): Promise<string[]> => {
      const answers: string[] = [];
      for (let n = 0; n < count && from !== undefined; n += 1) {
        answers.push(await answer(from));
      }
      return [...new Set(answers)];
    };
    for (const from of senders.slice(0, 10)) {
      expect(await fill(from, 30)).toEqual(["held"]);
    }
    // The 301st of the day, from a sender that has sent nothing yet.
    expect(await fill(senders[10], 1)).toEqual(["busy"]);
    vi.setSystemTime(start + DAY);
    for (const from of senders.slice(10, 17)) {
      expect(await fill(from, 30)).toEqual(["held"]);
    }
    expect(Number((await rows(ben, "SELECT COUNT(*) AS n FROM peer_items"))[0]?.n)).toBe(510);
  });

  it("opens an item once, drops one for another account, a hello with a byte in it and a kind it doesn't admit, and tells nobody", async () => {
    const made = await world(3);
    const [ana, ben, cat] = [person(made, 0), person(made, 1), person(made, 2)];
    const card = ben.card();
    const receiver = await online(ben);
    await pin(receiver, ben, ana);
    const good = ana.seal({ to: ben.account, card });
    expect(await put(ben, ana.account, good)).toEqual({ answer: "held" });
    // The same item put again is taken as before and stored once.
    expect(await put(ben, ana.account, good)).toEqual({ answer: "held" });
    expect(await rows(ben, "SELECT seq FROM peer_items")).toHaveLength(1);
    await open(receiver, ben);
    expect(itemsOf(receiver.device.arrivals.map((arrival) => arrival.frame))).toHaveLength(1);
    // Put once more after it was opened: `held` again, and nothing stored. Nothing tells the sender it was opened.
    expect(await put(ben, ana.account, good)).toEqual({ answer: "held" });
    expect(await rows(ben, "SELECT seq FROM peer_items")).toEqual([]);

    // A stored envelope handed to the opener twice is opened once: its own list of opened ids refuses the replay, whatever the store's seen list says.
    const insert = (envelope: Uint8Array, id: Uint8Array): Promise<void> =>
      runInDurableObject(stubOf(ben.name), (_instance, state) => {
        // The key id of Ben's epoch, as the store kept it with the items it took.
        const kid = state.storage.sql.exec("SELECT kid FROM peer_seen ORDER BY seq LIMIT 1").one().kid as ArrayBuffer;
        state.storage.sql.exec("DELETE FROM peer_seen");
        // The id as the store would have taken it, sealed to Ben's epoch, so the pass reaches it and only the opening itself decides.
        state.storage.sql.exec(
          "INSERT INTO peer_seen (sender, id, exp, kid, held, kept, charged) VALUES (?, ?, ?, ?, 1, 1, 1)",
          ana.account.buffer.slice(0) as ArrayBuffer,
          id.buffer.slice(0) as ArrayBuffer,
          Date.now() + DAY,
          kid,
        );
        state.storage.sql.exec(
          "INSERT INTO peer_items (sender, id, at, exp, size, kid, stored, envelope) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          ana.account.buffer.slice(0) as ArrayBuffer,
          id.buffer.slice(0) as ArrayBuffer,
          Date.now(),
          Date.now() + DAY,
          envelope.length,
          kid,
          Date.now(),
          envelope.buffer.slice(envelope.byteOffset, envelope.byteOffset + envelope.byteLength) as ArrayBuffer,
        );
      });
    const openedId = decodeBase64url(itemsOf(receiver.device.arrivals.map((arrival) => arrival.frame))[0]?.id ?? "") ?? new Uint8Array(16);
    await insert(good, openedId);
    await open(receiver, ben);
    expect(itemsOf(receiver.device.arrivals.map((arrival) => arrival.frame))).toHaveLength(1);
    expect(await rows(ben, "SELECT seq FROM peer_items")).toEqual([]);
    expect(await rows(ben, "SELECT seq FROM peer_hellos")).toHaveLength(1);
    expect(latest(receiver.device)).toMatchObject({ notOpened: 0 });

    // Sealed to Ben's key under a context that names Cat: the store refuses it, and one that got into the storage all the same doesn't open.
    const forCat = ana.seal({ to: cat.account, card: cardNaming(card, ben.account, cat.account) });
    expect(await put(ben, ana.account, forCat)).toEqual({ answer: "refused", code: "bad_envelope" });
    await insert(forCat, new Uint8Array(16).fill(7));
    // A hello with one byte in it, and a kind this version admits from nobody: each opens, and is dropped.
    expect(await put(ben, ana.account, ana.seal({ to: ben.account, card, body: Uint8Array.of(1) }))).toEqual({ answer: "held" });
    expect(await put(ben, ana.account, ana.seal({ to: ben.account, card, kind: "note", body: new TextEncoder().encode("see you at eight") }))).toEqual({
      answer: "held",
    });
    // And a kind named as something every object has: no table of kinds answers to it.
    expect(await put(ben, ana.account, ana.seal({ to: ben.account, card, kind: "constructor" }))).toEqual({ answer: "held" });
    await vi.waitFor(() => expect(latest(receiver.device)).toMatchObject({ openable: 4 }));
    await open(receiver, ben);
    expect(itemsOf(receiver.device.arrivals.map((arrival) => arrival.frame))).toHaveLength(1);
    expect(await rows(ben, "SELECT seq FROM peer_items")).toEqual([]);
    expect(await rows(ben, "SELECT seq FROM peer_hellos")).toHaveLength(1);
    // Four went unopened: a number and nothing else, which no sender is told.
    expect(latest(receiver.device)).toMatchObject({ openable: 0, notOpened: 4 });
    expect(await stored(ben)).not.toContain("see you at eight");
    receiver.device.close();
  });

  it("takes an item signed under the sender's card before the newest only within 15 minutes of learning the newer one, and never across a rotation", async () => {
    const start = Date.now();
    holdClock(start);
    const made = await world(2);
    const [ana, ben] = [person(made, 0), person(made, 1)];
    const card = ben.card();
    const receiver = await online(ben);
    await pin(receiver, ben, ana);
    const count = async (): Promise<number> => itemsOf(receiver.device.arrivals.map((arrival) => arrival.frame)).length;
    // The first item makes Ben's Sylo read Ana's record: it holds her card of epoch 1 from now on.
    expect(await put(ben, ana.account, ana.seal({ to: ben.account, card, epoch: 1 }))).toEqual({ answer: "held" });
    await open(receiver, ben);
    expect(await count()).toBe(1);
    expect(await rows(ben, "SELECT card_epoch, learned FROM peer_contacts")).toEqual([{ card_epoch: 1, learned: null }]);

    // Ana's `peers` epoch turns: a new card. One item signed under the card before is on its way, and one signed under the new card follows it.
    const second = ana.turn();
    made.backend.personRecords.set(ana.id, { line: ana.line, card: second });
    vi.setSystemTime(start + MINUTE);
    expect(await put(ben, ana.account, ana.seal({ to: ben.account, card, epoch: 1 }))).toEqual({ answer: "held" });
    expect(await put(ben, ana.account, ana.seal({ to: ben.account, card, epoch: 2 }))).toEqual({ answer: "held" });
    // Within ten minutes of its last read the Sylo may not ask for her record again: the older item opens, and the newer one stays stored. Both ids were
    // reached under Ben's secret before either envelope was fetched, as two ids that were never stored would be; each still counts as held for Ana to its
    // `exp`.
    vi.setSystemTime(start + 2 * MINUTE);
    await open(receiver, ben);
    expect(await count()).toBe(2);
    expect(await rows(ben, "SELECT held, kept FROM peer_seen")).toEqual([
      { held: 1, kept: 0 },
      { held: 1, kept: 0 },
      { held: 1, kept: 0 },
    ]);
    expect(await rows(ben, "SELECT COUNT(*) AS n FROM peer_items")).toEqual([{ n: 1 }]);
    expect(latest(receiver.device)).toMatchObject({ openable: 0, notOpened: 0 });
    // Past the ten minutes the next pass, whatever brings it, asks, learns the newer card, and opens it.
    vi.setSystemTime(start + 11 * MINUTE);
    await open(receiver, ben);
    expect(await count()).toBe(3);
    const [newest] = await rows(ben, "SELECT card_epoch, learned FROM peer_contacts");
    expect(newest?.card_epoch).toBe(2);
    // When it first verified the newer card, by its own clock (a wait in a test moves the held clock on a little).
    const learned = Number(newest?.learned);
    expect(learned - start).toBeGreaterThanOrEqual(11 * MINUTE);
    expect(learned - start).toBeLessThan(12 * MINUTE);

    // Signed under the card before, stored 14 minutes after Ben's Sylo learned the newer one: taken. Stored 16 minutes after: not.
    vi.setSystemTime(learned + 14 * MINUTE);
    expect(await put(ben, ana.account, ana.seal({ to: ben.account, card, epoch: 1 }))).toEqual({ answer: "held" });
    vi.setSystemTime(learned + 16 * MINUTE);
    expect(await put(ben, ana.account, ana.seal({ to: ben.account, card, epoch: 1 }))).toEqual({ answer: "held" });
    // The grace is measured to when an item was stored, never to when it is opened: an hour later the first of the two still opens.
    vi.setSystemTime(learned + HOUR);
    await open(receiver, ben);
    expect(await count()).toBe(4);
    expect(latest(receiver.device)).toMatchObject({ openable: 0, notOpened: 1 });

    // Ana rotates: her line hands on to a new identity, whose first `peers` epoch is 3, and one more item of the identity before is on its way.
    expect(await put(ben, ana.account, ana.seal({ to: ben.account, card, epoch: 2 }))).toEqual({ answer: "held" });
    const pinned = ben.pinned(ben.pinFor(ana, second));
    const handed = ana.handOn(3);
    made.backend.personRecords.set(ana.id, { line: ana.line, card: handed.card });
    // The next pass reads her record before it reaches anything: the line shows a handoff, which a Sylo never follows. The contact is moved, and neither
    // item is opened, the one of the identity before included.
    expect(await put(ben, ana.account, ana.seal({ to: ben.account, card, epoch: 3 }))).toEqual({ answer: "held" });
    vi.setSystemTime(learned + 2 * HOUR);
    await open(receiver, ben);
    expect(await count()).toBe(4);
    expect(latest(receiver.device)).toMatchObject({ waiting: [{ account: ana.id, state: "moved" }], openable: 0, notOpened: 1 });
    // Nothing of the new identity was taken: the pin and the card are the ones a device verified, and what came stays stored, unopened.
    const kept = await rows(ben, "SELECT state, rotations, card_epoch, identity FROM peer_contacts");
    expect(kept).toMatchObject([{ state: "moved", rotations: 0, card_epoch: 2 }]);
    expect(b64(new Uint8Array(kept[0]?.identity as ArrayBuffer))).not.toBe(b64(handed.identity));
    expect(await rows(ben, "SELECT seq FROM peer_items")).toHaveLength(2);
    expect(await hello(receiver, ben, ana)).toMatchObject({ result: "contact_moved" });

    // A full device of Ben's walks the handoff itself and signs the pin there. His Sylo takes it, forgets every card of the identity before, and goes on.
    const moved = ben.pinFor(ana, handed.card, pinned);
    expect(
      await asked(
        receiver.device,
        { type: "contacts_set", requestId: nextRequest(), list: "contacts", op: "add", account: ana.id, pin: b64(moved) },
        "contacts_result",
      ),
    ).toMatchObject({ ok: true });
    expect(await rows(ben, "SELECT state, rotations, card_epoch FROM peer_contacts")).toEqual([{ state: "ok", rotations: 1, card_epoch: null }]);
    // One item signed under an epoch below the new floor, inside what would have been the grace: it is dropped. The grace never crosses a rotation.
    expect(await put(ben, ana.account, ana.seal({ to: ben.account, card, epoch: 2 }))).toEqual({ answer: "held" });
    // With the two that waited while she was moved, three ids no pass has reached.
    await vi.waitFor(() => expect(latest(receiver.device)).toMatchObject({ waiting: [], openable: 3 }));
    await open(receiver, ben);
    expect(await count()).toBe(4);
    // The two signed under the card before the rotation are dropped, and so is the one the old root key signed under the new floor's epoch number, which
    // fails the new card's key. All three are counted, and nobody is told.
    expect(latest(receiver.device)).toMatchObject({ openable: 0, notOpened: 4 });
    expect(await rows(ben, "SELECT seq FROM peer_items")).toEqual([]);
    expect(await rows(ben, "SELECT card_epoch FROM peer_contacts")).toEqual([{ card_epoch: 3 }]);
    receiver.device.close();
  });

  it("never reaches the model: a hello starts no turn, and a turn after it reads nothing of it", async () => {
    const made = await world(2);
    const [ana, ben] = [person(made, 0), person(made, 1)];
    const scripted = scriptedModel([{ text: ["Nothing new."] }]);
    const read: string[] = [];
    model.streamFn = (given, context, options) => {
      read.push(JSON.stringify(context));
      return scripted.streamFn(given, context, options);
    };
    const sender = await online(ana);
    await pin(sender, ana, ben);
    const sent = await hello(sender, ana, ben);
    expect(sent.result).toBe("sent");
    const receiver = await online(ben);
    await pin(receiver, ben, ana);
    await open(receiver, ben);
    expect(itemsOf(receiver.device.arrivals.map((arrival) => arrival.frame))).toHaveLength(1);
    // It started nothing: no model call, no message, no notification asked of the backend.
    expect(read).toEqual([]);
    expect(receiver.device.arrivals.some((arrival) => arrival.frame.type === "message")).toBe(false);
    expect(made.backend.notified).toEqual([]);

    receiver.device.send({ type: "send", clientMessageId: "msg-after-hello", text: "Anything new today?" });
    await receiver.device.until((frame) => frame.type === "message" && frame.from === "sylo", 30_000);
    expect(read.length).toBeGreaterThan(0);
    for (const context of read) {
      // The prompt, the history and the tools hold no word of the item: not its sender, its id, its kind's frame or its source.
      expect(context).not.toContain(ana.id);
      expect(context).not.toContain(sent.id ?? "no id");
      expect(context).not.toContain("peer:");
      expect(context).not.toContain("peer_item");
      expect(context).not.toContain("peer-item");
    }
    sender.device.close();
    receiver.device.close();
  });

  it("says gone only of an account the backend no longer holds, and busy of a Sylo whose chain can't be read now", async () => {
    const made = await world(2);
    const [ana, ben] = [person(made, 0), person(made, 1)];
    // An account the backend holds no more: its Sylo has no chain, reads it once, and is told there is no such account.
    const left = await PeerPerson.make();
    const toLeft = ana.seal({ to: left.account, card: left.card() });
    expect(await put(left, ana.account, toLeft)).toEqual({ answer: "gone" });
    // A Sylo that has not started yet, with the backend down: not now, and never gone. Once the backend answers, the item is taken as any other.
    const envelope = ana.seal({ to: ben.account, card: ben.card() });
    const start = Date.now();
    holdClock(start);
    made.backend.outage = "unavailable";
    expect(await put(ben, ana.account, envelope)).toEqual({ answer: "busy" });
    // A read that failed is not made again for 30000 ms, however often a sender calls: still `busy`, with the backend back.
    made.backend.outage = undefined;
    expect(await put(ben, ana.account, envelope)).toEqual({ answer: "busy" });
    vi.setSystemTime(start + 30_001);
    expect(await put(ben, ana.account, envelope)).toEqual({ answer: "held" });
    // Nothing was kept for the account that is gone: no item, no id, no count.
    expect(await rows(left, "SELECT (SELECT COUNT(*) FROM peer_items) + (SELECT COUNT(*) FROM peer_seen) + (SELECT COUNT(*) FROM peer_senders) AS n")).toEqual([
      { n: 0 },
    ]);
  });

  it("is refused in production, at the service and at each Sylo, whatever is asked", async () => {
    const made = await world(2);
    const [ana, ben] = [person(made, 0), person(made, 1)];
    const envelope = ana.seal({ to: ben.account, card: ben.card() });
    // The service answers before it reaches any object: no Sylo is looked up. An unknown deployment fails closed the same way.
    const untouched = (): never => expect.unreachable("the service reached for an object");
    for (const deployment of ["production", "Production", undefined]) {
      const route = peerRoute(deployment, untouched);
      expect(await route?.put(ana.account, ben.account, envelope)).toEqual({ answer: "refused", code: "not_available" });
    }
    const sender = await online(ana);
    await pin(sender, ana, ben);
    const production = async (who: PeerPerson, on: boolean): Promise<void> =>
      runInDurableObject(stubOf(who.name), async (instance) => {
        const mutable = instance as unknown as { env: { SYLO_ENV?: string } };
        mutable.env = { ...mutable.env, SYLO_ENV: on ? "production" : "local" };
      });
    await production(ana, true);
    await production(ben, true);
    try {
      // A Sylo's own `peerPut` answers the same, before it reads its chain or the backend.
      const reads = made.backend.selfAsked.get(ben.id) ?? 0;
      expect(await put(ben, ana.account, envelope)).toEqual({ answer: "refused", code: "not_available" });
      expect(made.backend.selfAsked.get(ben.id) ?? 0).toBe(reads);
      expect(await rows(ben, "SELECT name FROM sqlite_master WHERE name = 'peer_items'")).toEqual([]);
      // And a device's `peer_send` is answered `not_available`, with no `rekey` asked for.
      expect(await sendHello(sender, ben)).toMatchObject({ result: "not_available" });
      expect((await sender.device.drain()).some((frame) => frame.type === "rekey")).toBe(false);
    } finally {
      await production(ana, false);
      await production(ben, false);
    }
    sender.device.close();
  });

  it("opens a hello from a contact that no test pair names, shadows it once removed, and still refuses the route in production", async () => {
    // No test pairs: Ana and Ben are linked, a contact row each way, and each device pinned the other (rules 35, 38 and 53).
    const made = await world(3, []);
    const [ana, ben, cat] = [person(made, 0), person(made, 1), person(made, 2)];
    made.backend.contactRows.add(`${ana.id} ${ben.id}`);
    made.backend.contactRows.add(`${ben.id} ${ana.id}`);
    const sender = await online(ana);
    const receiver = await online(ben);
    expect(latest(receiver.device)?.testPeers ?? []).toEqual([]);
    await pin(sender, ana, ben);
    await pin(receiver, ben, ana);
    const sent = await hello(sender, ana, ben);
    expect(sent).toMatchObject({ result: "sent", to: ben.id });
    expect(await rows(ben, "SELECT seq FROM peer_items")).toHaveLength(1);
    await open(receiver, ben);
    expect(itemsOf(receiver.device.arrivals.map((arrival) => arrival.frame))).toMatchObject([{ kind: "hello", from: ana.id, id: sent.id }]);
    expect(await rows(ben, "SELECT seq FROM peer_items")).toEqual([]);

    // Ben removes Ana. Her next hello is answered as any other, and nothing of it is stored: what Cat, never a contact, is answered and kept as.
    expect(
      await asked(receiver.device, { type: "contacts_set", requestId: nextRequest(), list: "contacts", op: "remove", account: ana.id }, "contacts_result"),
    ).toMatchObject({ ok: true });
    const card = ben.card();
    const fromAna = await put(ben, ana.account, ana.seal({ to: ben.account, card }));
    const fromCat = await put(ben, cat.account, cat.seal({ to: ben.account, card }));
    expect([fromAna, fromCat]).toEqual([{ answer: "held" }, { answer: "held" }]);
    expect(await rows(ben, "SELECT seq FROM peer_items")).toEqual([]);
    const charged = await rows(ben, "SELECT charged FROM peer_seen ORDER BY seq");
    expect(charged.map((row) => row.charged)).toEqual([1, 0, 0]);

    // In production the route stays refused, to a contact as to anyone, before the Sylo reads anything.
    await pin(receiver, ben, ana);
    await runInDurableObject(stubOf(ben.name), async (instance) => {
      const mutable = instance as unknown as { env: { SYLO_ENV?: string } };
      mutable.env = { ...mutable.env, SYLO_ENV: "production" };
    });
    try {
      expect(await put(ben, ana.account, ana.seal({ to: ben.account, card }))).toEqual({ answer: "refused", code: "not_available" });
    } finally {
      await runInDurableObject(stubOf(ben.name), async (instance) => {
        const mutable = instance as unknown as { env: { SYLO_ENV?: string } };
        mutable.env = { ...mutable.env, SYLO_ENV: "local" };
      });
    }
    expect(await rows(ben, "SELECT seq FROM peer_items")).toEqual([]);
    sender.device.close();
    receiver.device.close();
  });

  it("answers a connection that no full device's key signed for full_device_required, for a send and for the hellos that came", async () => {
    // Not a web device itself, and why: a web entry of a head is a passkey's (the crypto objects spec, rule 246), and it and every statement under it are
    // signed with WebAuthn, which nothing in these tests can make. A person's Sylo tells a full device's connection by one test (`#isFullDevice`: a session
    // intent on the connection, signed by a device the pinned head lists with no passkey key), and a web device's connection fails it exactly as this one
    // does, which signed nothing. What is left untested is that test's second half, the passkey key in a head.
    const made = await world(2);
    const [ana, ben] = [person(made, 0), person(made, 1)];
    const device = await connect(ana.name, modes);
    await device.open(0, CAPS_MINOR, "test/1.0", ["contacts"]);
    await device.drain();
    expect(await asked(device, { type: "peer_send", requestId: nextRequest(), kind: "hello", to: ben.id }, "peer_result")).toMatchObject({
      result: "full_device_required",
      to: ben.id,
    });
    device.send({ type: "peer_items_get" });
    expect((await device.until((frame) => frame.type === "peer_items")).frame).toEqual({ type: "peer_items", code: "full_device_required" });
    // It was asked for no key and nothing was sent.
    expect((await device.drain()).some((frame) => frame.type === "rekey")).toBe(false);
    expect(await rows(ben, "SELECT name FROM sqlite_master WHERE name = 'peer_items'")).toEqual([]);
    device.close();
  });

  it("is not offered by a Sylo on the person's own computer: a put is refused not_available, a send is answered not_available, and a home is given no route", async () => {
    const made = await world(2);
    const [ana, ben] = [person(made, 0), person(made, 1)];
    const envelope = ana.seal({ to: ben.account, card: ben.card() });
    const sender = await online(ana);
    await pin(sender, ana, ben);
    // The tests' objects are started local (vitest.main.ts). A home's object is the same class started with `SYLO_ENV` `home`: the switch the route reads
    // is read at each call, so it is set here on the running objects; the services are chosen once at the start, so the chooser is asked beside it.
    const home = async (who: PeerPerson, on: boolean): Promise<void> =>
      runInDurableObject(stubOf(who.name), async (instance) => {
        const mutable = instance as unknown as { env: { SYLO_ENV?: string } };
        mutable.env = { ...mutable.env, SYLO_ENV: on ? "home" : "local" };
      });
    await home(ana, true);
    await home(ben, true);
    try {
      expect(await put(ben, ana.account, envelope)).toEqual({ answer: "refused", code: "not_available" });
      expect(await sendHello(sender, ben)).toMatchObject({ result: "not_available" });
      expect((await sender.device.drain()).some((frame) => frame.type === "rekey")).toBe(false);
    } finally {
      await home(ana, false);
      await home(ben, false);
    }
    expect(await rows(ben, "SELECT name FROM sqlite_master WHERE name = 'peer_items'")).toEqual([]);
    expect(servicesFor({ ...env, SYLO_ENV: "home" } as Parameters<typeof servicesFor>[0], () => expect.unreachable("a home reached for a Sylo")).peers).toEqual(
      {
        notHere: "home",
      },
    );
    sender.device.close();
  });

  it("ends a send as gone for an account that was deleted, and as refused where the receiver refuses the item, and counts each against the day's reach", async () => {
    const made = await world(3);
    const [ana, ben] = [person(made, 0), person(made, 1)];
    // An account the backend holds no more, whose record Ana's device pinned while it was there.
    const left = await PeerPerson.make();
    made.backend.peopleSelf.set(ana.id, { card: ana.card(), testPeers: [ben.id, left.id] });
    made.backend.personRecords.set(left.id, { line: left.line, card: left.card() });
    const sender = await online(ana);
    await pin(sender, ana, ben);
    await pin(sender, ana, left);
    expect(await hello(sender, ana, left)).toMatchObject({ result: "gone", to: left.id });
    // Ben's Sylo is one that refuses the route, as a production one does: the service of Ana's still reaches it, and its own `peerPut` answers `refused`.
    const production = async (on: boolean): Promise<void> =>
      runInDurableObject(stubOf(ben.name), async (instance) => {
        const mutable = instance as unknown as { env: { SYLO_ENV?: string } };
        mutable.env = { ...mutable.env, SYLO_ENV: on ? "production" : "local" };
      });
    await production(true);
    try {
      expect(await hello(sender, ana, ben)).toMatchObject({ result: "refused", to: ben.id });
    } finally {
      await production(false);
    }
    // Neither says more than its word: no id comes back for an item that went nowhere, and each new item was counted once, with its one call.
    const reach = await runInDurableObject(stubOf(ana.name), (_instance, state) => state.storage.kv.get("peers.reach"));
    expect(reach).toMatchObject({ items: 2, calls: 2 });
    expect(await hello(sender, ana, ben)).toMatchObject({ result: "sent" });
    sender.device.close();
  });

  it("ends a send as contact_changed when the contact's line is another at the pinned number, and takes no new pin until the contact is removed", async () => {
    const made = await world(2);
    const [ana, ben] = [person(made, 0), person(made, 1)];
    const sender = await online(ana);
    const first = ben.card();
    await pin(sender, ana, ben, first);
    // Ben's account now serves another line from statement 0: not the one Ana's device checked. Her Sylo reads his record at the first send.
    ben.startOver();
    made.backend.personRecords.set(ben.id, { line: ben.line, card: first });
    expect(await hello(sender, ana, ben)).toMatchObject({ result: "contact_changed", to: ben.id });
    await vi.waitFor(() => expect(latest(sender.device)).toMatchObject({ waiting: [{ account: ben.id, state: "changed" }] }));
    // From then on the send is refused before any key is asked for, and nothing reached Ben.
    expect(await sendHello(sender, ben)).toMatchObject({ result: "contact_changed" });
    expect(await rows(ben, "SELECT name FROM sqlite_master WHERE name = 'peer_items'")).toEqual([]);
    // Nothing mends it by itself: a pin over the new line is refused while the contact stands, and taken once the person removed it.
    const again = b64(ana.pinFor(ben, first));
    const set = (op: "add" | "remove") =>
      asked(
        sender.device,
        { type: "contacts_set", requestId: nextRequest(), list: "contacts", op, account: ben.id, ...(op === "add" ? { pin: again } : {}) },
        "contacts_result",
      );
    expect(await set("add")).toMatchObject({ code: "invalid_pin", detail: "contact_mismatch" });
    expect(await set("remove")).toMatchObject({ ok: true });
    expect(await set("add")).toMatchObject({ ok: true });
    expect(await hello(sender, ana, ben)).toMatchObject({ result: "sent" });
    sender.device.close();
  });

  it("gives the grace to the card just before the newest alone: an item signed two epochs back is dropped, inside the 15 minutes of both turns", async () => {
    const start = Date.now();
    holdClock(start);
    const made = await world(2);
    const [ana, ben] = [person(made, 0), person(made, 1)];
    const card = ben.card();
    const receiver = await online(ben);
    await pin(receiver, ben, ana);
    const count = (): number => itemsOf(receiver.device.arrivals.map((arrival) => arrival.frame)).length;
    const from = (epoch: number): Promise<PeerAnswer> => put(ben, ana.account, ana.seal({ to: ben.account, card, epoch }));
    expect(await from(1)).toEqual({ answer: "held" });
    await open(receiver, ben);
    expect(count()).toBe(1);
    // Ana's epoch turns twice, eleven minutes apart, so that Ben's Sylo may ask for her record each time: it learns card 2, then card 3.
    made.backend.personRecords.set(ana.id, { line: ana.line, card: ana.turn() });
    vi.setSystemTime(start + 11 * MINUTE);
    expect(await from(2)).toEqual({ answer: "held" });
    await open(receiver, ben);
    expect(count()).toBe(2);
    made.backend.personRecords.set(ana.id, { line: ana.line, card: ana.turn() });
    vi.setSystemTime(start + 22 * MINUTE);
    expect(await from(3)).toEqual({ answer: "held" });
    await open(receiver, ben);
    expect(count()).toBe(3);
    expect(await rows(ben, "SELECT card_epoch FROM peer_contacts")).toEqual([{ card_epoch: 3 }]);
    // A minute on: one item signed under card 2, and one under card 1. Both were stored within 15 minutes of when Ben's Sylo learned card 2, and within
    // 15 of when it learned card 3. Card 2 is the card just before the newest and has the grace; card 1 has none.
    vi.setSystemTime(start + 23 * MINUTE);
    expect(await from(2)).toEqual({ answer: "held" });
    expect(await from(1)).toEqual({ answer: "held" });
    await vi.waitFor(() => expect(latest(receiver.device)).toMatchObject({ openable: 2 }));
    await open(receiver, ben);
    expect(count()).toBe(4);
    expect(latest(receiver.device)).toMatchObject({ openable: 0, notOpened: 1 });
    expect(await rows(ben, "SELECT seq FROM peer_items")).toEqual([]);
    receiver.device.close();
  });

  it("runs every check, answer, limit and list the same for every account, the sender's reach of the day at 1000 new items", async () => {
    const day = Math.floor(Date.now() / DAY);
    /** One run of the same steps in a fresh pair of Sylos, as a list of what each step answered. */
    const run = async (reached: number): Promise<string[]> => {
      const made = await world(3);
      const [ana, ben, cat] = [person(made, 0), person(made, 1), person(made, 2)];
      const said: string[] = [];
      const card = ben.card();
      const note = (step: string, answer: PeerAnswer | PeerResultFrame | { readonly code?: string; readonly ok?: boolean }): void => {
        const word = wordOf(answer);
        said.push(`${step}: ${word}`);
      };
      const sender = await online(ana);
      const receiver = await online(ben);
      note("send with no pin", await sendHello(sender, ben));
      await pin(sender, ana, ben);
      await pin(receiver, ben, ana);
      note("send with no keys", await sendHello(sender, ben));
      note("send", await hello(sender, ana, ben));
      note(
        "to itself",
        await asked(sender.device, { type: "contacts_set", requestId: nextRequest(), list: "blocked", op: "add", account: ana.id }, "contacts_result"),
      );
      note("other account's", await put(ben, ana.account, ana.seal({ to: cat.account, card: cat.card() })));
      note("too large", await put(ben, ana.account, new Uint8Array(65_537)));
      note("stale key", await put(ben, ana.account, ana.seal({ to: ben.account, card: cardNaming(cat.card(), cat.account, ben.account) })));
      note("not admitted", await put(ben, cat.account, cat.seal({ to: ben.account, card })));
      note("a byte in a hello", await put(ben, ana.account, ana.seal({ to: ben.account, card, body: Uint8Array.of(1) })));
      await open(receiver, ben);
      said.push(`opened: ${itemsOf(receiver.device.arrivals.map((arrival) => arrival.frame)).length}, not opened: ${latest(receiver.device)?.notOpened}`);
      for (let n = 0; n < 28; n += 1) {
        await put(ben, ana.account, ana.seal({ to: ben.account, card }));
      }
      note("the day's 31st", await put(ben, ana.account, ana.seal({ to: ben.account, card })));
      note(
        "block",
        await asked(receiver.device, { type: "contacts_set", requestId: nextRequest(), list: "blocked", op: "add", account: ana.id }, "contacts_result"),
      );
      note("blocked sender", await put(ben, ana.account, ana.seal({ to: ben.account, card })));
      said.push(`held from the blocked: ${(await rows(ben, "SELECT seq FROM peer_items")).length}`);
      // The sender's own counts of the day, set where the limits are: the reach, then the route's calls.
      const counted = (reach: { readonly items: number; readonly calls: number }): Promise<void> =>
        runInDurableObject(stubOf(ana.name), (_instance, state) => {
          state.storage.kv.put("peers.reach", { day, ...reach });
        });
      await counted({ items: reached, calls: 0 });
      note(`reach at ${reached}`, await hello(sender, ana, ben));
      await counted({ items: 0, calls: 600 });
      note("calls at 600", await hello(sender, ana, ben));
      sender.device.close();
      receiver.device.close();
      return said;
    };
    const usual = await run(999);
    expect(usual).toEqual([
      "send with no pin: no_contact",
      "send with no keys: no_keys",
      "send: sent",
      "to itself: own_account",
      "other account's: refused/bad_envelope",
      "too large: refused/too_large",
      "stale key: stale_key",
      "not admitted: held",
      "a byte in a hello: held",
      "opened: 1, not opened: 1",
      "the day's 31st: busy",
      "block: ok",
      "blocked sender: busy",
      "held from the blocked: 0",
      "reach at 999: waiting",
      "calls at 600: send_limit",
    ]);
    // The thousandth new item of the day is where every account stops.
    const at = (said: readonly string[]): string | undefined => said.find((each) => each.startsWith("reach at"));
    expect(at(await run(1000))).toBe("reach at 1000: reach_limit");
  });
});
