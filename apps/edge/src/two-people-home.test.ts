// Two people's Sylos end to end when one lives on the person's computer (the people spec, rule 48; the home spec, rules 77 and 78), in workerd with the
// real crypto core: Ana's Sylo in the cloud, and Ben's object a relay that holds no key, with his computer's end of the tunnel opened through the edge
// Worker's own route. The computer's Sylo is played by its desk over Ben's keys (./peers.ts with a `relay`) and the runtime's line to its relay
// (./at-home/peers.ts), joined to the tunnel here: what the relay hands it goes to the desk, and what the desk asks goes on the tunnel.
//
// Ana to Ben: a `hello` taken by the relay with the people spec's store-time checks, kept in its peer line, handed on at most 16 unanswered, checked and
// opened on the computer, once however often it is handed; a blocked Ana told exactly what she was told before; an envelope naming another receiver
// refused. Ben to Ana: the relay's steps 1 to 3, the computer's seal, and the relay's call as Ben's account. What this leaves to ./peers-relay.test.ts:
// production's refusal (the deployment here is `local`) and rule 40 as a property; to ./peers-home.test.ts: a made-up pin or card and a removed contact.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { PeerResultFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HomePeerLine } from "./at-home/peers.ts";
import { HOME_SPEC_MINOR, type PeerItemFrame, type ToHomeFrame } from "./home/frames.ts";
import { HomePerson, openTunnel, type Runtime, seedRelay } from "./home/test-home.ts";
import type { PeerAnswer } from "./peer-store.ts";
import { HANDED_AT_ONCE, PeersDesk } from "./peers.ts";
import { ALERT_WINDOW_MS } from "./peers-alert.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TestBackend } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import { noLists, PeerPerson, testBuild } from "./test-peers.ts";

const b64 = encodeBase64url;
const SCOPES = ["connectors", "conversation", "core", "peers"] as const;

afterEach(() => {
  vi.restoreAllMocks();
});

const CARDS = new WeakMap<PeerPerson, Uint8Array>();
/** Each person's card of their current epoch, made once. */
function cardOf(who: PeerPerson): Uint8Array {
  const card = CARDS.get(who) ?? who.card();
  CARDS.set(who, card);
  return card;
}

interface World {
  readonly backend: TestBackend;
  readonly ana: PeerPerson;
  readonly ben: PeerPerson & { readonly person: HomePerson };
  readonly cat: PeerPerson;
}

/**
 * Ana in the cloud, Ben at home (his object a relay), Cat in the cloud, each with a card the backend serves; Ana and Ben a test pair, or with `linked` no
 * test pair at all and a contact row each way between Ana and Ben instead (the people spec, rules 38 and 53, from 1.6).
 */
async function world(linked = false): Promise<World> {
  const home = new HomePerson({ scopes: SCOPES });
  const [ana, ben, cat] = [await PeerPerson.make(), (await PeerPerson.of(home)) as PeerPerson & { readonly person: HomePerson }, await PeerPerson.make()];
  const backend = new TestBackend(ana.person, ben.person, cat.person);
  if (linked) {
    backend.contactRows.add(`${ana.id} ${ben.id}`);
    backend.contactRows.add(`${ben.id} ${ana.id}`);
  }
  for (const [who, pairs] of [
    [ana, linked ? [] : [ben.id]],
    [ben, linked ? [] : [ana.id]],
    [cat, []],
  ] as const) {
    backend.peopleSelf.set(who.id, { card: cardOf(who), testPeers: pairs });
    backend.personRecords.set(who.id, { line: who.line, card: cardOf(who) });
  }
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  await seedRelay(home);
  return { backend, ana, ben, cat };
}

/** Ben's computer: his desk over his keys, the runtime's line to the relay, and the tunnel they share; `pump` passes on what the relay sent. */
interface Computer {
  readonly desk: PeersDesk;
  readonly keys: SyloKeys;
  readonly runtime: Runtime;
  readonly came: string[];
  /** Every `peer_item` the relay handed, in order. */
  readonly items: PeerItemFrame[];
  pump(): Promise<void>;
}

