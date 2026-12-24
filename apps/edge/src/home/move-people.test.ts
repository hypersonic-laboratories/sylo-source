// A person's Sylo moves from the cloud to their computer while other people reach them (the home spec, rules 11, 13, 52, 77 and 78; the people spec, rules 45
// and 48), end to end in workerd with the real crypto core: the object that becomes the relay goes on knowing who is a contact, blocked and muted, and
// holding what their Sylos left, though the computer starts with no list and says so on its first tunnel, and through the wipe once it took the tail. Each
// waiting item is handed on once a device gave the computer that contact's pin, and what the person's own Sylo still had to send goes once, from there.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HomePeerLine } from "../at-home/peers.ts";
import type { EdgeEnv } from "../main.ts";
import { importPackage } from "../package.ts";
import type { PeerAnswer } from "../peer-store.ts";
import { PeersDesk, type PeersHost } from "../peers.ts";
import { ALERT_WINDOW_MS } from "../peers-alert.ts";
import { PeersOutbox } from "../peers-outbox.ts";
import { Sylo } from "../sylo.ts";
import type { SyloKeys } from "../sylo-keys.ts";
import { TestBackend } from "../test-backend.ts";
import { anyName, Blobs, keysFor, packageKeys, restart } from "../test-package.ts";
import { noLists, PeerPerson, testBuild } from "../test-peers.ts";
import { asked, b64, DAY, modes, nextRequest, type Online, online, open, pin, put, rows, serve, stubOf } from "../test-two-people.ts";
import { HOME_SPEC_MINOR, type PeerItemFrame, type ToHomeFrame } from "./frames.ts";
import { HomePerson, openTunnel, type Runtime } from "./test-home.ts";
import { pullTail, statementOf } from "./test-move.ts";

const WAITS = Object.freeze({ timeout: 20_000, interval: 100 });
const TAIL_KEY = "relay.tail";
const names = new Map<string, string>();

afterEach(async () => {
  for (const id of names.keys()) {
    await restart(stubOf(`${id}.main`));
  }
  names.clear();
  vi.restoreAllMocks();
});

/** Ben, whose Sylo moves, and three contacts of his: Ana, Cat, whom he blocked, and Dee, whom he muted. */
interface World {
  readonly home: HomePerson;
  readonly ben: PeerPerson;
  readonly ana: PeerPerson;
  readonly cat: PeerPerson;
  readonly dee: PeerPerson;
  readonly backend: TestBackend;
  readonly window: Online;
  /** Everyone's card as the backend serves it: Ben's is made again for the epoch his home head begins. */
  readonly cards: Map<string, Uint8Array>;
}

const cardOf = (made: Pick<World, "cards">, who: PeerPerson): Uint8Array => made.cards.get(who.id) ?? new Uint8Array();

function publish(made: Pick<World, "backend" | "cards">, who: PeerPerson, blocks: readonly string[] = []): void {
  made.cards.set(who.id, who.card());
  made.backend.peopleSelf.set(who.id, { card: cardOf(made, who), testPeers: [], blocks });
  made.backend.personRecords.set(who.id, { line: who.line, card: cardOf(made, who) });
}

async function world(): Promise<World> {
  const home = new HomePerson({ inCloud: true, scopes: ["connectors", "conversation", "core", "peers"] });
  const ben = await PeerPerson.of(home);
  const [ana, cat, dee] = [await PeerPerson.make(), await PeerPerson.make(), await PeerPerson.make()];
  for (const [who, name] of [
    [ben, "ben"],
    [ana, "ana"],
    [cat, "cat"],
    [dee, "dee"],
  ] as const) {
    names.set(who.id, name);
  }
  const backend = new TestBackend(home, ana.person, cat.person, dee.person);
  const made = { backend, cards: new Map<string, Uint8Array>() };
  for (const who of [ana, cat, dee]) {
    publish(made, who);
    backend.contactRows.add(`${ben.id} ${who.id}`);
    backend.contactRows.add(`${who.id} ${ben.id}`);
  }
  publish(made, ben, [cat.id]);
  serve(backend);
  const window = await online(ben);
  for (const who of [ana, cat, dee]) {
    await pin(window, ben, who, cardOf(made, who));
  }
  for (const [list, who] of [
    ["blocked", cat],
    ["muted", dee],
  ] as const) {
    const set = { type: "contacts_set", requestId: nextRequest(), list, op: "add", account: who.id } as const;
    expect(await asked(window.device, set, "contacts_result")).toMatchObject({ ok: true });
  }
  return { ...made, home, ben, ana, cat, dee, window };
}

