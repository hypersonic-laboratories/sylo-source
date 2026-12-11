// The chat kept on the web and in the desktop window (core/cache/idb-shelf.ts): the same sealed cache and kept chat as the phone's, on IndexedDB.
// A cold start draws the kept rows before any connection; erasing a thread, signing out or another account leaves nothing of them on disk; the
// disk holds nothing readable without the device's keys; the chat keeps at most 60 rows of the main thread and 20 of each side thread.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeCache, isCacheOpen, openCache, prepareShelf, startPageForTests, WRITE_AFTER_MS, writeCached } from "../cache/cache.ts";
import { deviceCacheSealer } from "../cache/device-sealer.ts";
import { loadIdbShelf } from "../cache/idb-shelf.ts";
import type { CacheSealer } from "../cache/sealed-cache.ts";
import { type FakeIdb, fakeIdb } from "../cache/test-idb.ts";
import { AppDevice } from "../device/app-device.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { memoryStore } from "../platform/device-store.ts";
import type { SocketLike } from "./connection.ts";
import { KEEP_MAIN } from "./kept-chat.ts";
import { ChatStore } from "./store.ts";
import { keepChat, readKeptChat } from "./use-chat.ts";

// biome-ignore-start lint/style/useNamingConvention: the modules' own names
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "web" } }));
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
// biome-ignore-end lint/style/useNamingConvention: the modules' own names
vi.mock("../diagnostics/start.ts", () => ({ chatObserver: undefined }));

const AT = Date.UTC(2026, 10, 6, 9, 0, 0);
const SHELF = "sylo-cache";
const KEEP_SIDE = 20;

// What the disk must never hold in the clear. Each is 12 characters or more and not a word of base64, so no run of random bytes or base64 text can spell one by
// chance (`holds` refuses a shorter one): a marker of a few characters (an id such as "s1") turns up in an envelope often enough to fail a build.
// biome-ignore-start lint/security/noSecrets: made-up markers that only look random to the check
const OWNER_A = "account-a.device-1.7e3c91d5a20b84f6";
const OWNER_B = "account-b.device-2.c18f4a60e9d273b5";
const SIDE_1 = "side-thread-1-4b7d0e92c5a1f368";
const SIDE_2 = "side-thread-2-a93e61f0d4c7285b";
const TITLE_1 = "Lisbon weekend 9c2f6e1a40d7b835";
const TITLE_2 = "Passport renewal e5a0b3c72d914f68";
const WORDS = "line text 3d8b1f60a9e4c257";
// biome-ignore-end lint/security/noSecrets: made-up markers that only look random to the check

/** Fails if `marker` is too short to be told from chance in sealed bytes; then whether `text` holds it. */
const holds = (text: string, marker: string): boolean => {
  expect(marker.length, `the marker "${marker}" is too short to trust against random bytes`).toBeGreaterThanOrEqual(12);
  return text.includes(marker);
};

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (decoded.ok) {
      this.sent.push(decoded.frame);
    }
  }
  close(): void {
    this.readyState = 3;
  }
  accept(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }
  receive(...frames: ServerFrame[]): void {
    for (const frame of frames) {
      this.onmessage?.({ data: encodeServerFrame(frame) });
    }
  }
}

const line = (seq: number, thread?: string): ServerFrame =>
  ({
    type: "message",
    ...(seq % 2 === 0
      ? { seq, at: AT + seq, from: "sylo", text: `line ${seq} ${WORDS}`, messageId: `m-${seq}` }
      : { seq, at: AT + seq, from: "person", text: `line ${seq} ${WORDS}`, clientMessageId: `c-${seq}` }),
    ...(thread === undefined ? {} : { thread }),
  }) as ServerFrame;
const run = (from: number, to: number, thread?: string) => Array.from({ length: to - from + 1 }, (_, n) => line(from + n, thread));

function chat(kept = readKeptChat()) {
  const sockets: FakeSocket[] = [];
  let next = 0;
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    newId: () => `id-${++next}`,
    random: () => 0.5,
    now: () => AT,
    ...(kept === undefined ? {} : { kept }),
  });
  const rows = (thread?: string) =>
    store.getSnapshot().items.flatMap((item) => ("text" in item && ("thread" in item ? item.thread : undefined) === thread ? [item.text] : []));
  const open = async () => {
    store.start();
    await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
    const socket = sockets.at(-1) as FakeSocket;
    socket.accept();
    return socket;
  };
  return { store, rows, open, sockets };
}