async function computer(ben: World["ben"], storage: DurableObjectStorage, run: (home: Computer) => Promise<void>): Promise<void> {
  const keys = new SyloKeys(cryptoModule, "local", ben.account, storage);
  const runtime = await openTunnel(ben.person);
  await runtime.hello(ben.person, { minor: HOME_SPEC_MINOR });
  await runtime.next("relay_welcome");
  const line = new HomePeerLine({
    send: (frame) => {
      runtime.send(frame);
      return true;
    },
  });
  const came: string[] = [];
  const items: PeerItemFrame[] = [];
  const desk = new PeersDesk({
    storage,
    keys,
    backend: undefined,
    route: { notHere: "home" },
    heads: () => async (from) => ben.person.heads.slice(from),
    refusesRoute: () => false,
    now: () => Date.now(),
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
    alert: () => {
      throw new Error("the runtime asked for an alert");
    },
    came: (item) => {
      came.push(item.id);
    },
    relay: line,
  });
  await keys.loadChain(async (from) => ben.person.heads.slice(from));
  const pump = async (): Promise<void> => {
    const frames = runtime.frames.splice(0).filter((frame): frame is Extract<ToHomeFrame, { type: `peer_${string}` }> => frame.type.startsWith("peer_"));
    for (const frame of frames) {
      if (frame.type === "peer_item") {
        items.push(frame);
        await desk.homeItem(frame);
      } else if (frame.type === "peer_self") {
        desk.homeSelf(frame);
      } else {
        line.answer(frame);
      }
    }
  };
  // The answers come on the tunnel while an ask waits for them.
  const pumping = setInterval(() => void pump(), 20);
  try {
    await run({ desk, keys, runtime, came, items, pump });
  } finally {
    clearInterval(pumping);
    runtime.close();
  }
}

/** A `peers` secret released to the computer's keys, as Ben's phone signs a sub-intent for its Sylo. */
async function release(keys: SyloKeys, who: PeerPerson): Promise<void> {
  // The session's keys first, where none are held: a pass runs only while `core` is held (rule 43).
  const frames = [...(keys.holds("core") ? [] : [who.person.session(keys.activationKey)]), who.peersIntent(keys.activationKey)];
  for (const frame of frames) {
    const opened = await keys.openSession(
      decodeBase64url(frame.intent) ?? new Uint8Array(),
      decodeBase64url(frame.sealedKeys) ?? new Uint8Array(),
      async () => who.person.heads,
    );
    expect(opened).toMatchObject({ ok: true });
  }
}

/** A full device of `who` online at their cloud Sylo, saying `contacts`, its session's keys held. */
async function online(who: PeerPerson): Promise<{ readonly device: Device; readonly activationKey: string }> {
  const device = await connect(who.name);
  const opened = await device.open(0, CAPS_MINOR, "test/1.0", ["contacts"]);
  const welcome = opened.find((frame) => frame.type === "welcome");
  const activationKey = welcome?.type === "welcome" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _id, ...session } = who.person.session(activationKey);
  device.send(session);
  await device.until((frame) => frame.type === "contacts");
  await device.drain();
  return { device, activationKey };
}

async function asked<Type extends ServerFrame["type"]>(
  device: Device,
  frame: Parameters<Device["send"]>[0] & { readonly requestId: string },
  type: Type,
): Promise<Extract<ServerFrame, { readonly type: Type }>> {
  device.send(frame);
  const answer = await device.until((each) => each.type === type && (each as { readonly requestId?: string }).requestId === frame.requestId);
  return answer.frame as Extract<ServerFrame, { readonly type: Type }>;
}

