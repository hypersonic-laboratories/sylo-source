// A browser's chats (the chats spec, rule 55), over the real engine (core/chats/web-chats.ts) and the real crypto core's checks, with its keys in a stand-in
// key page that holds the talk secret `t` and answers the chat ops of client protocol rule 1176 over `postMessage` (core/chats/test-key-page.ts), through the
// app's own client of the frame (./key-frame.ts).
// What is held of the chats lies in the app origin's IndexedDB as the key page sealed it. Nothing of `t` reaches the app's page: no message that crosses
// either way carries it, and neither does what the page keeps, shows or holds.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { startWebShelvesForTests } from "../../core/cache/shelf.ts";
import { type FakeIdb, fakeIdb } from "../../core/cache/test-idb.ts";
import { wipeChats } from "../../core/chats/chat-shelf.ts";
import { chatsHere, createChats, membersAlone, type OwnChats } from "../../core/chats/chats.ts";
import type { ChatRow, GroupAlerts, Groups, OneGroup } from "../../core/chats/face.ts";
import { TalkSecrets } from "../../core/chats/talk-secrets.ts";
import { GroupPhone, GroupServer, groupTalkOf, Person } from "../../core/chats/test-group.ts";
import { StandInKeyPage } from "../../core/chats/test-key-page.ts";
import { chainOf, Phone, Presence } from "../../core/chats/test-phone.ts";
import { ChatServer, EDGE, talkOf } from "../../core/chats/test-server.ts";
import { MemoryShelf } from "../../core/chats/test-store.ts";
import { b64u } from "../../core/chats/test-world.ts";
import { keyPageOf, type WebChain, webChatsSource } from "../../core/chats/web-chats.ts";
import type { ChatsSource, PhoneChats } from "../../core/device/phone-chats.ts";
import { noPhoneCore, phoneCore } from "../../core/device/test-core.ts";
import { Mismatched } from "../../core/people/mismatched.ts";
import { PinFollows } from "../../core/people/pin-follows.ts";
import { KeyFrameClient } from "./key-frame.ts";

// The key page is another project (apps/keys), so its reader is loaded by path at run time, as features/web-device/protocol-conformance.test.ts loads it.
type Reader = (
  message: { readonly origin: string; readonly source: unknown; readonly data: unknown },
  expected: { readonly origin: string; readonly source: unknown },
) => unknown;
const READER = new URL("../../../../keys/src/page/protocol.ts", import.meta.url).href;

/** The requests the app posted that the key page's own reader refuses or ignores: none, where every member the engine sent is one the page reads. */
async function unread(page: StandInKeyPage): Promise<readonly string[]> {
  const { readRequest } = (await import(/* @vite-ignore */ READER)) as { readRequest: Reader };
  const app = { name: "the app's window" };
  return page.traffic
    .map((text) => JSON.parse(text) as unknown)
    .filter((data) => typeof data === "object" && data !== null && "op" in data)
    .filter((data) => {
      const read = readRequest({ origin: "https://app.sylo.im", source: app, data }, { origin: "https://app.sylo.im", source: app });
      return typeof read !== "object" || read === null || "refused" in read;
    })
    .map((data) => JSON.stringify(data).slice(0, 300));
}

const short = (rows: readonly ChatRow[] | undefined): readonly string[] => (rows ?? []).map((row) => (row.is === "words" ? row.words : `(${row.is})`));

/** Whether `bytes` holds `t` anywhere in it. */
function holds(bytes: Uint8Array, t: Uint8Array): boolean {
  for (let from = 0; from + t.length <= bytes.length; from += 1) {
    if (t.every((byte, n) => bytes[from + n] === byte)) {
      return true;
    }
  }
  return false;
}

/** The crypto core's own module, which holds no key of the person's and is no part of what the chats hold: not walked. */
const NOT_WALKED = new WeakSet<object>();

/** Every value reachable from `root` by its own members (what a script on the app's page could reach of it), with no cycle walked twice. */
function reachable(root: unknown, seen = new Set<unknown>()): unknown[] {
  if (typeof root !== "object" || root === null || seen.has(root) || NOT_WALKED.has(root)) {
    return [];
  }
  seen.add(root);
  const values = root instanceof Map ? [...root.values(), ...root.keys()] : root instanceof Set ? [...root] : Object.values(root);
  return [root, ...values.flatMap((value) => reachable(value, seen))];
}