/** `from`'s Sylo puts a request at Ben's, whichever object answers for him. */
function sends(made: World, from: PeerPerson, text: string): Promise<PeerAnswer> {
  const written = from.person.crypto.writeItemBody({ kind: "request", members: { text } });
  const at = Date.now();
  const body = written.ok ? written.body : new Uint8Array();
  return put(made.ben, from.account, from.seal({ to: made.ben.account, card: cardOf(made, made.ben), kind: "request", body, at, exp: at + 7 * DAY }));
}

/** `from`'s Sylo puts a hello at Ben's, which has no words. */
const hello = (made: World, from: PeerPerson): Promise<PeerAnswer> =>
  put(made.ben, from.account, from.seal({ to: made.ben.account, card: cardOf(made, made.ben) }));

/** How often Ben's phone rang for another person's item. */
const alertsOf = ({ backend, ben }: World): number =>
  backend.notified.filter(({ account, body }) => account === ben.id && JSON.stringify(body) === '{"kind":"people"}').length;

const named = (found: readonly Record<string, unknown>[], column: string): string[] =>
  found.map((row) => names.get(b64(new Uint8Array(row[column] as ArrayBuffer))) ?? "?").sort();

/** What the object that answers for Ben knows of the people around him, and whose items it holds. */
async function known({ ben }: World): Promise<Record<"contacts" | "blocked" | "muted" | "items", string[]>> {
  return {
    contacts: named(await rows(ben, "SELECT account FROM peer_contacts WHERE state = 'ok'"), "account"),
    blocked: named(await rows(ben, "SELECT account FROM peer_lists WHERE list = 'blocked' AND gone = 0"), "account"),
    muted: named(await rows(ben, "SELECT account FROM peer_lists WHERE list = 'muted'"), "account"),
    items: named(await rows(ben, "SELECT sender FROM peer_items"), "sender"),
  };
}

/** The window begins the move, and the cloud exports: the statement it began with. */
async function begins({ home, ben, window }: World): Promise<string> {
  const statement = statementOf(home);
  await vi.waitFor(async () => {
    window.device.send({ type: "home_move_begin", statement: statement.text });
    await runDurableObjectAlarm(stubOf(ben.name));
    expect((await window.device.drain()).some((frame) => frame.type === "home_move" && frame.state === "ready")).toBe(true);
  }, WAITS);
  return statement.id;
}

/** The head that names the computer makes the object a relay that holds the tail. */
async function moves({ home, ben }: World): Promise<void> {
  const head = home.homeOn(home.device);
  await vi.waitFor(async () => expect(["taken", "known"]).toContain((await stubOf(ben.name).edgeCancel({ head })).head), WAITS);
  await vi.waitFor(() => holdsTail(ben, true), WAITS);
}

async function commits(made: World): Promise<string> {
  const move = await begins(made);
  await moves(made);
  return move;
}

const holdsTail = (ben: PeerPerson, held: boolean): Promise<void> =>
  runInDurableObject(stubOf(ben.name), (_instance, state) => expect(state.storage.kv.get(TAIL_KEY) !== undefined).toBe(held));

/** One start of Ben's computer: a tunnel to the relay, and the desk of the Sylo on it, which tells its lists as the tunnel opens, as the runtime does. */
interface Computer {
  readonly runtime: Runtime;
  readonly desk: PeersDesk;
  readonly items: PeerItemFrame[];
  /** The requests that came and opened here, by their words. */
  opened(): string[];
  end(): void;
}