/** Ana's device sends Ben a `hello` through her cloud Sylo, releasing her `peers` secret when it is asked for. */
async function hello(
  sender: { readonly device: Device; readonly activationKey: string },
  ana: PeerPerson,
  to: PeerPerson,
  request: string,
): Promise<PeerResultFrame> {
  const frame = { type: "peer_send", requestId: request, kind: "hello", to: to.id } as const;
  const first = await asked(sender.device, frame, "peer_result");
  if (first.result !== "no_keys") {
    return first;
  }
  sender.device.send(ana.peersIntent(sender.activationKey));
  await sender.device.drain();
  return asked(sender.device, { ...frame, requestId: `${request}-again` }, "peer_result");
}

const put = (to: PeerPerson, from: Uint8Array, envelope: Uint8Array): Promise<PeerAnswer> => syloStub(env, to.name).peerPut(from, envelope);
const relayRows = (ben: PeerPerson, sql: string): Promise<Record<string, unknown>[]> =>
  runInDurableObject(syloStub(env, ben.name), (_instance, state) => state.storage.sql.exec(sql).toArray() as Record<string, unknown>[]);
const idOf = (keys: SyloKeys, frame: PeerItemFrame): string => b64(keys.envelopeHeader(decodeBase64url(frame.item) ?? new Uint8Array())?.ctx.id as Uint8Array);