/** Whether `t`, as bytes or as base64url, lies in any of `values`. */
function anyHolds(values: readonly unknown[], t: Uint8Array): boolean {
  const text = b64u(t);
  return values.some((value) => (value instanceof Uint8Array ? holds(value, t) : typeof value === "string" && value.includes(text)));
}

describe.skipIf(noPhoneCore)("a browser's chats, its keys in its key page", async () => {
  const core = noPhoneCore ? undefined : await phoneCore();
  if (core === undefined) {
    return;
  }
  NOT_WALKED.add(core);
  const ends: (() => void)[] = [];
  let idb: FakeIdb;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 24, 12, 0, 0));
    // the app's page in a browser: it has a document, and no desktop window around it
    vi.stubGlobal("document", {});
    // each test is a page of its own: none holds the store's lock from the one before (the Web Locks API, which Node has too)
    vi.stubGlobal("navigator", {});
    idb = fakeIdb();
    startWebShelvesForTests(() => idb);
  });
  afterEach(() => {
    for (const end of ends.splice(0)) {
      end();
    }
    wipeChats();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const pass = async (ms = 0): Promise<void> => {
    for (let turn = 0; turn < 40; turn += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    if (ms > 0) {
      await vi.advanceTimersByTimeAsync(ms);
      await pass();
    }
  };

  /** The account's chain as the browser verified it: what it bears out of the person's line, and their card's keys. */
  const chainFor = (person: Person, talk: { readonly keys: ReturnType<typeof talkOf>["keys"] }): WebChain => ({
    ...chainOf(person),
    head: "the head the login's pin verified",
    checkOwnCard: (card) => (b64u(card) === b64u(person.card.bytes) ? talk.keys : undefined),
    livesAtHome: () => false,
  });

  /** The browser's source, over the app's own client of the key page's frame. */
  const sourceOf = async (page: StandInKeyPage, people: { readonly me: Person; readonly other: Person }): Promise<ChatsSource> => {
    const client = new KeyFrameClient({ origin: page.origin, hub: page.hub });
    client.attach(page.frame);
    await client.status();
    const { me, other } = people;
    const talk = talkOf(core, me);
    const source = webChatsSource({
      keyPage: keyPageOf(client),
      account: async () => me.account,
      core: async () => core,
      chain: async () => chainFor(me, talk),
      line: async (account) => (b64u(account) === b64u(me.account) ? me : other).line.map(({ bytes }) => bytes),
      talkCard: async (account) => (b64u(account) === b64u(me.account) ? me : other).card.bytes,
      edgeOrigin: EDGE,
    });
    if (source === undefined) {
      throw new Error("no source for a paired browser");
    }
    return source;
  };

  const browser = async (server: ChatServer, page = new StandInKeyPage(server.world.me, [talkOf(core, server.world.me)])) => {
    const source = await sourceOf(page, server.world);
    const chats = createChats({
      ...source,
      fetch: server.fetch,
      open: server.open,
      presence: new Presence(),
      follow: new PinFollows().follow,
      mismatched: new Mismatched(),
    });
    const end = chats.start();
    ends.push(end);
    await pass();
    return { chats, end, page, source };
  };

  const shown = async (chats: OwnChats, server: ChatServer) => {
    chats.watch();
    const chat = chats.open(b64u(server.world.pair.other));
    if (chat === undefined) {
      throw new Error("no chat");
    }
    await pass();
    return chat;
  };

  /** Everything the store holds on disk, as whoever has the browser's profile would read it. */
  const onDisk = (): unknown[] => idb.values("sylo-chats");

  test("reads and writes a direct chat with the key page's ops alone, keeps it sealed in the app origin's IndexedDB, and never holds `t`", async () => {
    const server = new ChatServer(core);
    const { me, other } = server.world;
    server.say(other, "Are you coming on Friday?");
    const { chats, end, page } = await browser(server);
    const chat = await shown(chats, server);
    await vi.waitFor(() => expect(short(chat.view.rows)).toEqual(["Are you coming on Friday?"]));
    expect(chat.view.writing).toEqual({ may: true });
    expect(chat.send("Yes, at eight")).toBe(true);
    await pass(1000);
    expect(short(chat.view.rows)).toEqual(["Are you coming on Friday?", "Yes, at eight"]);
    expect(server.posted.filter(({ route }) => route.includes("messages"))).toHaveLength(1);
    // every step that took a key went to the key page: its numbers, the opens, the makes, the store's seal, and the proofs for the own object's routes
    expect(new Set(page.ops)).toEqual(new Set(["status", "talk_numbers", "talk_open", "talk_make", "chats_seal", "chat_proof"]));
    expect(page.proofs.every((each) => each.includes(`/chats/${b64u(me.account)}/`))).toBe(true);
    expect(page.proofs.some((each) => each.startsWith("POST ") && each.endsWith("/pass"))).toBe(true);
    end();

    // what lies on disk is the key page's envelopes alone: no word, and nothing of `t`
    await pass();
    const disk = onDisk();
    expect(disk.length).toBeGreaterThan(2);
    const asText = disk.map((value) => (value instanceof Uint8Array ? new TextDecoder("latin1").decode(value) : String(value))).join("\n");
    expect(asText).not.toMatch(/Friday|eight/);
    expect(asText).toContain("sealed under vault");

    // the page loads again: the store is read from IndexedDB and opened by the key page, before anybody answers
    startWebShelvesForTests(() => idb);
    server.answer = () => Response.error();
    const again = await browser(server, page);
    expect(page.ops).toContain("chats_open");
    expect(again.chats.view.shown[0]?.last).toEqual({ as: "words", mine: true, words: "Yes, at eight" });
    const kept = await shown(again.chats, server);
    expect(short(kept.view.rows)).toEqual(["Are you coming on Friday?", "Yes, at eight"]);

    // `t` never crossed, either way, and is nowhere the app's page holds anything
    const t = me.card.talk;
    expect(t.length).toBeGreaterThan(0);
    expect(page.traffic.length).toBeGreaterThan(10);
    expect(page.traffic.filter((message) => message.includes(b64u(t)))).toEqual([]);
    expect(anyHolds(disk, t)).toBe(false);
    // (the page that loaded again is the one whose client the key page answers now)
    const { source } = again;
    const phone = (await source.phone()) as PhoneChats;
    const records = await source.talkRecords();
    const handles = await Promise.all(records.map((record) => phone.openTalk(record)));
    const views = [chats.view, chat.view, again.chats.view, kept.view];
    expect(anyHolds(reachable([phone, records, handles, views, source]), t)).toBe(false);
    expect(JSON.stringify(views)).not.toContain(b64u(t));
    // the stand-in itself does hold it, so a leak would be seen
    expect(anyHolds(reachable(page.person), t)).toBe(true);
    // and every request the engine made is one the key page's own reader takes, member for member, as a make off its closed list isn't
    expect(await unread(page)).toEqual([]);
    const off = new StandInKeyPage(me, []);
    off.traffic.push(JSON.stringify({ v: 1, id: "r1", op: "talk_make", card: b64u(me.card.bytes), make: { kind: "own_entry", chat: server.world.pair.chat } }));
    expect(await unread(off)).toHaveLength(1);
  });

  test("drops what it opened when the key page locks, and opens it again at the unlock", async () => {
    const server = new ChatServer(core);
    server.say(server.world.other, "Are you coming on Friday?");
    const { chats, page } = await browser(server);
    const chat = await shown(chats, server);
    await vi.waitFor(() => expect(short(chat.view.rows)).toEqual(["Are you coming on Friday?"]));
    page.goes("locked");
    await pass();
    expect(chats.view).toMatchObject({ stand: "shut", shown: [] });
    expect(chat.view.rows).toEqual([]);
    // nothing is asked of a locked page but its state
    const asked = page.ops.length;
    await pass(60_000);
    expect(page.ops.slice(asked).filter((op) => op !== "status")).toEqual([]);
    page.goes("unlocked");
    await pass(1000);
    expect(chats.view.stand).toBe("open");
    expect(short(chat.view.rows)).toEqual(["Are you coming on Friday?"]);
  });

  test("starts no chat: a send where the log has no entry of the person's keeps nothing, and asks the key page to make nothing", async () => {
    const server = ChatServer.empty(core);
    const { chats, page } = await browser(server);
    expect(chats.isBrowser).toBe(true);
    const chat = await shown(chats, server);
    expect(chat.send("Hi")).toBe(false);
    await pass(1000);
    expect(page.ops).not.toContain("talk_make");
    expect(server.posted).toEqual([]);
    // the screen says so where the box was: the chat is begun on the person's phone or computer (rule 55.4)
    expect(chat.view.writing).toEqual({ may: false, why: "elsewhere" });
  });

  test("asks the key page for no own card entry, no chat's first entries, no group and no member entry, and seals no alert keys", async () => {
    const server = new ChatServer(core);
    const { me } = server.world;
    const page = new StandInKeyPage(me, [groupTalkOf(core, me)]);
    const source = await sourceOf(page, server.world);
    const phone = (await source.phone()) as PhoneChats;
    const [record] = await source.talkRecords();
    const talk = record === undefined ? undefined : await phone.openTalk(record);
    if (talk?.group === undefined) {
      throw new Error("no group calls on a core that knows groups");
    }
    const newest = me.card.bytes;
    const { chat } = server.world.pair;
    const place = { n: 1, id: new Uint8Array(32) };
    const cut = { seq: 0, run: new Uint8Array(32) };
    const unsupported = { ok: false, code: "unsupported" };
    expect(await talk.makeCardEntries({ newest, chat, log: place, brings: null, line: [], cut, at: 1 })).toEqual(unsupported);
    expect(await talk.makeCardEntries({ newest, chat, log: place, brings: newest, line: [], cut, other: new Uint8Array(32), at: 1 })).toEqual(unsupported);
    expect(await talk.group.makeGroup({ newest, chat: "g.AAAAAAAAAAAAAAAAAAAAAA", line: [], name: "Book club", me: "Ana", at: 1 })).toEqual(unsupported);
    for (const kind of ["invite", "join", "decline", "leave", "remove", "admin", "rename", "name"] as const) {
      expect(await talk.group.makeMemberEntry({ newest, chat: "g.AAAAAAAAAAAAAAAAAAAAAA", log: place, kind, of: me.account, at: 1 }), kind).toEqual(
        unsupported,
      );
    }
    expect(await talk.sealAlertKeys({ newest, alertPk: new Uint8Array(65), people: [] })).toEqual(unsupported);
    expect(page.ops).not.toContain("talk_make");
  });

  test("reads and writes in a group the person is a member of, with the key page's ops alone", async () => {
    const [ana, ben] = [new Person(core, "Ana"), new Person(core, "Ben")];
    const server = new GroupServer(core);
    const phones: GroupPhone[] = [];
    const phoneOf = (person: Person, contacts: readonly Person[], options?: ConstructorParameters<typeof GroupPhone>[5]): GroupPhone => {
      const phone = new GroupPhone(core, server, person, contacts, new MemoryShelf(), options);
      phones.push(phone);
      return phone;
    };
    const wordsOn = (phone: GroupPhone): readonly string[] =>
      phone.group.view.lines.map((line) => (line.shown.as === "words" ? line.shown.words : `(${line.shown.as})`));
    try {
      const anas = phoneOf(ana, [ben]);
      anas.group.act({ kind: "make", name: "Book club", me: "Ana" });
      anas.group.start();
      await pass(1000);
      anas.group.act({ kind: "invite", account: ben.account });
      await pass(1000);
      const bens = phoneOf(ben, [ana]);
      bens.group.start();
      await pass(1000);
      bens.group.act({ kind: "join", me: "Benji" });
      await pass(1000);
      bens.group.send("Chapter three by Friday?");
      await pass(1000);

      // Ana's browser: her talk secret in its key page alone
      const page = new StandInKeyPage(ana, [groupTalkOf(core, ana)]);
      const source = await sourceOf(page, { me: ana, other: ben });
      const phone = (await source.phone()) as PhoneChats;
      const secrets = new TalkSecrets({ records: () => source.talkRecords(), openTalk: (record) => phone.openTalk(record) });
      const browserGroup = phoneOf(ana, [ben], { secrets });
      browserGroup.group.start();
      await pass(1000);
      expect(wordsOn(browserGroup)).toEqual(["Chapter three by Friday?"]);
      expect(browserGroup.group.send("Yes, and four")).toBe(true);
      await pass(1000);
      bens.group.run();
      await pass(1000);
      expect(wordsOn(bens)).toEqual(["Chapter three by Friday?", "Yes, and four"]);
      expect(new Set(page.ops)).toEqual(new Set(["status", "talk_numbers", "talk_open", "talk_make"]));
      expect(await unread(page)).toEqual([]);
      expect(page.traffic.filter((message) => message.includes(b64u(ana.card.talk)))).toEqual([]);
      expect(anyHolds(reachable([phone, browserGroup.group.view, browserGroup.shelf.values]), ana.card.talk)).toBe(false);
    } finally {
      for (const phone of phones) {
        phone.group.close();
      }
    }
  });

  test("are none for a plain tab, whose key page holds no device, nor behind a switch that is off, nor from a source that would start chats", async () => {
    const server = new ChatServer(core);
    const page = new StandInKeyPage(server.world.me, [talkOf(core, server.world.me)]);
    const paired = await sourceOf(page, server.world);
    const rest = { fetch: server.fetch, open: server.open, presence: new Presence(), follow: new PinFollows().follow, mismatched: new Mismatched() };
    const here = (web: boolean, source: () => ChatsSource | undefined) => chatsHere({ ...rest, enabled: true, desktop: true, web, place: "web", source });
    expect(here(true, () => paired)?.isBrowser).toBe(true);
    expect(here(false, () => paired)).toBeUndefined();
    // a phone's source in a browser: it would start chats, and its keys don't lock in a key page
    const { keys: _keys, startsChats: _starts, ...phoneLike } = paired;
    expect(here(true, () => phoneLike)).toBeUndefined();
    // the same source on a phone: chats that are no browser's, which start chats as before
    expect(chatsHere({ ...rest, enabled: true, desktop: false, place: "phone", source: () => phoneLike })?.isBrowser).toBe(false);
    // a tab whose key page was never set up, or whose state isn't known yet
    for (const state of ["empty", "joining", undefined] as const) {
      const plain = webChatsSource({
        keyPage: { state, onState: () => () => undefined, device: async () => undefined, chats: async () => ({ ok: false, code: "no_chats" }) },
        account: async () => server.world.me.account,
        core: async () => core,
        chain: async () => undefined,
        line: async () => undefined,
        talkCard: async () => undefined,
        edgeOrigin: EDGE,
      });
      expect(plain, String(state)).toBeUndefined();
      expect(
        here(true, () => plain),
        String(state),
      ).toBeUndefined();
    }
    // nor in a phone's or the window's place, whatever the browser's switch says
    expect(chatsHere({ ...rest, enabled: true, desktop: false, web: true, place: "desktop", source: () => paired })).toBeUndefined();
  });

  test.for(["bad_request", "unsupported"])(
    "give no part in chats just now, and wipe nothing, when an older or rolled-back key page answers %s",
    async (code) => {
      const server = new ChatServer(core);
      server.say(server.world.other, "Hi");
      const { chats, page, end } = await browser(server);
      const chat = await shown(chats, server);
      expect(chat.send("Still there?")).toBe(true);
      end();
      await pass();
      const kept = onDisk().length;
      expect(kept).toBeGreaterThan(0);
      page.holds = false;
      page.refusal = code;
      const older = await browser(server, page);
      expect(older.chats.view.stand).toBe("update");
      await pass();
      expect(onDisk()).toHaveLength(kept);
      // the page is put back: what waited is there
      page.holds = true;
      older.end();
      startWebShelvesForTests(() => idb);
      server.answer = () => Response.error();
      const again = await browser(server, page);
      expect(again.chats.view.unsent).toBe(1);
    },
  );

  test("matches a batch's answers to its opens by place, and takes none that is of another message than the one asked", async () => {
    const server = new ChatServer(core);
    const { me, other, pair } = server.world;
    const page = new StandInKeyPage(me, [talkOf(core, me)]);
    const source = await sourceOf(page, server.world);
    const phone = (await source.phone()) as PhoneChats;
    const [record] = await source.talkRecords();
    const talk = record === undefined ? undefined : await phone.openTalk(record);
    if (talk === undefined) {
      throw new Error("no talk handle");
    }
    const ids = ["one", "two", "three", "four"].map((name) => new TextEncoder().encode(`message ${name}`.padEnd(16, ".")));
    const wire = (id: Uint8Array, words: string) => ({
      ...{ chat: pair.chat, epoch: 1, from: b64u(other.account), card: { rotations: 0, n: 1 }, id: b64u(id), count: 1, prev: b64u(new Uint8Array(32)) },
      ...{ words, seen: { seq: 0, run: b64u(new Uint8Array(32)) }, log: { n: 2, id: b64u(new Uint8Array(32)) }, at: 1 },
    });
    // a page that answers the batch with a typed array in the second place, and the fourth's words in the third's place
    const answered = [
      { ok: true, kind: "message", message: wire(ids[0] as Uint8Array, "One"), signed: "", hash: "" },
      new Uint8Array(8),
      { ok: true, kind: "message", message: wire(ids[3] as Uint8Array, "Four"), signed: "", hash: "" },
      { ok: true, kind: "message", message: wire(ids[3] as Uint8Array, "Four"), signed: "", hash: "" },
    ];
    page.answerOpens = () => answered;
    const asks = ids.map((id) => talk.openMessage({ chat: pair.chat, epoch: 1, from: other.account, id, envelope: new Uint8Array(4), card: other.card.bytes }));
    const [one, two, three, four] = await Promise.all(asks);
    expect(page.ops.filter((op) => op === "talk_open")).toHaveLength(1);
    expect(one?.ok === true ? one.message.words : one).toBe("One");
    expect(two?.ok).toBe(false);
    expect(three?.ok).toBe(false);
    expect(four?.ok === true ? four.message.words : four).toBe("Four");
  });

  test("give no part in chats when the key page has none for this device, and wipe the store then", async () => {
    const server = new ChatServer(core);
    server.say(server.world.other, "Hi");
    const { chats, page, end } = await browser(server);
    await shown(chats, server);
    end();
    await pass();
    expect(onDisk().length).toBeGreaterThan(0);
    page.holds = false;
    const taken = await browser(server, page);
    expect(taken.chats.view.stand).toBe("update");
    await pass();
    expect(onDisk()).toEqual([]);
  });

  // Older builds beside a browser with chats (multiplayer phase 3, PR 15k). A phone of a build before chats, or of the release before browsers' chats, gives a
  // browser no chats at its pairing (core/people/talk-wraps.ts posts its wraps only in a build with chats and a core that wraps them): its key page holds none.
  test("paired by a phone of a build that gives browsers no chats (older, or the release before them): it asks the edge nothing, keeps nothing and starts nothing", async () => {
    const server = new ChatServer(core);
    server.say(server.world.other, "Hi");
    const page = new StandInKeyPage(server.world.me, [talkOf(core, server.world.me)]);
    page.holds = false;
    const { chats } = await browser(server, page);
    chats.watch();
    const chat = chats.open(b64u(server.world.pair.other));
    await pass(60_000);
    // no part in chats, said once (rule 55.5): no pass, list or socket asked of the chats' edge, and no key page op past its numbers
    expect(chats.view.stand).toBe("update");
    expect([server.asked, server.tried, server.sockets.length]).toEqual([[], [], 0]);
    expect(new Set(page.ops)).toEqual(new Set(["status", "talk_numbers"]));
    expect(chat?.send("Hello") ?? false).toBe(false);
    await pass(1000);
    expect([server.posted, onDisk()]).toEqual([[], []]);
  });

  test("beside a phone of the release before browsers' chats, in one account: each reads the other's words, a removal shows on both, and the read marks are the account's", async () => {
    const server = new ChatServer(core);
    // the phone and the browser each hold the chat open, by a pass of its own
    server.devices = "several";
    const { other } = server.world;
    server.say(other, "Are you coming on Friday?");
    // the person's phone, with the chat engine as that release has it in every part a browser meets: the same objects, frames and rows
    const handset = new Phone(core, server);
    ends.push(() => handset.chat.stop());
    handset.chat.start();
    await pass();
    expect(handset.shown).toEqual(["Are you coming on Friday?"]);
    const { chats } = await browser(server);
    const chat = await shown(chats, server);
    await vi.waitFor(() => expect(short(chat.view.rows)).toEqual(["Are you coming on Friday?"]));

    // the phone writes, and the browser shows it as the person's own; the browser writes, and the phone shows it
    handset.chat.send("Yes");
    await pass(1000);
    expect(short(chat.view.rows)).toEqual(["Are you coming on Friday?", "Yes"]);
    expect(chat.view.rows.at(-1)).toMatchObject({ mine: true });
    expect(chat.send("At eight")).toBe(true);
    await pass(1000);
    expect(handset.shown).toEqual(["Are you coming on Friday?", "Yes", "At eight"]);

    // the phone takes its message back: the browser shows it taken back, and the browser's own goes the same way for the phone
    const yes = handset.chat.view.line(2);
    handset.chat.remove(yes?.id ?? new Uint8Array());
    await pass(1000);
    expect(short(chat.view.rows)).toEqual(["Are you coming on Friday?", "(removed)", "At eight"]);
    const eight = chat.view.rows.at(-1);
    chat.remove(eight?.key ?? "");
    await pass(1000);
    expect(handset.shown).toEqual(["Are you coming on Friday?", "(removed)", "(removed)"]);

    // the other person writes; the phone reads it (its own object's row), and the browser's list has nothing unread
    server.say(other, "See you");
    await pass(1000);
    await vi.waitFor(() => expect(chats.view.shown[0]?.unread).toBe(2));
    server.changes({ read: server.row.newest?.seq ?? 0 });
    await pass(1000);
    expect(chats.view.shown[0]).toMatchObject({ unread: 0 });
  });
});

describe("a browser's groups", () => {
  const groups = (): { readonly inner: Groups; readonly called: string[]; readonly one: OneGroup } => {
    const called: string[] = [];
    const note =
      <T>(name: string, value: T) =>
      (..._: unknown[]): T => {
        called.push(name);
        return value;
      };
    const one: OneGroup = {
      view: {} as OneGroup["view"],
      subscribe: note("subscribe", () => undefined),
      send: note("send", true),
      remove: note("remove", true),
      retry: note("retry", undefined),
      reported: note("reported", undefined),
      invite: note("invite", true),
      takeOut: note("takeOut", true),
      makeAdmin: note("makeAdmin", true),
      rename: note("rename", true),
      setOwnName: note("setOwnName", true),
      leave: note("leave", true),
      dismiss: note("dismiss", undefined),
      read: note("read", undefined),
      close: note("close", undefined),
    };
    const inner: Groups = {
      view: {
        groups: [
          { chat: "g.AAAAAAAAAAAAAAAAAAAAAA", state: "member", at: 0, unread: 0, alerts: "all", hidden: false },
          { chat: "g.BBBBBBBBBBBBBBBBBBBBBB", state: "left", at: 0, unread: 0, alerts: "all", hidden: false },
        ],
        invites: [],
        isRead: true,
      },
      subscribe: note("subscribe", () => undefined),
      watch: note("watch", () => undefined),
      make: note("make", "g.made"),
      open: note("open", one),
      join: note("join", true),
      decline: note("decline", true),
      setAlerts: note("setAlerts", Promise.resolve(true)),
      setHidden: note("setHidden", Promise.resolve(true)),
      handOn: note("handOn", Promise.resolve({ unreached: [] })),
      refreshPeople: note("refreshPeople", Promise.resolve()),
    };
    return { inner, called, one };
  };

  test("make none, join none, decline none, and take no step of membership in a group the person is in, which they read and write", async () => {
    const { inner, called } = groups();
    const fenced = membersAlone(inner);
    expect(fenced.make("Book club", "Ana", [])).toBeUndefined();
    expect(fenced.join("g.AAAAAAAAAAAAAAAAAAAAAA", "Ana")).toBe(false);
    expect(fenced.decline("g.AAAAAAAAAAAAAAAAAAAAAA")).toBe(false);
    const group = fenced.open("g.AAAAAAAAAAAAAAAAAAAAAA");
    expect(group).toBeDefined();
    const account = "QmVu";
    expect([
      group?.invite(account),
      group?.takeOut(account),
      group?.makeAdmin(account),
      group?.rename("Books"),
      group?.setOwnName("Annie"),
      group?.leave(),
    ]).toEqual([false, false, false, false, false, false]);
    expect(group?.send("Hello")).toBe(true);
    expect(await fenced.setAlerts("g.AAAAAAAAAAAAAAAAAAAAAA", "mentions" satisfies GroupAlerts)).toBe(true);
    // handing a group on before a deletion makes an admin entry: none is asked, and none is named, as nothing was tried (the deletion screen says the phone
    // hands them on instead)
    expect(await fenced.handOn()).toEqual({ unreached: [] });
    expect(called).toEqual(["open", "send", "setAlerts"]);
  });
});
