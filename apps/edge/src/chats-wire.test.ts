// The chats list on the wire (client protocol, rules 1105 to 1107, capability `chats`), in a dev user's Sylo: a fresh device that speaks `chats` gets the
// 500 entries with the newest `last` in its sync in place of the threads' marks, and the rest with `chats_get`, so 600 side chats begun before the entries
// existed are all listed, each with the time of its first message; a change is told as `chat` to such a connection and as `thread` to the rest; and a
// connection that doesn't speak `chats` gets exactly what it got before, and is refused `chats_get`.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ChatEntry, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { SERVER_VERSION, syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Without a model, the person's messages wait in the queue: nothing but what the tests send reaches the connections.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

/** Side thread n began at n * 10 + 1000 and was last written in at n * 10 + 1005; every 50th was pinned and named. Stored before any entry was kept. */
async function seed(userId: string, count: number): Promise<void> {
  await runInDurableObject(syloStub(env, userId), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    for (let n = 1; n <= count; n++) {
      await store.transcript.record({ from: "person", text: `Side ${n}`, clientMessageId: `side-${n}-a`, thread: `side-${n}` }, n * 10 + 1000);
      await store.transcript.record({ from: "person", text: `Side ${n} again`, clientMessageId: `side-${n}-b`, thread: `side-${n}` }, n * 10 + 1005);
      if (n % 50 === 0) {
        await store.sideThreads.set({ thread: `side-${n}`, at: n * 10 + 1006, title: `Chat ${n}`, pinned: true });
      }
    }
  });
}

const of = <T extends ServerFrame["type"]>(type: T, frames: readonly ServerFrame[]) =>
  frames.filter((frame) => frame.type === type) as Extract<ServerFrame, { type: T }>[];