async function starts({ home }: World, storage: DurableObjectStorage, keys: SyloKeys): Promise<Computer> {
  // Asked again while the object is still starting again as a relay.
  const runtime = await vi.waitFor(() => openTunnel(home, modes as unknown as EdgeEnv), WAITS);
  await runtime.hello(home, { minor: HOME_SPEC_MINOR });
  await runtime.next("relay_welcome");
  const line = new HomePeerLine({
    send: (frame) => {
      runtime.send(frame);
      return true;
    },
  });
  const items: PeerItemFrame[] = [];
  const host: PeersHost = {
    storage,
    keys,
    backend: undefined,
    route: { notHere: "home" },
    heads: () => async (from) => home.heads.slice(from),
    refusesRoute: () => false,
    now: () => Date.now(),
    log: () => undefined,
    rekey: () => undefined,
    waiting: () => undefined,
    wake: () => undefined,
    tellCards: () => undefined,
    lists: noLists,
    newestSeq: async () => 0,
    owesRecords: () => false,
    sent: () => undefined,
    changed: () => undefined,
    came: () => undefined,
    alert: () => {
      throw new Error("the computer asked for an alert");
    },
    relay: line,
  };
  const desk = new PeersDesk(host);
  const take = async (frame: ToHomeFrame): Promise<void> => {
    if (frame.type === "peer_item") {
      items.push(frame);
      await desk.homeItem(frame);
    } else if (frame.type === "peer_self") {
      desk.homeSelf(frame);
    } else if (frame.type === "peer_card" || frame.type === "peer_put_result") {
      line.answer(frame);
    }
  };
  const pumping = setInterval(() => {
    const waiting = runtime.frames.filter((frame) => frame.type.startsWith("peer_"));
    runtime.frames.splice(0, runtime.frames.length, ...runtime.frames.filter((frame) => !frame.type.startsWith("peer_")));
    for (const frame of waiting) {
      void take(frame);
    }
  }, 20);
  desk.homeLists();
  return {
    runtime,
    desk,
    items,
    opened: () => (desk.cards.page() ?? []).flatMap((frame) => (frame.type === "request_card" && frame.way === "in" ? [frame.text ?? ""] : [])).sort(),
    end: () => {
      clearInterval(pumping);
      runtime.close();
    },
  };
}

/** The computer takes the tail in and says so, and the relay wipes what was the Sylo's. */
async function takesTail({ home, ben }: World, computer: Computer, storage: DurableObjectStorage, keys: SyloKeys, move: string): Promise<void> {
  const tail = await computer.runtime.next("move_tail");
  const parts = await pullTail(computer.runtime);
  const [manifest, activation] = [decodeBase64url(tail.manifest) ?? new Uint8Array(), decodeBase64url(tail.activation ?? "") ?? new Uint8Array()];
  const statement = decodeBase64url(move) ?? new Uint8Array();
  const checked = home.chain.checkHomeManifest({ manifest, activation, purpose: "move", move: statement });
  if (!checked.ok) {
    throw new Error(checked.code);
  }
  const source = new Blobs();
  for (const [index, part] of parts.entries()) {
    await source.put(`pkg-${b64(checked.package)}-${index}`, part);
  }
  const expected = { purpose: "move", move: statement, signer: activation } as const;
  expect(await importPackage({ storage, keys: packageKeys(keys, home), source, manifest, expected })).toMatchObject({ ok: true });
  computer.runtime.send({ type: "move_ack", package: b64(checked.package) });
  await vi.waitFor(() => holdsTail(ben, false), WAITS);
}

/** A device hands the computer the pin it keeps for a contact, as a full device does for each its Sylo's list lacks (the client protocol, rule 1113). */
async function handsPin(made: World, computer: Computer, contact: PeerPerson): Promise<void> {
  const signed = b64(made.ben.pinFor(contact, cardOf(made, contact)));
  const set = { type: "contacts_set", requestId: nextRequest(), list: "contacts", op: "add", account: contact.id, pin: signed } as const;
  expect(await computer.desk.set(set)).toMatchObject({ ok: true });
}

/** A device's release of the `peers` secret to the computer, for what came or for what waits to go. */
async function releases({ home, ben }: World, computer: Computer, keys: SyloKeys, reason?: "send"): Promise<void> {
  for (const frame of [ben.person.session(keys.activationKey), ben.peersIntent(keys.activationKey)]) {
    const [intent, sealed] = [decodeBase64url(frame.intent) ?? new Uint8Array(), decodeBase64url(frame.sealedKeys) ?? new Uint8Array()];
    expect(await keys.openSession(intent, sealed, async () => home.heads)).toMatchObject({ ok: true });
  }
  await computer.desk.keysCame(reason);
}

