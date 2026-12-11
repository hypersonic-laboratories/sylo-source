// The first sync replays hundreds of frames; each one that changed the chat used to be a notify and so a React render of every consumer. While it
// replays the chat tells its listeners at most once per interval, and at once when the sync ends.
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AT, accepted } from "./fake-edge.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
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
