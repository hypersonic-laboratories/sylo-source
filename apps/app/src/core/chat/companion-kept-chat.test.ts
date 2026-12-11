// A web login's chat (core/companion/companion-cache.ts): kept on its browser in the same cache as every other, encrypted under the login's own key. A cold start
// draws the kept rows before any connection, the first `hello` asks only for what is newer, and the sync appends after the rows that were drawn without moving them.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeCache, openCacheSealedAtRest, startPageForTests } from "../cache/cache.ts";
import { type FakeIdb, fakeIdb } from "../cache/test-idb.ts";
import { atRestUnder } from "../companion/companion-cache.ts";
import type { SocketLike } from "./connection.ts";
import { ChatStore } from "./store.ts";
import { keepChat, readKeptChat } from "./use-chat.ts";

// biome-ignore-start lint/style/useNamingConvention: the modules' own names
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "web" } }));
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
// biome-ignore-end lint/style/useNamingConvention: the modules' own names
vi.mock("../diagnostics/start.ts", () => ({ chatObserver: undefined }));

const AT = Date.UTC(2026, 10, 6, 9, 0, 0);
const SHELF = "sylo-cache";
const subtle = globalThis.crypto.subtle;
// biome-ignore-start lint/security/noSecrets: made-up markers that only look random to the check
const OWNER = "web.account-a.grant-1.7e3c91d5a20b84f6";
const WORDS = "line text 3d8b1f60a9e4c257";
// biome-ignore-end lint/security/noSecrets: made-up markers that only look random to the check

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

const line = (seq: number): ServerFrame =>
  ({
    type: "message",
    ...(seq % 2 === 0
      ? { seq, at: AT + seq, from: "sylo", text: `line ${seq} ${WORDS}`, messageId: `m-${seq}` }
      : { seq, at: AT + seq, from: "person", text: `line ${seq} ${WORDS}`, clientMessageId: `c-${seq}` }),
  }) as ServerFrame;
const run = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, n) => line(from + n));

// (the store is built as the web-kept-chat tests build it: what a companion's connection adds is its proof, and nothing of what is kept or restored)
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
  const rows = () => store.getSnapshot().items.flatMap((item) => ("text" in item ? [item.text] : []));
  const open = async () => {
    store.start();
    await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
    const socket = sockets.at(-1) as FakeSocket;
    socket.accept();
    return socket;
  };
  return { store, rows, open, sockets };
}

const keyFor = async () => atRestUnder(subtle, await subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
const diskText = (idb: FakeIdb) =>
  idb
    .values(SHELF)
    .map((value) => (typeof value === "string" ? value : new TextDecoder("latin1").decode(value as Uint8Array)))
    .join("\n");

/** This page as a fresh launch sees it: the disk as the last one left it, nothing in memory. */
async function relaunch(idb: FakeIdb, atRest: Awaited<ReturnType<typeof keyFor>>): Promise<boolean> {
  closeCache({ wipe: false });
  startPageForTests(() => idb);
  return openCacheSealedAtRest({ owner: OWNER, atRest });
}

beforeEach(() => {
  vi.stubGlobal("document", {});
});
afterEach(async () => {
  closeCache({ wipe: true });
  await new Promise((resolve) => setTimeout(resolve, 5));
  startPageForTests(() => undefined);
  vi.unstubAllGlobals();
});

describe("a web login's chat", () => {
  it("draws its kept rows before connecting, asks only for what is newer, and the sync appends without moving them", async () => {
    const idb = fakeIdb();
    const atRest = await keyFor();
    expect(await relaunch(idb, atRest)).toBe(true);
    const first = chat();
    const stop = keepChat(first.store);
    const socket = await first.open();
    socket.receive(
      { type: "welcome", minor: 30, latestSeq: 100, serverMinor: 30 },
      ...run(1, 100),
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    expect(first.store.getSnapshot().hasSynced).toBe(true);
    stop();
    first.store.stop();
    await vi.waitFor(() => expect(idb.values(SHELF).length).toBeGreaterThan(2));
    // the browser's profile holds none of the words
    expect(diskText(idb).includes(WORDS)).toBe(false);

    expect(await relaunch(idb, atRest)).toBe(true);
    const second = chat();
    // the rows are there before the chat has even made its socket
    expect(second.sockets).toHaveLength(0);
    expect(second.store.getSnapshot().isRestored).toBe(true);
    const drawn = second.rows();
    expect(drawn.slice(-2)).toEqual([`line 99 ${WORDS}`, `line 100 ${WORDS}`]);
    const again = await second.open();
    expect(again.sent.find((frame) => frame.type === "hello")).toMatchObject({ type: "hello", afterSeq: 100 });
    again.receive({ type: "welcome", minor: 30, latestSeq: 102, serverMinor: 30 }, ...run(101, 102), { type: "pong" });
    const after = second.rows();
    // what was drawn stays where it was and in the same order; the new rows follow it
    expect(after.slice(0, drawn.length)).toEqual(drawn);
    expect(after.slice(drawn.length)).toEqual([`line 101 ${WORDS}`, `line 102 ${WORDS}`]);
    second.store.stop();
  });

  it("draws nothing from a login's cache under another login's key", async () => {
    const idb = fakeIdb();
    expect(await relaunch(idb, await keyFor())).toBe(true);
    const first = chat();
    const stop = keepChat(first.store);
    const socket = await first.open();
    socket.receive({ type: "welcome", minor: 30, latestSeq: 10, serverMinor: 30 }, ...run(1, 10), { type: "pong" });
    stop();
    first.store.stop();
    await vi.waitFor(() => expect(idb.values(SHELF).length).toBeGreaterThan(2));

    expect(await relaunch(idb, await keyFor())).toBe(true);
    expect(readKeptChat()).toBeUndefined();
  });
});