const settles = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** What the backend serves at `path` comes only once the object made its tail, whole or failed: what waits for it goes on after the storage was read. */
function answersAfterTail({ backend }: World, path: string, whole: boolean): { asked(): boolean } {
  let [asks, tail] = [false, false];
  const handle = backend.handle.bind(backend);
  vi.spyOn(backend, "handle").mockImplementation(async (request) => {
    if (new URL(request.url).pathname === path) {
      asks = true;
      while (!tail) {
        await settles(5);
      }
    }
    return handle(request);
  });
  const { exportPackage } = Sylo.prototype;
  vi.spyOn(Sylo.prototype, "exportPackage").mockImplementation(async function (this: Sylo, input) {
    const exported = await exportPackage.call(this, input);
    tail = true;
    // Time for whatever isn't kept out between the read and the restart.
    await settles(500);
    if (!whole) {
      throw new Error("no tail");
    }
    return exported;
  });
  return { asked: () => asks };
}

/** Ben's device releases the `peers` secret, under a session as fresh as one it sends with it. */
function releasesPeers({ ben, window }: World): void {
  const { id: _id, ...session } = ben.person.session(window.activationKey);
  window.device.send(session);
  window.device.send(ben.peersIntent(window.activationKey));
}

/** A pass that opens waits for Ana's record, and goes on after the storage was read for the computer, and before the object starts again. */
async function passWaits(made: World, whole: boolean): Promise<void> {
  await rows(made.ben, "UPDATE peer_contacts SET asked = NULL");
  const record = answersAfterTail(made, `/v1/people/${made.ana.id}`, whole);
  releasesPeers(made);
  await vi.waitFor(() => expect(record.asked()).toBe(true), WAITS);
}