describe("the chats list on the wire", () => {
  it("lists all 600 side chats begun before it on a fresh device, with their start times, the 500 newest in the sync and the rest by page", async () => {
    await seed("chats-six-hundred", 600);
    const device = await connect("chats-six-hundred");
    const synced = await device.open(0, CAPS_MINOR, "test/1.0", ["chats"]);
    expect(of("thread", synced)).toEqual([]);
    const chats = of("chat", synced);
    expect(chats).toHaveLength(500);
    // Newest `last` first.
    expect(chats[0]).toEqual({
      type: "chat",
      kind: "side",
      id: "side-600",
      made: 7000,
      last: 7005,
      title: "Chat 600",
      pinned: true,
      archived: false,
      at: expect.any(Number),
    });
    expect(chats.at(-1)).toMatchObject({ id: "side-101", made: 2010, last: 2015 });
    const held: ChatEntry[] = chats.map(({ type: _, ...entry }) => entry);
    for (let more = true; more; ) {
      const oldest = held.at(-1) as ChatEntry;
      device.send({ type: "chats_get", limit: 500, before: { last: oldest.last, id: oldest.id } });
      const [page] = of("chats_page", await device.drain());
      expect(page?.entries.length).toBeLessThanOrEqual(200);
      held.push(...(page?.entries ?? []));
      more = page?.more === true;
    }
    expect(held).toHaveLength(600);
    expect(new Set(held.map((entry) => entry.id)).size).toBe(600);
    for (const entry of held) {
      const n = Number(entry.id.slice("side-".length));
      expect([entry.kind, entry.made, entry.last, entry.pinned]).toEqual(["side", n * 10 + 1000, n * 10 + 1005, n % 50 === 0]);
    }
  });

  it("gives a connection that doesn't speak `chats` exactly what it got before: the threads' marks, no entry, and `chats_get` refused", async () => {
    await seed("chats-old-client", 50);
    const old = await connect("chats-old-client");
    const synced = await old.open(0, CAPS_MINOR, "test/1.0", ["delta_replace"]);
    expect(of("chat", synced)).toEqual([]);
    expect(of("thread", synced)).toEqual([{ type: "thread", thread: "side-50", at: 1506, title: "Chat 50", pinned: true, archived: false }]);
    // A connection of an older minor, which names no capability at all, the same.
    const older = await connect("chats-old-client");
    const olderSynced = await older.open(0, 2);
    expect(of("chat", olderSynced)).toEqual([]);
    expect(of("thread", olderSynced)).toEqual(of("thread", synced));
    old.send({ type: "chats_get", limit: 10 });
    expect(await old.answered()).toEqual([{ type: "error", code: "unknown_frame", version: SERVER_VERSION }]);
  });

  it("tells a change as `chat` to a connection whose sync held entries and as `thread` to the rest", async () => {
    await seed("chats-told", 2);
    const live = await connect("chats-told");
    await live.open(0, CAPS_MINOR, "test/1.0", ["chats"]);
    const old = await connect("chats-told");
    await old.open(0, CAPS_MINOR, "test/1.0", ["delta_replace"]);
    live.send({ type: "thread_set", thread: "side-1", title: "Lisbon weekend" });
    expect(await live.drain()).toEqual([
      { type: "chat", kind: "side", id: "side-1", made: 1010, last: 1015, title: "Lisbon weekend", pinned: false, archived: false, at: expect.any(Number) },
    ]);
    expect(await old.drain()).toEqual([{ type: "thread", thread: "side-1", at: expect.any(Number), title: "Lisbon weekend", pinned: false, archived: false }]);
    // A thread with no message yet is given an entry at its mark, so the device that changed it hears back.
    old.send({ type: "thread_set", thread: "side-new", pinned: true });
    expect(await live.drain()).toEqual([
      { type: "chat", kind: "side", id: "side-new", made: expect.any(Number), last: expect.any(Number), pinned: true, archived: false, at: expect.any(Number) },
    ]);
    expect(of("thread", await old.drain())).toHaveLength(1);
  });

  it("gives a thread named before its first message an entry while no connection that speaks `chats` is open, so a later sync lists it", async () => {
    await seed("chats-named-alone", 1);
    // The backfill is done by a first device's sync, which then goes.
    const first = await connect("chats-named-alone");
    await first.open(0, CAPS_MINOR, "test/1.0", ["chats"]);
    first.close();
    const old = await connect("chats-named-alone");
    await old.open(0, CAPS_MINOR, "test/1.0", ["delta_replace"]);
    old.send({ type: "thread_set", thread: "side-named", title: "Before a word" });
    expect(of("thread", await old.drain())).toHaveLength(1);
    const later = await connect("chats-named-alone");
    const synced = await later.open(0, CAPS_MINOR, "test/1.0", ["chats"]);
    expect(of("thread", synced)).toEqual([]);
    expect(of("chat", synced).map((chat) => [chat.id, chat.title])).toContainEqual(["side-named", "Before a word"]);
  });

  it("keeps telling `chat` to such a connection after the object hibernates", async () => {
    await seed("chats-hibernate", 1);
    const live = await connect("chats-hibernate");
    await live.open(0, CAPS_MINOR, "test/1.0", ["chats"]);
    await evictDurableObject(syloStub(env, "chats-hibernate"));
    live.send({ type: "thread_set", thread: "side-1", archived: true });
    expect((await live.drain()).map((frame) => frame.type)).toEqual(["chat"]);
  });

  // That the one waiting is answered once the minute lets it through, and never after its connection closes, is src/chats-gets.test.ts's, on a fake clock.
  it("answers 120 `chats_get`s from one connection in a minute and no more for now, while another connection is still answered", async () => {
    await seed("chats-minute", 1);
    const device = await connect("chats-minute");
    await device.open(0, CAPS_MINOR, "test/1.0", ["chats"]);
    device.send(...Array.from({ length: 122 }, () => ({ type: "chats_get", limit: 1 }) as const));
    const answered = await device.drain();
    expect(of("chats_page", answered)).toHaveLength(120);
    expect(answered.filter((frame) => frame.type !== "chats_page")).toEqual([]);
    const other = await connect("chats-minute");
    await other.open(0, CAPS_MINOR, "test/1.0", ["chats"]);
    other.send({ type: "chats_get", limit: 1 });
    expect(of("chats_page", await other.drain())).toHaveLength(1);
    // the one left waiting goes with its connection
    device.close();
    await device.closed;
  });

  it("answers a first `chats_get` with no `before` from the newest, at most the page's own limit, and says whether more follow", async () => {
    await seed("chats-first-page", 3);
    const device = await connect("chats-first-page");
    await device.open(0, CAPS_MINOR, "test/1.0", ["chats"]);
    device.send({ type: "chats_get", limit: 2 });
    const [page] = of("chats_page", await device.drain());
    expect(page?.entries.map((entry) => entry.id)).toEqual(["side-3", "side-2"]);
    expect(page?.more).toBe(true);
    device.send({ type: "chats_get", limit: 2, before: { last: 1025, id: "side-2" } });
    const [last] = of("chats_page", await device.drain());
    expect(last).toEqual({ type: "chats_page", entries: [expect.objectContaining({ id: "side-1" })], more: false });
  });
});
