// Side threads' titles, pins and archives end to end, in a dev user's Sylo: every connection of minor 2 hears of each change, a later sync holds
// them after the replay and the reactions, an older connection never gets them, and they go with their thread's erasure. No log holds a title.
import { evictDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SERVER_VERSION, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Without a model, the person's messages wait in the queue: nothing but what the tests send reaches the connections.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

/** A connection of minor 2 with `count` of the person's messages committed, the last `inSide` of them in the side thread `side-1`. */
async function withMessages(userId: string, count: number, inSide = 0): Promise<Device> {
  const device = await connect(userId);
  await device.open(0, 2);
  for (let n = 1; n <= count; n++) {
    device.send({ type: "send", clientMessageId: `msg-${n}`, text: `Message ${n}`, ...(n > count - inSide ? { thread: "side-1" } : {}) });
  }
  await device.until((frame) => frame.type === "message" && frame.seq === count);
  await device.drain();
  return device;
}

function threads(frames: readonly ServerFrame[]): ServerFrame[] {
  return frames.filter((frame) => frame.type === "thread");
}

describe("side threads' titles, pins and archives", () => {
  it("are told to every connection of minor 2, the sender's too, and held in a later sync after the replay and the reactions", async () => {
    const device = await withMessages("threads-everywhere", 2, 1);
    const other = await connect("threads-everywhere");
    await other.open(2, 2);
    const older = await connect("threads-everywhere");
    await older.open(2, 1);

    device.send({ type: "reaction", seq: 2, emoji: "👍" }, { type: "thread_set", thread: "side-1", title: "Lisbon weekend", pinned: true });
    const told = { type: "thread", thread: "side-1", at: expect.any(Number), title: "Lisbon weekend", pinned: true, archived: false };
    expect(threads(await device.drain())).toEqual([told]);
    expect(threads(await other.drain())).toEqual([told]);
    expect((await older.drain()).map((frame) => frame.type)).toEqual(["reaction"]);

    const later = await connect("threads-everywhere");
    const synced = await later.open(0, 2);
    expect(synced.map((frame) => frame.type)).toEqual(["welcome", "message", "message", "reaction", "thread", "presence", "hosts"]);
    expect(synced[4]).toEqual(told);
    const laterOlder = await connect("threads-everywhere");
    expect((await laterOlder.open(0, 1)).map((frame) => frame.type)).toEqual(["welcome", "message", "message", "reaction", "presence", "hosts"]);
  });

  it("take each change over what was kept, the last to arrive winning, and tell one that changed nothing too", async () => {
    const device = await withMessages("threads-last-wins", 1);
    device.send(
      { type: "thread_set", thread: "side-2", pinned: true },
      { type: "thread_set", thread: "side-2", title: "Dentist" },
      { type: "thread_set", thread: "side-2", pinned: false, archived: true },
      { type: "thread_set", thread: "side-2", archived: true },
    );
    const at = expect.any(Number);
    expect(await device.drain()).toEqual([
      { type: "thread", thread: "side-2", at, pinned: true, archived: false },
      { type: "thread", thread: "side-2", at, title: "Dentist", pinned: true, archived: false },
      { type: "thread", thread: "side-2", at, title: "Dentist", pinned: false, archived: true },
      { type: "thread", thread: "side-2", at, title: "Dentist", pinned: false, archived: true },
    ]);
    const later = await connect("threads-last-wins");
    expect(threads(await later.open(1, 2))).toEqual([{ type: "thread", thread: "side-2", at, title: "Dentist", pinned: false, archived: true }]);
  });

  it("go with their thread's erasure, and a change to the erased thread is dropped until it is written in again", async () => {
    const device = await withMessages("threads-erased", 2, 1);
    device.send({ type: "thread_set", thread: "side-1", title: "Lisbon weekend" }, { type: "thread_set", thread: "side-2", pinned: true });
    expect(threads(await device.drain())).toHaveLength(2);
    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased");
    await device.drain();
    device.send({ type: "thread_set", thread: "side-1", pinned: true });
    expect(await device.drain()).toEqual([]);

    const later = await connect("threads-erased");
    const synced = await later.open(0, 2);
    expect(synced.map((frame) => frame.type)).toEqual(["welcome", "message", "thread_erased", "thread", "presence", "hosts"]);
    expect(threads(synced)).toEqual([{ type: "thread", thread: "side-2", at: expect.any(Number), pinned: true, archived: false }]);

    device.send({ type: "send", clientMessageId: "again", text: "Back to Lisbon", thread: "side-1" }, { type: "thread_set", thread: "side-1", pinned: true });
    // Written in again, the thread is the person's again, and starts untitled.
    expect(threads(await device.drain())).toEqual([{ type: "thread", thread: "side-1", at: expect.any(Number), pinned: true, archived: false }]);
  });

  it("keep each connection's minor through hibernation: a minor 2 connection still sets threads, a minor 1 one still can't", async () => {
    const device = await withMessages("threads-hibernate", 1);
    const older = await connect("threads-hibernate");
    await older.open(1, 1);
    await evictDurableObject(syloStub(env, "threads-hibernate"));
    device.send({ type: "thread_set", thread: "side-1", pinned: true });
    older.send({ type: "thread_set", thread: "side-1", archived: true });
    expect(await device.drain()).toEqual([{ type: "thread", thread: "side-1", at: expect.any(Number), pinned: true, archived: false }]);
    expect(await older.drain()).toEqual([{ type: "error", code: "unknown_frame", version: SERVER_VERSION }]);
  });

  it("log no title: neither a change kept, one dropped, nor one refused", async () => {
    const title = "ct-2b7e";
    const log = vi.spyOn(console, "log");
    const device = await withMessages("threads-logs", 1, 1);
    device.send(
      { type: "thread_set", thread: "side-1", title },
      { type: "erase_thread", thread: "side-1" },
      { type: "thread_set", thread: "side-1", title: `${title} again` },
    );
    device.sendText(JSON.stringify({ v: 1, type: "thread_set", thread: "side-2", title: `${title} ${"x".repeat(80)}` }));
    const answered = await device.drain();
    expect(answered.map((frame) => frame.type)).toEqual(["thread", "thread_erased", "error"]);
    expect(answered[2]).toEqual({ type: "error", code: "invalid_frame", version: SERVER_VERSION });
    const logged = log.mock.calls.map((call) => call.join(" ")).join("\n");
    expect(logged).toContain("thread.dropped");
    expect(logged).not.toContain(title);
  });
});