describe.skipIf(testBuild() === undefined)("a move to the computer, and the people who reach the person", { timeout: 120_000 }, () => {
  it("keeps the contacts, the blocks, the mutes and what waits while the computer starts with none, and hands each on once its pin is there", async () => {
    const made = await world();
    const { home, ben, ana, cat, dee } = made;
    for (const [who, text] of [
      [ana, "Bring the marimba"],
      [cat, "Let me in"],
      [dee, "Feed the cat"],
    ] as const) {
      expect(await sends(made, who, text)).toEqual({ answer: "held" });
    }
    const people = { contacts: ["ana", "cat", "dee"], blocked: ["cat"], muted: ["dee"] };
    expect(await known(made)).toEqual({ ...people, items: ["ana", "dee"] });
    const move = await commits(made);
    publish(made, ben, [cat.id]);
    expect(await sends(made, ana, "Before any tunnel")).toEqual({ answer: "held" });

    await runInDurableObject(modes.SYLO.get(modes.SYLO.idFromName(anyName())), async (_instance, state) => {
      const keys = await keysFor(state.storage, home);
      // The computer holds none of the lists, and says so before it took the tail: nothing the relay held goes, and nothing is handed to be answered `moved`.
      const first = await starts(made, state.storage, keys);
      await settles(800);
      expect(await known(made)).toEqual({ ...people, items: ["ana", "ana", "dee"] });
      expect(await sends(made, ana, "On the first tunnel")).toEqual({ answer: "held" });
      expect(first.items).toEqual([]);
      await takesTail(made, first, state.storage, keys, move);

      // The wipe takes none of it, and the same relay goes on: it answers as before, and the computer's next tunnel opens on it.
      expect(await known(made)).toEqual({ ...people, items: ["ana", "ana", "ana", "dee"] });
      await settles(ALERT_WINDOW_MS + 300);
      const rung = alertsOf(made);
      expect(await sends(made, cat, "Let me in now")).toEqual({ answer: "held" });
      expect(await sends(made, dee, "And the dog")).toEqual({ answer: "held" });
      await settles(ALERT_WINDOW_MS + 300);
      expect(alertsOf(made)).toBe(rung);
      expect(await sends(made, ana, "After the wipe")).toEqual({ answer: "held" });
      await vi.waitFor(() => expect(alertsOf(made)).toBe(rung + 1), WAITS);
      expect(await known(made)).toEqual({ ...people, items: ["ana", "ana", "ana", "ana", "dee", "dee"] });
      first.end();
      const second = await starts(made, state.storage, keys);
      await settles(800);
      expect(second.items).toEqual([]);

      // Ben's phone hands Ana's pin: her four come and open, and Dee's, whose pin the computer has not got, waits on.
      await handsPin(made, second, ana);
      await vi.waitFor(() => expect(second.items).toHaveLength(4), WAITS);
      await releases(made, second, keys);
      await vi.waitFor(async () => expect(await known(made)).toEqual({ ...people, items: ["dee", "dee"] }), WAITS);
      const anas = ["After the wipe", "Before any tunnel", "Bring the marimba", "On the first tunnel"];
      expect(second.opened()).toEqual(anas);
      await handsPin(made, second, dee);
      await vi.waitFor(() => expect(second.items).toHaveLength(6), WAITS);
      await releases(made, second, keys);
      await vi.waitFor(async () => expect(await known(made)).toEqual({ ...people, items: [] }), WAITS);
      expect(second.opened()).toEqual([...anas, "And the dog", "Feed the cat"].sort());
      expect(second.items.some((item) => item.from === cat.id)).toBe(false);

      // From here on the computer's word is the only one: Ana, whom it named and no longer has, goes from the relay at its next start.
      expect(await second.desk.set({ type: "contacts_set", requestId: "r", list: "contacts", op: "remove", account: ana.id })).toMatchObject({ ok: true });
      await vi.waitFor(async () => expect((await known(made)).contacts).toEqual(["cat", "dee"]), WAITS);
      second.end();
    });
    made.window.device.close();
  });

  it("lets a contact go at the relay once a device removes them at the computer, which never held them", async () => {
    const made = await world();
    const { home, ben, ana, cat, window } = made;
    const move = await commits(made);
    window.device.close();
    publish(made, ben, [cat.id]);
    await runInDurableObject(modes.SYLO.get(modes.SYLO.idFromName(anyName())), async (_instance, state) => {
      const keys = await keysFor(state.storage, home);
      const first = await starts(made, state.storage, keys);
      await takesTail(made, first, state.storage, keys, move);
      first.end();
      const second = await starts(made, state.storage, keys);
      expect(second.desk.frame().contacts).toBe(0);
      expect((await known(made)).contacts).toEqual(["ana", "cat", "dee"]);
      const remove = { type: "contacts_set", requestId: nextRequest(), list: "contacts", op: "remove", account: ana.id } as const;
      expect(await second.desk.set(remove)).toMatchObject({ ok: true });
      await vi.waitFor(async () => expect((await known(made)).contacts).toEqual(["cat", "dee"]), WAITS);
      expect(named(await rows(ben, "SELECT account FROM peer_from_cloud WHERE kind = 'contact'"), "account")).toEqual(["cat", "dee"]);
      // Someone no contact any more is nobody the relay rings for, or hands on.
      await settles(ALERT_WINDOW_MS + 300);
      const rung = alertsOf(made);
      await sends(made, ana, "Still there?");
      await settles(ALERT_WINDOW_MS + 300);
      expect(alertsOf(made)).toBe(rung);
      expect(second.items).toEqual([]);
      second.end();
    });
  });

  it("opens nothing once the object hands over: what a pass under way hadn't opened waits at the relay, for the computer", async () => {
    const made = await world();
    const { home, ben, ana, window } = made;
    // A hello writes no record, so nothing but the hand-over stops the pass from opening it; the request's record needs a key of an epoch the head turned.
    expect(await hello(made, ana)).toEqual({ answer: "held" });
    expect(await sends(made, ana, "Bring the marimba")).toEqual({ answer: "held" });
    const move = await begins(made);
    await passWaits(made, true);
    await moves(made);
    publish(made, ben, [made.cat.id]);

    await runInDurableObject(modes.SYLO.get(modes.SYLO.idFromName(anyName())), async (_instance, state) => {
      const keys = await keysFor(state.storage, home);
      const first = await starts(made, state.storage, keys);
      expect((await known(made)).items).toEqual(["ana", "ana"]);
      await takesTail(made, first, state.storage, keys, move);
      first.end();
      const second = await starts(made, state.storage, keys);
      await handsPin(made, second, ana);
      await vi.waitFor(() => expect(second.items).toHaveLength(2), WAITS);
      await releases(made, second, keys);
      await vi.waitFor(async () => expect((await known(made)).items).toEqual([]), WAITS);
      expect(state.storage.sql.exec("SELECT count(*) AS n FROM peer_hellos").one().n).toBe(1);
      expect(second.opened()).toEqual(["Bring the marimba"]);
      second.end();
    });
    window.device.close();
  });

  it("opens again in the cloud after a move that was called off, and after one whose tail failed with a pass under way", async () => {
    const made = await world();
    const { home, ben, ana, window } = made;
    const called = await begins(made);
    window.device.send({ type: "home_move_abort", move: called });
    await window.device.until((frame) => frame.type === "home_move" && frame.state === "aborted");
    expect(await hello(made, ana)).toEqual({ answer: "held" });
    await open(window, ben);
    expect((await known(made)).items).toEqual([]);

    expect(await hello(made, ana)).toEqual({ answer: "held" });
    await begins(made);
    await passWaits(made, false);
    // A relay with no tail, whose storage stays whole, and the cloud's Sylo again once the next head drops the computer.
    for (const to of [home.device, null]) {
      const head = home.homeOn(to);
      await vi.waitFor(async () => expect(["taken", "known"]).toContain((await stubOf(ben.name).edgeCancel({ head })).head), WAITS);
      await vi.waitFor(async () => expect(await rows(ben, "SELECT count(*) AS n FROM chain_heads")).toEqual([{ n: home.heads.length }]), WAITS);
      expect((await known(made)).items).toEqual(["ana"]);
    }
    publish(made, ben, [made.cat.id]);
    const again = await vi.waitFor(() => online(ben), WAITS);
    await open(again, ben);
    await vi.waitFor(async () => expect((await known(made)).items).toEqual([]), WAITS);
    again.device.close();
    window.device.close();
  });

  it("sends nothing once the tail is read: a request that waited goes once, from the computer, and one being kept just then goes to nobody", async () => {
    const outboxes = new Set<PeersOutbox>();
    const { run } = PeersOutbox.prototype;
    vi.spyOn(PeersOutbox.prototype, "run").mockImplementation(function (this: PeersOutbox) {
      outboxes.add(this);
      return run.call(this);
    });
    const made = await world();
    const { home, ben, ana } = made;
    const [outbox] = outboxes;
    expect(outboxes.size).toBe(1);
    const other = await online(ana);
    await pin(other, ana, ben, cardOf(made, ben));
    // Ben's own object keeps a request to Ana and seals it, and her Sylo says later.
    vi.spyOn(Sylo.prototype, "peerPut").mockResolvedValueOnce({ answer: "busy" });
    const keeps = (text: string) => runInDurableObject(stubOf(ben.name), () => outbox?.keep({ kind: "request", to: ana.account, text, after: 0 }));
    expect(await keeps("Water the plants")).toMatchObject({ ok: true });
    releasesPeers(made);
    await vi.waitFor(async () => expect(await rows(ben, "SELECT step FROM peer_waits")).toHaveLength(1), WAITS);
    const [waiting] = await rows(ben, "SELECT id FROM peer_outbox WHERE envelope IS NOT NULL");
    const move = await begins(made);

    // Its wait is over, and the pass that would send it now, and a turn's second request, both wait for the account's standing.
    await runInDurableObject(stubOf(ben.name), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM peer_waits");
      const self = state.storage.kv.get<{ readonly at: number }>("peers.self");
      state.storage.kv.put("peers.self", { ...self, at: Date.now() - 11 * 60_000 });
    });
    const standing = answersAfterTail(made, "/v1/people/self", true);
    await runInDurableObject(stubOf(ben.name), () => {
      void outbox?.run();
    });
    const late = keeps("Feed the fish").catch(() => undefined);
    await vi.waitFor(() => expect(standing.asked()).toBe(true), WAITS);
    await moves(made);
    await late;
    publish(made, ben, [made.cat.id]);
    await settles(500);
    expect(await rows(ana, "SELECT id FROM peer_items")).toEqual([]);

    await runInDurableObject(modes.SYLO.get(modes.SYLO.idFromName(anyName())), async (_instance, state) => {
      const keys = await keysFor(state.storage, home);
      const first = await starts(made, state.storage, keys);
      await takesTail(made, first, state.storage, keys, move);
      first.end();
      const second = await starts(made, state.storage, keys);
      await handsPin(made, second, ana);
      await releases(made, second, keys, "send");
      await vi.waitFor(async () => expect(await rows(ana, "SELECT id FROM peer_items")).toEqual([{ id: waiting?.id }]), WAITS);
      second.end();
    });
    other.device.close();
    made.window.device.close();
  });

  it("sends what the person's Sylo still had to send once, from the computer, and leaves none of it at the relay", async () => {
    const made = await world();
    const { home, ben, ana } = made;
    const other = await online(ana);
    await pin(other, ana, ben, cardOf(made, ben));
    // A desk beside Ben's object keeps his request to Ana on the same storage, and is told `busy`: it waits a minute, and the move comes first.
    await runInDurableObject(stubOf(ben.name), async (_instance, state) => {
      const keys = await keysFor(state.storage, home);
      const desk = new PeersDesk({
        storage: state.storage,
        keys,
        backend: {
          peopleSelf: async () => ({ ok: true, body: { blocks: [], restricted: false, terms_ok: true, card: b64(cardOf(made, ben)) } }),
          person: async () => ({
            ok: true,
            body: { account: ana.id, first: b64(ana.line[0] as Uint8Array), line: ana.line.map(b64), card: b64(cardOf(made, ana)), at: 1 },
          }),
        },
        route: { put: async () => ({ answer: "busy" }) },
        heads: () => async (from) => home.heads.slice(from),
        refusesRoute: () => false,
        now: () => Date.now(),
        log: () => undefined,
        rekey: () => undefined,
        waiting: () => undefined,
        wake: () => undefined,
        tellCards: () => undefined,
        lists: noLists,
        newestSeq: async () => 0,
        owesRecords: () => false,
        sent: () => undefined,
        changed: () => undefined,
        came: () => undefined,
        alert: () => undefined,
      });
      expect(await desk.outbox.keep({ kind: "request", to: ana.account, text: "Water the plants", after: 0 })).toMatchObject({ ok: true });
      const release = ben.peersIntent(keys.activationKey);
      await keys.openSession(decodeBase64url(release.intent) as Uint8Array, decodeBase64url(release.sealedKeys) as Uint8Array, async () => home.heads);
      await desk.keysCame("send");
    });
    const [waiting] = await rows(ben, "SELECT id, put FROM peer_outbox WHERE envelope IS NOT NULL");
    expect(waiting?.put).toBe(1);
    const move = await commits(made);
    publish(made, ben, [made.cat.id]);

    await runInDurableObject(modes.SYLO.get(modes.SYLO.idFromName(anyName())), async (_instance, state) => {
      const keys = await keysFor(state.storage, home);
      const first = await starts(made, state.storage, keys);
      await takesTail(made, first, state.storage, keys, move);
      first.end();
      // Neither the row, nor the record it is made again from, stays at the relay: what waited is the computer's to send.
      for (const table of ["peer_outbox", "peer_waits", "peer_cards", "people_items"]) {
        expect(await rows(ben, `SELECT * FROM ${table}`), table).toEqual([]);
      }
      const second = await starts(made, state.storage, keys);
      await handsPin(made, second, ana);
      await releases(made, second, keys, "send");
      await vi.waitFor(async () => expect(await rows(ana, "SELECT id FROM peer_items")).toEqual([{ id: waiting?.id }]), WAITS);
      await runDurableObjectAlarm(stubOf(ben.name));
      expect(await rows(ana, "SELECT id FROM peer_seen")).toHaveLength(1);
      second.end();
    });
    other.device.close();
    made.window.device.close();
  });
});