/** IndexedDB's answers and the write-behind settle: every microtask they queued has run. */
async function settle(): Promise<void> {
  for (let n = 0; n < 200; n += 1) {
    await Promise.resolve();
  }
}

/** This page as a fresh launch sees it: the disk as the last one left it, nothing in memory. */
async function relaunch(idb: FakeIdb, keys: CacheSealer): Promise<boolean> {
  closeCache({ wipe: false });
  startPageForTests(() => idb);
  await prepareShelf();
  return openCache(keys);
}

/** A launch that syncs 1 to 100 of the main thread, 101 to 140 of side thread "s1" and 141 to 170 of "s2", keeps the chat and closes. */
async function launchAndSync(idb: FakeIdb, keys: CacheSealer): Promise<void> {
  expect(await relaunch(idb, keys)).toBe(true);
  const t = chat();
  const stop = keepChat(t.store);
  const socket = await t.open();
  socket.receive(
    { type: "welcome", minor: 30, latestSeq: 170, serverMinor: 30 },
    ...run(1, 100),
    ...run(101, 140, SIDE_1),
    ...run(141, 170, SIDE_2),
    { type: "thread", thread: SIDE_1, at: AT, title: TITLE_1, pinned: true, archived: false },
    { type: "thread", thread: SIDE_2, at: AT, title: TITLE_2, pinned: false, archived: false },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  );
  expect(t.store.getSnapshot().hasSynced).toBe(true);
  vi.advanceTimersByTime(WRITE_AFTER_MS);
  stop();
  t.store.stop();
  await settle();
}

const sealer = (owner: string): CacheSealer => {
  const head = (slot: string) => new TextEncoder().encode(`${owner}|${slot}|`);
  return {
    owner,
    seal: (slot, plaintext) => new Uint8Array([...head(slot), ...plaintext.map((b) => b ^ 0x5a)]),
    open: (slot, envelope) => {
      const h = head(slot);
      return envelope.length < h.length || h.some((b, i) => envelope[i] !== b) ? undefined : envelope.slice(h.length).map((b) => b ^ 0x5a);
    },
  };
};

const onDisk = (idb: FakeIdb) => idb.values(SHELF);
/** Everything on disk as text, whatever it is: what someone reading the browser's profile folder would see. */
const diskText = (idb: FakeIdb) =>
  onDisk(idb)
    .map((value) => (typeof value === "string" ? value : new TextDecoder("latin1").decode(value as Uint8Array)))
    .join("\n");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
  // a web build: core/cache reads a `document` as the web
  vi.stubGlobal("document", {});
});
afterEach(async () => {
  closeCache({ wipe: true });
  await settle();
  startPageForTests(() => undefined);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the IndexedDB shelf", () => {
  it("is read whole when loaded, answers at once, and writes behind in order", async () => {
    const idb = fakeIdb();
    const first = await loadIdbShelf("s", idb);
    first?.setBytes("a", new Uint8Array([1, 2, 3]));
    first?.setText("owner", OWNER_A);
    first?.remove("a");
    first?.setBytes("a", new Uint8Array([4]));
    expect(first?.getBytes("a")).toEqual(new Uint8Array([4]));
    await first?.settled();
    const second = await loadIdbShelf("s", idb);
    expect(second?.getBytes("a")).toEqual(new Uint8Array([4]));
    expect(second?.getText("owner")).toBe(OWNER_A);
    // a clear takes every change still waiting with it
    second?.setBytes("b", new Uint8Array([9]));
    second?.clear();
    await second?.settled();
    expect(idb.values("s")).toEqual([]);
  });

  it("is no shelf where the page has no IndexedDB, and the web keeps nothing", async () => {
    expect(await loadIdbShelf("s", undefined)).toBeUndefined();
    startPageForTests(() => undefined);
    await prepareShelf();
    expect(openCache(sealer(OWNER_A))).toBe(false);
  });
  it("lets go when a newer page asks for a new version: it writes nothing more, and never throws into the app", async () => {
    const idb = fakeIdb();
    const shelf = await loadIdbShelf("s", idb);
    shelf?.setText("owner", OWNER_A);
    await shelf?.settled();
    idb.upgradeElsewhere();
    shelf?.setBytes("a", new Uint8Array([1]));
    await shelf?.settled();
    expect(shelf?.getBytes("a")).toEqual(new Uint8Array([1]));
    expect(idb.values("s")).toEqual([OWNER_A]);
  });

  it("gives a copy of what it holds, as MMKV does", async () => {
    const shelf = await loadIdbShelf("s", fakeIdb());
    shelf?.setBytes("a", new Uint8Array([1, 2]));
    const read = shelf?.getBytes("a");
    read?.fill(9);
    expect(shelf?.getBytes("a")).toEqual(new Uint8Array([1, 2]));
  });
});

