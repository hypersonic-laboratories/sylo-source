// The first sync replays hundreds of frames; each one that changed the chat used to be a notify and so a React render of every consumer. While it
// replays the chat tells its listeners at most once per interval, and at once when the sync ends. A reconnect replays what was missed onto a transcript that is
// already long, so it goes the same way, and the transcript is projected no more often than it is read or told.
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AT, accepted } from "./fake-edge.ts";
import { Thread } from "./thread.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const COUNT = 200;

function replay(): ServerFrame[] {
  return Array.from({ length: COUNT }, (_, i): ServerFrame => ({ type: "message", seq: i + 1, at: AT, from: "sylo", text: `Note ${i}`, messageId: `m-${i}` }));
}

describe("the first sync's replay", () => {
  it("tells the chat's listeners a few times, not once per frame, and shows every message at the sync's end", async () => {
    const { store, socket } = await accepted();
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    socket.receive({ type: "welcome", minor: 0, latestSeq: COUNT } as ServerFrame, ...replay());
    expect(calls).toBeLessThan(5);
    // what a listener reads is never behind the frames heard
    expect(store.getSnapshot().items.length).toBe(COUNT);
    const before = calls;
    socket.receive({ type: "pong" });
    expect(calls).toBeGreaterThan(before);
    expect(store.getSnapshot().hasSynced).toBe(true);
    store.stop();
  });

  it("tells once more, later, for what the last frames changed when the sync is slow to end", async () => {
    const { store, socket } = await accepted();
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    socket.receive({ type: "welcome", minor: 0, latestSeq: COUNT } as ServerFrame, ...replay());
    const before = calls;
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toBe(before + 1);
    store.stop();
  });

  it("tells every change at once once synced", async () => {
    const { store, socket } = await accepted();
    socket.receive({ type: "welcome", minor: 0, latestSeq: 0 } as ServerFrame, { type: "pong" });
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    socket.receive({ type: "message", seq: 1, at: AT, from: "sylo", text: "One", messageId: "m-1" });
    socket.receive({ type: "message", seq: 2, at: AT, from: "sylo", text: "Two", messageId: "m-2" });
    expect(calls).toBe(2);
    store.stop();
  });
});

const note = (seq: number): ServerFrame => ({ type: "message", seq, at: AT, from: "sylo", text: `Note ${seq}`, messageId: `m-${seq}` });
const notes = (from: number, count: number): ServerFrame[] => Array.from({ length: count }, (_, i) => note(from + i));

const WARM = 2000;
const MISSED = 150;

/** A chat that synced a long transcript, lost its socket and has just had the next one accepted. */
async function reconnecting() {
  const { store, socket, sockets } = await accepted();
  socket.receive({ type: "welcome", minor: 0, latestSeq: WARM } as ServerFrame, ...notes(1, WARM), { type: "pong" });
  socket.readyState = 3;
  socket.onclose?.({ code: 1006, reason: "" });
  await vi.waitFor(() => expect(sockets.length).toBe(2));
  const next = sockets[1];
  if (next === undefined) {
    throw new Error("no second socket");
  }
  next.accept();
  let calls = 0;
  store.subscribe(() => {
    calls += 1;
  });
  return { store, socket: next, calls: () => calls, projected: vi.spyOn(Thread.prototype, "items") };
}

describe("a reconnect's replay", () => {
  it("tells the listeners and projects the transcript a few times, not once per frame, and is whole and in order at the sync's end", async () => {
    const { store, socket, calls, projected } = await reconnecting();
    socket.receive({ type: "welcome", minor: 0, latestSeq: WARM + MISSED } as ServerFrame, ...notes(WARM + 1, MISSED));
    expect(calls()).toBeLessThan(5);
    expect(projected.mock.calls.length).toBeLessThan(5);
    const before = calls();
    socket.receive({ type: "pong" });
    expect(calls()).toBe(before + 1);
    expect(store.getSnapshot().isSynced).toBe(true);
    expect(store.getSnapshot().items.map((item) => (item as { seq?: number }).seq)).toEqual(Array.from({ length: WARM + MISSED }, (_, i) => i + 1));
    store.stop();
  });

  it("answers a read in the middle of it with every frame heard so far", async () => {
    const { store, socket } = await reconnecting();
    socket.receive({ type: "welcome", minor: 0, latestSeq: WARM + MISSED } as ServerFrame, ...notes(WARM + 1, 10));
    expect(store.getSnapshot().items.length).toBe(WARM + 10);
    socket.receive(note(WARM + 11));
    expect(store.getSnapshot().items.length).toBe(WARM + 11);
    expect(store.getSnapshot()).toBe(store.getSnapshot());
    store.stop();
  });

  it("shows what the person sends during it at once", async () => {
    const { store, socket, calls } = await reconnecting();
    socket.receive({ type: "welcome", minor: 0, latestSeq: WARM + MISSED } as ServerFrame, ...notes(WARM + 1, 10));
    const before = calls();
    store.send("Hello");
    expect(calls()).toBe(before + 1);
    store.stop();
  });

  it("tells what the last frames changed once more, later, when the sync is slow to end", async () => {
    const { store, socket, calls } = await reconnecting();
    socket.receive({ type: "welcome", minor: 0, latestSeq: WARM + MISSED } as ServerFrame, ...notes(WARM + 1, 10));
    const before = calls();
    await vi.advanceTimersByTimeAsync(400);
    expect(calls()).toBe(before + 1);
    store.stop();
  });
});