describe.skipIf(testBuild() === undefined)("a hello between a Sylo in the cloud and one on the person's computer", { timeout: 300_000 }, () => {
  it("goes from Ana's cloud Sylo through Ben's relay to his computer, which opens it once; a block changes nothing Ana is told", async () => {
    const { backend, ana, ben, cat } = await world();
    const alerts = (): unknown[] => backend.notified.filter((each) => each.account === ben.id).map((each) => each.body);
    const scratch = syloStub(env, `${b64(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(scratch, async (_instance, state) => {
      await computer(ben, state.storage, async (home) => {
        // The relay told the computer what it read of Ben's account: his test pairs, which his devices see through their channel.
        await vi.waitFor(() => expect(home.desk.frame().testPeers).toEqual([ana.id]));
        // Ben's phone pins Ana over its channel; the computer takes it and tells the relay, which keeps it for its store-time checks.
        const pin = ben.pinFor(ana, cardOf(ana));
        expect(await home.desk.set({ type: "contacts_set", requestId: "p", list: "contacts", op: "add", account: ana.id, pin: b64(pin) })).toMatchObject({
          ok: true,
        });
        await vi.waitFor(async () => expect(await relayRows(ben, "SELECT state FROM peer_contacts")).toEqual([{ state: "ok" }]));

        const sender = await online(ana);
        expect(
          await asked(
            sender.device,
            { type: "contacts_set", requestId: "a", list: "contacts", op: "add", account: ben.id, pin: b64(ana.pinFor(ben, cardOf(ben))) },
            "contacts_result",
          ),
        ).toMatchObject({ ok: true });
        const sent = await hello(sender, ana, ben, "h1");
        expect(sent).toMatchObject({ result: "sent", to: ben.id });

        // The relay keeps it sealed and hands it on with Ana's pin and record; the computer holds it until Ben's phone releases the secret.
        await vi.waitFor(() => expect(home.items).toHaveLength(1));
        const item = home.items[0] as PeerItemFrame;
        expect(item).toMatchObject({ from: ana.id, pin: b64(pin), cards: [b64(cardOf(ana))] });
        expect(home.came).toEqual([]);
        expect(home.desk.frame().openable).toBe(1);
        await release(home.keys, ben);
        await home.desk.keysCame();
        expect(home.came).toEqual([sent.id]);
        // The relay asks for the alert, by its kind alone, and the computer for none.
        await vi.waitFor(() => expect(alerts()).toEqual([{ kind: "people" }]), 6000);
        // Its answer reaches the relay, which lets the envelope go: nothing of it is kept at the edge after it opened.
        await vi.waitFor(async () => expect(await relayRows(ben, "SELECT * FROM peer_items")).toEqual([]));
        // Handed again (a relay that replays it): opened once all the same.
        await release(home.keys, ben);
        await home.desk.homeItem(item);
        expect(home.came).toEqual([sent.id]);

        // Ben blocks Ana on his phone. Ana is told what she was told before, and nothing reaches the computer or stays at the relay.
        expect(await home.desk.set({ type: "contacts_set", requestId: "b", list: "blocked", op: "add", account: ana.id })).toMatchObject({ ok: true });
        await vi.waitFor(async () => expect(await relayRows(ben, "SELECT account FROM peer_lists WHERE list = 'blocked'")).toHaveLength(1));
        const blocked = await hello(sender, ana, ben, "h2");
        expect(blocked).toMatchObject({ result: sent.result, to: ben.id });
        await new Promise((resolve) => setTimeout(resolve, ALERT_WINDOW_MS + 300));
        await home.pump();
        expect(home.items).toHaveLength(1);
        expect(alerts()).toHaveLength(1);
        expect(await relayRows(ben, "SELECT * FROM peer_items")).toEqual([]);
        // And Ana's ids are kept alike, the blocked one's as the other's: reached, and held to their `exp`.
        expect(await relayRows(ben, "SELECT held, kept FROM peer_seen ORDER BY seq")).toEqual([
          { held: 1, kept: 0 },
          { held: 1, kept: 0 },
        ]);

        // An envelope whose context names another receiver is refused at the relay's store-time checks, and never handed on.
        const elsewhere = ana.seal({ to: cat.account, card: cardOf(cat) });
        expect(await put(ben, ana.account, elsewhere)).toEqual({ answer: "refused", code: "bad_envelope" });
      });
    });
  });

  it("admits a contact that no test pair names at the relay and opens its hello on the computer; once removed, nothing of it is stored", async () => {
    const { ana, ben } = await world(true);
    const scratch = syloStub(env, `${b64(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(scratch, async (_instance, state) => {
      await computer(ben, state.storage, async (home) => {
        // Ben's phone pins Ana over its channel; the computer tells the relay, whose contacts list is all that admits her there.
        const pin = ben.pinFor(ana, cardOf(ana));
        expect(await home.desk.set({ type: "contacts_set", requestId: "p", list: "contacts", op: "add", account: ana.id, pin: b64(pin) })).toMatchObject({
          ok: true,
        });
        await vi.waitFor(async () => expect(await relayRows(ben, "SELECT state FROM peer_contacts")).toEqual([{ state: "ok" }]));
        expect(home.desk.frame().testPeers ?? []).toEqual([]);

        const sender = await online(ana);
        expect(
          await asked(
            sender.device,
            { type: "contacts_set", requestId: "a", list: "contacts", op: "add", account: ben.id, pin: b64(ana.pinFor(ben, cardOf(ben))) },
            "contacts_result",
          ),
        ).toMatchObject({ ok: true });
        const sent = await hello(sender, ana, ben, "c1");
        expect(sent).toMatchObject({ result: "sent", to: ben.id });
        await vi.waitFor(() => expect(home.items).toHaveLength(1));
        await release(home.keys, ben);
        await home.desk.keysCame();
        expect(home.came).toEqual([sent.id]);
        await vi.waitFor(async () => expect(await relayRows(ben, "SELECT * FROM peer_items")).toEqual([]));

        // Ben removes Ana: the relay drops her contact, and her next hello is answered as before, stored nowhere and handed on to nothing.
        expect(await home.desk.set({ type: "contacts_set", requestId: "r", list: "contacts", op: "remove", account: ana.id })).toMatchObject({ ok: true });
        await vi.waitFor(async () => expect(await relayRows(ben, "SELECT * FROM peer_contacts")).toEqual([]));
        const after = await hello(sender, ana, ben, "c2");
        expect(after).toMatchObject({ result: sent.result, to: ben.id });
        await new Promise((resolve) => setTimeout(resolve, 300));
        await home.pump();
        expect(home.items).toHaveLength(1);
        expect(await relayRows(ben, "SELECT * FROM peer_items")).toEqual([]);
        // The first was charged to Ben as an admitted sender's item, the second as nothing.
        expect((await relayRows(ben, "SELECT charged FROM peer_seen ORDER BY seq")).map((row) => row.charged)).toEqual([1, 0]);
        sender.device.close();
      });
    });
  });

  it("opens a request into a card on the computer alone, and its answer goes back through the relay to Ana's Sylo", async () => {
    const { ana, ben } = await world(true);
    const scratch = syloStub(env, `${b64(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(scratch, async (_instance, state) => {
      await computer(ben, state.storage, async (home) => {
        const pin = ben.pinFor(ana, cardOf(ana));
        await home.desk.set({ type: "contacts_set", requestId: "p", list: "contacts", op: "add", account: ana.id, pin: b64(pin) });
        await vi.waitFor(async () => expect(await relayRows(ben, "SELECT * FROM peer_contacts")).toHaveLength(1));
        const sender = await online(ana);
        const pinned = { type: "contacts_set", requestId: "a", list: "contacts", op: "add", account: ben.id, pin: b64(ana.pinFor(ben, cardOf(ben))) } as const;
        expect(await asked(sender.device, pinned, "contacts_result")).toMatchObject({ ok: true });
        const written = ana.person.crypto.writeItemBody({ kind: "request", members: { text: "Bring the marimba" } });
        const at = Date.now();
        const envelope = ana.seal({
          to: ben.account,
          card: cardOf(ben),
          kind: "request",
          body: written.ok ? written.body : new Uint8Array(),
          at,
          exp: at + 604_800_000,
        });
        expect(await put(ben, ana.account, envelope)).toEqual({ answer: "held" });
        await vi.waitFor(() => expect(home.items).toHaveLength(1));
        await release(home.keys, ben);
        await home.desk.keysCame();
        const card = () => home.desk.cards.page()?.find((frame) => frame.type === "request_card");
        expect(card()).toMatchObject({ way: "in", state: "open", text: "Bring the marimba", account: ana.id });
        await vi.waitFor(async () => expect(await relayRows(ben, "SELECT * FROM peer_items")).toEqual([]));
        expect(await relayRows(ben, "SELECT * FROM people_items")).toEqual([]);
        expect(await home.desk.cards.act({ type: "request_act", opId: "op-1", id: card()?.id ?? "", act: "reply", text: "I will" })).toMatchObject({
          ok: true,
        });
        await release(home.keys, ben);
        await home.desk.keysCame();
        await vi.waitFor(async () => expect(await relayRows(ana, "SELECT * FROM peer_items")).toHaveLength(1));
        await vi.waitFor(() => expect(card()).toMatchObject({ state: "answered", answer: { long: true, state: "sent" } }));
        sender.device.close();
      });
    });
  });

  it("hands the computer 16 envelopes at most without an answer, oldest first, and the rest as answers come", async () => {
    const { ana, ben } = await world();
    const scratch = syloStub(env, `${b64(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(scratch, async (_instance, state) => {
      await computer(ben, state.storage, async (home) => {
        const pin = ben.pinFor(ana, cardOf(ana));
        await home.desk.set({ type: "contacts_set", requestId: "p", list: "contacts", op: "add", account: ana.id, pin: b64(pin) });
        await vi.waitFor(async () => expect(await relayRows(ben, "SELECT * FROM peer_contacts")).toHaveLength(1));
        // Twenty items as Ana's Sylo would put them, sealed by her keys: the route's call, made as her account.
        const ids: string[] = [];
        for (let n = 0; n < 20; n += 1) {
          const id = crypto.getRandomValues(new Uint8Array(16));
          ids.push(b64(id));
          expect(await put(ben, ana.account, ana.seal({ to: ben.account, card: cardOf(ben), id, at: Date.now() + n }))).toEqual({ answer: "held" });
        }
        await vi.waitFor(() => expect(home.items).toHaveLength(HANDED_AT_ONCE));
        await new Promise((resolve) => setTimeout(resolve, 300));
        await home.pump();
        expect(home.items.map((frame) => idOf(home.keys, frame))).toEqual(ids.slice(0, HANDED_AT_ONCE));
        // Ben's phone releases the secret: the computer opens the 16 and answers each, and the relay hands on the other 4.
        await release(home.keys, ben);
        await home.desk.keysCame();
        await vi.waitFor(() => expect(home.items).toHaveLength(20));
        await release(home.keys, ben);
        await home.desk.keysCame();
        expect(home.came.sort()).toEqual([...ids].sort());
        await vi.waitFor(async () => expect(await relayRows(ben, "SELECT * FROM peer_items")).toEqual([]));
      });
    });
  });

  it("goes from Ben's computer through his relay, which runs the sender's first checks and calls as his account, to Ana's cloud Sylo", async () => {
    const { ana, ben, cat } = await world();
    const scratch = syloStub(env, `${b64(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(scratch, async (_instance, state) => {
      await computer(ben, state.storage, async (home) => {
        const send = (request: string): Promise<PeerResultFrame> =>
          home.desk.send({ type: "peer_send", requestId: request, kind: "hello", to: ana.id }, { key: home, full: true });
        // No pin at the relay for Ana: the relay says `no_contact`.
        expect(await send("s1")).toMatchObject({ result: "no_contact" });
        await home.desk.set({ type: "contacts_set", requestId: "p", list: "contacts", op: "add", account: ana.id, pin: b64(ben.pinFor(ana, cardOf(ana))) });
        await vi.waitFor(async () => expect(await relayRows(ben, "SELECT * FROM peer_contacts")).toHaveLength(1));
        // The computer holds no secret of Ben's own card's epoch: `no_keys`, then a release and the send.
        expect(await send("s2")).toMatchObject({ result: "no_keys" });
        await release(home.keys, ben);
        const sent = await send("s3");
        expect(sent).toMatchObject({ result: "sent" });
        // The relay counted the item and the call as Ben's, and Ana's Sylo holds it under Ben's account, sealed.
        const reach = await runInDurableObject(syloStub(env, ben.name), (_relay, relayState) => relayState.storage.kv.get("peers.reach"));
        expect(reach).toMatchObject({ items: 1, calls: 1 });
        const kept = await runInDurableObject(syloStub(env, ana.name), (_cloud, cloudState) =>
          cloudState.storage.sql.exec("SELECT sender, id FROM peer_items").toArray(),
        );
        expect(kept.map((row) => [b64(new Uint8Array(row.sender as ArrayBuffer)), b64(new Uint8Array(row.id as ArrayBuffer))])).toEqual([[ben.id, sent.id]]);
        // A computer that had Ana as a contact and starts without her tells its relay so at its tunnel's start: the relay drops her, and keeps its blocks.
        // Through the real tunnel and the relay's own frame switch. What a cloud Sylo left it is another matter: ./home/move-people.test.ts.
        state.storage.sql.exec("DELETE FROM peer_contacts");
        home.desk.homeLists();
        await vi.waitFor(async () => expect(await relayRows(ben, "SELECT * FROM peer_contacts")).toEqual([]));
        // A computer that asks the relay to put an envelope naming another sender is refused, and no call is made.
        const forged = ben.seal({ to: ana.account, card: cardOf(ana), from: cat.account });
        home.runtime.send({ type: "peer_put", id: 77, to: ana.id, item: b64(forged) });
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(await runInDurableObject(syloStub(env, ben.name), (_relay, relayState) => relayState.storage.kv.get("peers.reach"))).toEqual(reach);
        expect(
          await runInDurableObject(syloStub(env, ana.name), (_cloud, cloudState) => cloudState.storage.sql.exec("SELECT id FROM peer_items").toArray()),
        ).toHaveLength(1);
      });
    });
  });
});
