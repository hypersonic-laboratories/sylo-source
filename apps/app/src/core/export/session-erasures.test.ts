// What this device's session knows of erasures, carried into the export the way the app carries it (ChatStore → shownOf → assemble):
// a side chat erased while the history lags (rule 68) still has its older messages at the backend, with no erasure there to say so. The
// session's own knowledge is all that keeps them out of the file, and it must hold after the side chat is written in again, and while
// the session says the history lags at all.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocketLike } from "../chat/connection.ts";
import { ChatStore } from "../chat/store.ts";
import { assemble, ExportFailed } from "./assemble.ts";
import { backendRecords } from "./records.ts";
import { shownOf } from "./shown.ts";
import { account, backend, NOW, target, unzip } from "./test-export.ts";
import { memorySink, ZipWriter } from "./zip.ts";

const AT = NOW;
const STORE = "storeNow";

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

async function connected(): Promise<{ store: ChatStore; socket: FakeSocket }> {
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
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
    random: () => 0.5,
    now: () => AT,
  });
  store.start();
  await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
  const socket = sockets.at(-1) as FakeSocket;
  socket.accept();
  socket.receive({ type: "welcome", minor: 0, latestSeq: 3 }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
  return { store, socket };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

async function exported(store: ChatStore, records: Parameters<typeof backend>[0], device: Awaited<ReturnType<typeof account>>["device"]) {
  const fake = backend(records, { devices: [] });
  const sink = memorySink();
  const outcome = await assemble({
    records: backendRecords(target(fake), device),
    zip: new ZipWriter(sink, NOW),
    now: NOW,
    madeOn: { id: "d", platform: "web", words: "a browser" },
    shown: shownOf(store.getSnapshot()),
  }).then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  return { outcome, all: new TextDecoder().decode(sink.bytes()), sink };
}

describe("an erasure only this device's session knows of", () => {
  it("still leaves out the side chat's older messages once it is written in again, while the backend lacks the erasure", async () => {
    vi.useRealTimers();
    const { seal, device } = await account();
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
    vi.setSystemTime(AT);
    const { store, socket } = await connected();
    // erased at seq 4, on this device or another; then the person writes in that side chat again at seq 5
    socket.receive({ type: "thread_erased", seq: 4, at: AT, thread: "trip" });
    socket.receive({ type: "message", seq: 5, at: AT, from: "person", text: "Back again", clientMessageId: "c5", thread: "trip" });
    expect(store.getSnapshot().erased).toEqual([]);
    // the backend lags (rule 68): it holds the side chat's old messages and the new one, and no erasure yet
    const message = (seq: number, text: string) =>
      seal("conversation", "message", `${STORE}-${seq}`, {
        v: 1,
        store: STORE,
        seq,
        at: NOW - 10_000 + seq,
        from: "person",
        text,
        clientMessageId: `c${seq}`,
        thread: "trip",
      });
    vi.useRealTimers();
    const { outcome, all } = await exported(store, [message(2, "the erased words"), message(5, "Back again")], device);
    expect(outcome.ok).toBe(true);
    expect(all).not.toContain("the erased words");
    expect(all).toContain("Back again");
    store.stop();
  });

  it("makes no file while your Sylo says the history lags: the backend may lack erasures nobody on this device saw", async () => {
    vi.useRealTimers();
    const { seal, device } = await account();
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
    vi.setSystemTime(AT);
    const { store, socket } = await connected();
    socket.receive({ type: "history", state: "lagging", since: AT - 60_000 });
    const record = seal("conversation", "message", `${STORE}-1`, {
      v: 1,
      store: STORE,
      seq: 1,
      at: NOW - 10_000,
      from: "person",
      text: "hello",
      clientMessageId: "c1",
    });
    vi.useRealTimers();
    const { outcome, sink } = await exported(store, [record], device);
    expect(outcome.ok).toBe(false);
    expect(!outcome.ok && outcome.error).toBeInstanceOf(ExportFailed);
    expect(!outcome.ok && (outcome.error as ExportFailed).cause).toMatchObject({ name: "HistoryLagging" });
    expect(() => unzip(sink.bytes())).toThrow();
    store.stop();
  });

  it("makes no file before this device has heard from your Sylo at all: it can't know whether the history lags", async () => {
    const { seal, device } = await account();
    const store = new ChatStore({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      socket: () => new FakeSocket(),
      newId: () => "id",
      random: () => 0.5,
      now: () => AT,
    });
    const record = seal("conversation", "message", `${STORE}-1`, {
      v: 1,
      store: STORE,
      seq: 1,
      at: NOW - 10_000,
      from: "person",
      text: "hello",
      clientMessageId: "c1",
    });
    const { outcome } = await exported(store, [record], device);
    expect(!outcome.ok && (outcome.error as ExportFailed).cause).toMatchObject({ name: "HistoryUnknown" });
  });
});