describe("the chat kept on the web", () => {
  it("draws a cold start from what was kept, before any connection, and asks only for what is newer", async () => {
    const idb = fakeIdb();
    const me = sealer(OWNER_A);
    await launchAndSync(idb, me);

    expect(await relaunch(idb, me)).toBe(true);
    const t = chat();
    // the rows are there before the chat has even made its socket
    expect(t.sockets).toHaveLength(0);
    expect(t.store.getSnapshot().isRestored).toBe(true);
    expect(t.rows().slice(-2)).toEqual([`line 99 ${WORDS}`, `line 100 ${WORDS}`]);
    expect(t.rows(SIDE_1).at(-1)).toBe(`line 140 ${WORDS}`);
    expect(t.rows(SIDE_2).at(-1)).toBe(`line 170 ${WORDS}`);
    const socket = await t.open();
    expect(socket.sent.find((frame) => frame.type === "hello")).toMatchObject({ type: "hello", afterSeq: 170 });
    t.store.stop();
  });

  it("keeps at most 60 rows of the main thread and 20 of each side thread", async () => {
    const idb = fakeIdb();
    const me = sealer(OWNER_A);
    await launchAndSync(idb, me);
    expect(await relaunch(idb, me)).toBe(true);
    const kept = readKeptChat();
    const seqs = (thread?: string) => (kept?.frames ?? []).filter((frame) => frame.thread === thread).map((frame) => frame.seq);
    expect(KEEP_MAIN).toBe(60);
    expect(seqs()).toEqual(Array.from({ length: 60 }, (_, n) => 41 + n));
    expect(seqs(SIDE_1)).toEqual(Array.from({ length: KEEP_SIDE }, (_, n) => 121 + n));
    expect(seqs(SIDE_2)).toEqual(Array.from({ length: KEEP_SIDE }, (_, n) => 151 + n));
  });

  it("leaves nothing of an erased side thread on disk", async () => {
    const idb = fakeIdb();
    const me = sealer(OWNER_A);
    await launchAndSync(idb, me);
    expect(await relaunch(idb, me)).toBe(true);
    const t = chat();
    const stop = keepChat(t.store);
    const socket = await t.open();
    socket.receive({ type: "welcome", minor: 30, latestSeq: 170, serverMinor: 30 }, { type: "pong" });
    socket.receive({ type: "thread_erased", seq: 171, at: AT, thread: SIDE_1 });
    // written at once, not a moment later: the tab may be closed before that moment
    await settle();
    stop();
    t.store.stop();
    expect(await relaunch(idb, me)).toBe(true);
    const kept = readKeptChat();
    expect(kept?.frames.some((frame) => frame.thread === SIDE_1)).toBe(false);
    expect(kept?.frames.some((frame) => frame.thread === SIDE_2)).toBe(true);
  });

  it("is emptied on disk by signing out, even by a launch that never loaded it", async () => {
    const idb = fakeIdb();
    const me = sealer(OWNER_A);
    await launchAndSync(idb, me);
    expect(onDisk(idb).length).toBeGreaterThan(0);
    // signed out in this page
    closeCache({ wipe: true });
    await settle();
    expect(onDisk(idb)).toEqual([]);

    await launchAndSync(idb, me);
    expect(onDisk(idb).length).toBeGreaterThan(0);
    // a later launch that starts signed out wipes before it ever loads the shelf
    closeCache({ wipe: false });
    startPageForTests(() => idb);
    closeCache({ wipe: true });
    await settle();
    expect(onDisk(idb)).toEqual([]);
    expect(await relaunch(idb, me)).toBe(true);
    expect(readKeptChat()).toBeUndefined();
  });

  it("keeps the next account's first writes when a sign-out dropped a load still reading the disk", async () => {
    const idb = fakeIdb();
    await launchAndSync(idb, sealer(OWNER_A));
    closeCache({ wipe: false });
    startPageForTests(() => idb);
    // the app's first moment starts reading the shelf, slowly; the launch is signed out and wipes it before the read ends
    const release = idb.holdNextOpen();
    const slow = prepareShelf();
    closeCache({ wipe: true });
    await settle();
    expect(onDisk(idb)).toEqual([]);
    // the next account signs in and keeps its chat; then the dropped read ends
    await launchAndSync(idb, sealer(OWNER_B));
    release();
    await slow;
    await settle();
    expect(await relaunch(idb, sealer(OWNER_B))).toBe(true);
    expect(readKeptChat()?.frames.length).toBe(60 + 2 * KEEP_SIDE);
  });

  it("stops writing once another tab wiped the shelf, and leaves the disk to it", async () => {
    const idb = fakeIdb();
    await launchAndSync(idb, sealer(OWNER_A));
    expect(await relaunch(idb, sealer(OWNER_A))).toBe(true);
    // another tab signs out: it clears the disk and says so on the app's channel
    const otherTab = new BroadcastChannel("sylo-cache");
    idb.disk.get(SHELF)?.get("shelf")?.clear();
    otherTab.postMessage("wiped");
    await vi.waitFor(() => expect(isCacheOpen()).toBe(false), { timeout: 2000, interval: 10 });
    expect(writeCached("feed", ["the last owner's"])).toBe(false);
    await settle();
    otherTab.close();
    expect(onDisk(idb)).toEqual([]);
    // this tab reads the disk again when it next opens the cache, and finds nothing of the last owner's
    await prepareShelf();
    expect(openCache(sealer(OWNER_A))).toBe(true);
    expect(readKeptChat()).toBeUndefined();
  });

  it("drops the last account's chat before another account or device reads anything", async () => {
    const idb = fakeIdb();
    await launchAndSync(idb, sealer(OWNER_A));
    expect(await relaunch(idb, sealer(OWNER_B))).toBe(true);
    expect(readKeptChat()).toBeUndefined();
    await settle();
    expect(holds(diskText(idb), OWNER_A)).toBe(false);
  });

  it("keeps what the next account writes after a switch in the same page, and nothing of the last one", async () => {
    const idb = fakeIdb();
    await launchAndSync(idb, sealer(OWNER_A));
    // the same page, now another account: the shelf is wiped and the new owner's chat written on it
    expect(openCache(sealer(OWNER_B))).toBe(true);
    const t = chat(undefined);
    const stop = keepChat(t.store);
    const socket = await t.open();
    socket.receive(
      { type: "welcome", minor: 30, latestSeq: 3, serverMinor: 30 },
      ...run(1, 3),
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    vi.advanceTimersByTime(WRITE_AFTER_MS);
    stop();
    t.store.stop();
    await settle();
    expect(await relaunch(idb, sealer(OWNER_B))).toBe(true);
    expect(readKeptChat()?.frames.map((frame) => frame.seq)).toEqual([1, 2, 3]);
    expect(holds(diskText(idb), OWNER_A)).toBe(false);
  });

  it("holds nothing readable without this device's keys: values, slot names and titles are sealed, and another account's device opens nothing", async () => {
    const module = await loadModule();
    const crypto = async () => SyloCrypto.instantiate(module, { environment: "staging" });
    const device = await AppDevice.open(memoryStore(), "staging", { now: () => AT, crypto, keys: fakeKeys() });
    const other = await AppDevice.open(memoryStore(), "staging", { now: () => AT, crypto, keys: fakeKeys() });
    const idb = fakeIdb();
    const mine = deviceCacheSealer(device);
    await launchAndSync(idb, mine);
    const text = diskText(idb);
    expect(onDisk(idb).length).toBeGreaterThan(2);
    for (const marker of [WORDS, SIDE_1, SIDE_2, TITLE_1, TITLE_2, '"lastSeq":170']) {
      expect(holds(text, marker), marker).toBe(false);
    }
    // with the keys: the same disk opens and draws
    expect(await relaunch(idb, mine)).toBe(true);
    expect(readKeptChat()?.frames.length).toBe(60 + 2 * KEEP_SIDE);
    // the envelopes themselves, handed to another device's keys, open as nothing
    const envelopes = onDisk(idb).filter((value): value is Uint8Array => value instanceof Uint8Array);
    const theirs = deviceCacheSealer(other);
    expect(envelopes.length).toBeGreaterThan(0);
    for (const envelope of envelopes) {
      expect(theirs.open("chat", envelope)).toBeUndefined();
    }
  });
});
