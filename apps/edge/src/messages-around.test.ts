// The messages around one message, in workerd (client protocol, rules 387 to 395): a dev user's Sylo, whose store is plaintext, answers the
// connection that asked alone with the thread's messages around a seq, nothing of another thread's, and `gone` for a seq that is erased, never
// was or is another thread's; an older connection gets `unknown_frame`. At the desk: the cut to the bound, a Sylo without keys, the minute's
// lists counted with the notes', and no word of a message in a log line.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { ArtifactRef } from "@sylo/loop/artifact-store";
import type { Around } from "@sylo/loop/store";
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import {
  type ClientFrame,
  MAX_AROUND,
  MAX_AROUND_TEXT,
  MAX_FRAME_BYTES,
  MESSAGES_AROUND_MINOR,
  MESSAGES_NEWEST_MINOR,
  type MessagesPageFrame,
  messagesPageFrameSchema,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import { fitNewest, MAX_PAGE_CARDS, MessagesAroundDesk, type MessagesAroundHost } from "./messages-around.ts";
import { newAllowances } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { SERVER_MINOR, SERVER_VERSION, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

// Without a model the person's messages wait in the queue, which is all these tests need of them.
vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

function ask(device: Device, ...frames: ClientFrame[]): Promise<ServerFrame[]> {
  device.send(...frames);
  return device.drain();
}

function pageOf(frames: readonly ServerFrame[], requestId: string): MessagesPageFrame {
  const found = frames.find((frame) => frame.type === "messages_page" && frame.requestId === requestId);
  if (found?.type !== "messages_page") {
    throw new Error(`no messages_page for ${requestId} among ${frames.map((frame) => frame.type).join(", ")}`);
  }
  return found;
}

const texts = (page: MessagesPageFrame): string[] => page.messages.map((message) => message.text);

describe("the messages around one, over the wire", () => {
  // seq 1 main "m1", 2 side-1 "s1a", 3 main "m2", 4 side-1 "s1b", 5 side-2 "t1", 6 main "m3", 7 side-1 "s1c"
  async function seeded(name: string): Promise<Device> {
    const device = await connect(name);
    await device.open(0, MESSAGES_AROUND_MINOR);
    device.send(
      { type: "send", clientMessageId: "c-1", text: "m1" },
      { type: "send", clientMessageId: "c-2", text: "s1a", thread: "side-1" },
      { type: "send", clientMessageId: "c-3", text: "m2" },
      { type: "send", clientMessageId: "c-4", text: "s1b", thread: "side-1" },
      { type: "send", clientMessageId: "c-5", text: "t1", thread: "side-2" },
      { type: "send", clientMessageId: "c-6", text: "m3" },
      { type: "send", clientMessageId: "c-7", text: "s1c", thread: "side-1" },
    );
    await device.until((frame) => frame.type === "message" && frame.seq === 7);
    await device.drain();
    return device;
  }

  it("gives the main thread's messages around a seq, oldest first, and a side thread's around one of its own, never the other's", async () => {
    const device = await seeded("around-threads");
    const main = pageOf(await ask(device, { type: "messages_around", requestId: "main-1", seq: 3, before: 5, after: 5 }), "main-1");
    expect(texts(main)).toEqual(["m1", "m2", "m3"]);
    expect(main).toEqual({
      type: "messages_page",
      requestId: "main-1",
      messages: [
        { seq: 1, at: expect.any(Number), from: "person", text: "m1", clientMessageId: "c-1" },
        { seq: 3, at: expect.any(Number), from: "person", text: "m2", clientMessageId: "c-3" },
        { seq: 6, at: expect.any(Number), from: "person", text: "m3", clientMessageId: "c-6" },
      ],
      found: true,
      moreBefore: false,
      moreAfter: false,
    });
    const side = pageOf(await ask(device, { type: "messages_around", requestId: "side-1", seq: 4, thread: "side-1", before: 1, after: 0 }), "side-1");
    expect(texts(side)).toEqual(["s1a", "s1b"]);
    expect(side).toMatchObject({ found: true, moreBefore: false, moreAfter: true });
    // The asked-for message alone, and the thread goes on both ways.
    const alone = pageOf(await ask(device, { type: "messages_around", requestId: "alone", seq: 3, before: 0, after: 0 }), "alone");
    expect(texts(alone)).toEqual(["m2"]);
    expect(alone).toMatchObject({ found: true, moreBefore: true, moreAfter: true });
    // The page holds no `thread` and no `turn`: the request names the thread.
    expect(JSON.stringify(side)).not.toContain('"thread"');
  });

  it("answers gone for a seq that is another thread's, never was, or belongs to a thread since erased, and the main thread is not touched by the erasure", async () => {
    const device = await seeded("around-gone");
    const gone = (requestId: string, seq: number, thread?: string): ClientFrame => ({
      type: "messages_around",
      requestId,
      seq,
      before: 3,
      after: 3,
      ...(thread === undefined ? {} : { thread }),
    });
    const answered = await ask(
      device,
      gone("other-thread", 2),
      gone("main-as-side", 3, "side-1"),
      gone("never", 99),
      gone("other-side", 5, "side-1"),
      gone("unknown-thread", 3, "nowhere"),
    );
    for (const requestId of ["other-thread", "main-as-side", "never", "other-side", "unknown-thread"]) {
      expect(pageOf(answered, requestId)).toEqual({
        type: "messages_page",
        requestId,
        messages: [],
        found: false,
        moreBefore: false,
        moreAfter: false,
        code: "gone",
      });
    }
    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased");
    await device.drain();
    const after = await ask(device, gone("erased", 4, "side-1"), gone("main", 3));
    expect(pageOf(after, "erased")).toMatchObject({ messages: [], code: "gone" });
    expect(texts(pageOf(after, "main"))).toEqual(["m1", "m2", "m3"]);
    // The erasure took seq 8; it is no message.
    expect(pageOf(await ask(device, gone("erasure", 8)), "erasure")).toMatchObject({ code: "gone" });
  });

  it("answers the asking connection alone, whichever connection of the person it is", async () => {
    const device = await seeded("around-alone");
    const other = await connect("around-alone");
    await other.open(7, MESSAGES_AROUND_MINOR);
    const mine = await ask(device, { type: "messages_around", requestId: "mine", seq: 3, before: 1, after: 1 });
    expect(pageOf(mine, "mine")).toMatchObject({ found: true });
    expect(await other.drain()).toEqual([]);
  });

  it("refuses a connection of minor 29, as an unknown frame, and a count past 20 or a seq of 0 as invalid", async () => {
    const device = await connect("around-minors");
    await device.open(0, MESSAGES_AROUND_MINOR - 1);
    const asked: ClientFrame = { type: "messages_around", requestId: "r-1", seq: 1, before: 1, after: 1 };
    expect(await ask(device, asked)).toEqual([{ type: "error", code: "unknown_frame", version: SERVER_VERSION }]);
    const newer = await connect("around-minors");
    const welcome = await newer.open(0, MESSAGES_AROUND_MINOR);
    expect(welcome[0]).toMatchObject({ type: "welcome", minor: MESSAGES_AROUND_MINOR, serverMinor: SERVER_MINOR });
    for (const bad of [
      { ...asked, before: MAX_AROUND + 1 },
      { ...asked, after: MAX_AROUND + 1 },
      { ...asked, seq: 0 },
      { ...asked, before: -1 },
    ]) {
      newer.sendText(JSON.stringify({ v: 1, ...bad }));
      expect(await newer.drain()).toEqual([{ type: "error", code: "invalid_frame", version: SERVER_VERSION }]);
    }
    expect(pageOf(await ask(newer, { ...asked, before: MAX_AROUND, after: MAX_AROUND }), "r-1")).toMatchObject({ code: "gone" });
  });
});

describe("a thread's newest messages, over the wire", () => {
  // seq 1 main "m1", 2 side-1 "s1a", 3 main "m2", 4 side-1 "s1b", 5 side-2 "t1", 6 main "m3", 7 side-1 "s1c"
  async function seeded(name: string, minor = MESSAGES_NEWEST_MINOR): Promise<Device> {
    const device = await connect(name);
    await device.open(0, minor);
    device.send(
      { type: "send", clientMessageId: "c-1", text: "m1" },
      { type: "send", clientMessageId: "c-2", text: "s1a", thread: "side-1" },
      { type: "send", clientMessageId: "c-3", text: "m2" },
      { type: "send", clientMessageId: "c-4", text: "s1b", thread: "side-1" },
      { type: "send", clientMessageId: "c-5", text: "t1", thread: "side-2" },
      { type: "send", clientMessageId: "c-6", text: "m3" },
      { type: "send", clientMessageId: "c-7", text: "s1c", thread: "side-1" },
    );
    await device.until((frame) => frame.type === "message" && frame.seq === 7);
    await device.drain();
    return device;
  }
  const newest = (requestId: string, thread: string | undefined, before: number): ClientFrame => ({
    type: "messages_around",
    requestId,
    newest: true,
    ...(thread === undefined ? {} : { thread }),
    before,
    after: 0,
  });

  it("gives the newest messages of a thread with no seq, oldest first, and no other thread's, found with what holds older", async () => {
    const device = await seeded("newest-threads");
    const two = pageOf(await ask(device, newest("two", "side-1", 2)), "two");
    expect(two).toEqual({
      type: "messages_page",
      requestId: "two",
      messages: [
        { seq: 4, at: expect.any(Number), from: "person", text: "s1b", clientMessageId: "c-4" },
        { seq: 7, at: expect.any(Number), from: "person", text: "s1c", clientMessageId: "c-7" },
      ],
      found: true,
      moreBefore: true,
      moreAfter: false,
    });
    const all = pageOf(await ask(device, newest("all", "side-1", 20)), "all");
    expect(texts(all)).toEqual(["s1a", "s1b", "s1c"]);
    expect(all).toMatchObject({ found: true, moreBefore: false, moreAfter: false });
    expect(texts(pageOf(await ask(device, newest("other", "side-2", 20)), "other"))).toEqual(["t1"]);
    expect(messagesPageFrameSchema.safeParse(all).success).toBe(true);
    // The page is a read: asking again reads again, and a message written since is in it.
    device.send({ type: "send", clientMessageId: "c-8", text: "s1d", thread: "side-1" });
    await device.until((frame) => frame.type === "message" && frame.seq === 8);
    await device.drain();
    expect(texts(pageOf(await ask(device, newest("again", "side-1", 2)), "again"))).toEqual(["s1c", "s1d"]);
  });

  it("reads the main thread's newest without a thread: its messages only, oldest first, and no side thread's", async () => {
    const device = await seeded("newest-main");
    const two = pageOf(await ask(device, newest("two", undefined, 2)), "two");
    expect(texts(two)).toEqual(["m2", "m3"]);
    expect(two).toMatchObject({ found: true, moreBefore: true, moreAfter: false });
    const all = pageOf(await ask(device, newest("all", undefined, 20)), "all");
    expect(texts(all)).toEqual(["m1", "m2", "m3"]);
    expect(all).toMatchObject({ found: true, moreBefore: false });
    expect(messagesPageFrameSchema.safeParse(all).success).toBe(true);
    // a side thread that holds more of the sync's latest messages than the main thread does leaves the main thread's own page whole
    device.send({ type: "send", clientMessageId: "c-8", text: "s1d", thread: "side-1" });
    await device.until((frame) => frame.type === "message" && frame.seq === 8);
    await device.drain();
    expect(texts(pageOf(await ask(device, newest("again", undefined, 3)), "again"))).toEqual(["m1", "m2", "m3"]);
  });

  it("answers gone for a thread never written in, unknown or erased, and for a main thread that holds no message", async () => {
    const device = await seeded("newest-gone");
    const gone = { messages: [], found: false, moreBefore: false, moreAfter: false, code: "gone" };
    const answered = await ask(device, newest("unknown", "nowhere", 20));
    expect(pageOf(answered, "unknown")).toEqual({ type: "messages_page", requestId: "unknown", ...gone });
    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased");
    await device.drain();
    expect(pageOf(await ask(device, newest("erased", "side-1", 20)), "erased")).toMatchObject(gone);
    expect(texts(pageOf(await ask(device, newest("kept", "side-2", 20)), "kept"))).toEqual(["t1"]);
    const empty = await connect("newest-gone-main");
    await empty.open(0, MESSAGES_NEWEST_MINOR);
    empty.send({ type: "send", clientMessageId: "c-1", text: "side only", thread: "side-1" });
    await empty.until((frame) => frame.type === "message" && frame.seq === 1);
    await empty.drain();
    expect(pageOf(await ask(empty, newest("main", undefined, 20)), "main")).toMatchObject(gone);
  });

  it("refuses a frame with both seq and newest, an after, no before or a before past 20 as invalid, and answers the connection alone", async () => {
    const device = await seeded("newest-invalid");
    const base = { v: 1, type: "messages_around", requestId: "bad", newest: true, thread: "side-1", before: 5, after: 0 };
    for (const bad of [
      { ...base, thread: undefined, seq: 4 },
      { ...base, seq: 4 },
      { ...base, after: 1 },
      { ...base, before: 0 },
      { ...base, before: MAX_AROUND + 1 },
      { ...base, newest: false },
    ]) {
      device.sendText(JSON.stringify(bad));
      expect(await device.drain()).toEqual([{ type: "error", code: "invalid_frame", version: SERVER_VERSION }]);
    }
    const other = await connect("newest-invalid");
    await other.open(7, MESSAGES_NEWEST_MINOR);
    expect(pageOf(await ask(device, newest("mine", "side-1", 5)), "mine")).toMatchObject({ found: true });
    expect(await other.drain()).toEqual([]);
  });

  it("is taken from a connection of 244 and refused as invalid from one of 243 or less, the seq read still taken there", async () => {
    const older = await connect("newest-minors");
    await older.open(0, MESSAGES_NEWEST_MINOR - 1);
    older.send({ type: "send", clientMessageId: "c-1", text: "hello", thread: "side-1" });
    await older.until((frame) => frame.type === "message" && frame.seq === 1);
    await older.drain();
    older.sendText(JSON.stringify({ v: 1, ...newest("old", "side-1", 5) }));
    expect(await older.drain()).toEqual([{ type: "error", code: "invalid_frame", version: SERVER_VERSION }]);
    expect(pageOf(await ask(older, { type: "messages_around", requestId: "seq", seq: 1, thread: "side-1", before: 1, after: 1 }), "seq")).toMatchObject({
      found: true,
    });
    const current = await connect("newest-minors");
    const welcome = await current.open(0, MESSAGES_NEWEST_MINOR);
    expect(welcome[0]).toMatchObject({ type: "welcome", minor: MESSAGES_NEWEST_MINOR, serverMinor: SERVER_MINOR });
    expect(texts(pageOf(await ask(current, newest("new", "side-1", 5)), "new"))).toEqual(["hello"]);
  });
});

describe("the messages around one, at the desk", () => {
  async function withDesk(
    name: string,
    run: (
      desk: MessagesAroundDesk,
      seen: { sent: ServerFrame[]; logs: string[]; rekeys: number },
      store: PlainStore,
      room: { ready: boolean; allowances: ReturnType<typeof newAllowances> },
    ) => Promise<void>,
    around?: (store: PlainStore) => MessagesAroundHost["transcript"],
    cards?: MessagesAroundHost["cards"],
    turns?: MessagesAroundHost["turns"],
    openers?: MessagesAroundHost["openers"],
  ): Promise<void> {
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      const seen: { sent: ServerFrame[]; logs: string[]; rekeys: number } = { sent: [], logs: [], rekeys: 0 };
      const store = new PlainStore(state.storage, "local");
      const room = { ready: true, allowances: newAllowances() };
      const desk = new MessagesAroundDesk({
        log: (event: LogEvent, fields: LogFields) => seen.logs.push(JSON.stringify({ event, ...fields })),
        transcript: around === undefined ? store.transcript : around(store),
        now: () => Date.now(),
        ready: () => room.ready,
        sendTo: (_socket, frame) => seen.sent.push(frame),
        rekey: () => {
          seen.rekeys += 1;
        },
        get allowances() {
          return room.allowances;
        },
        ...(cards === undefined ? {} : { cards }),
        ...(turns === undefined ? {} : { turns }),
        ...(openers === undefined ? {} : { openers }),
      });
      await run(desk, seen, store, room);
    });
  }

  function socket(): WebSocket {
    const { webSocket } = new Response(null, { status: 101, webSocket: new WebSocketPair()[0] });
    if (webSocket === null) {
      throw new Error("no socket");
    }
    return webSocket;
  }

  const wide = (n: number, size: number): string => String.fromCodePoint(0x1f994).repeat(size) + n;

  it("keeps the message asked for and cuts the far ends first, a side growing by whole messages until one would pass the bound", async () => {
    await withDesk("around-cut", async (desk, seen, store) => {
      // Ten messages of 3000 code points: the bound holds five of them.
      for (let n = 1; n <= 10; n++) {
        await store.transcript.admit({ from: "person", text: wide(n, 2999), clientMessageId: `c-${n}` }, n * 1000);
      }
      await desk.read(socket(), { type: "messages_around", requestId: "cut-1", seq: 5, before: 4, after: 4 });
      const page = pageOf(seen.sent, "cut-1");
      expect(page.messages.map((message) => message.seq)).toEqual([3, 4, 5, 6, 7]);
      expect(page).toMatchObject({ found: true, moreBefore: true, moreAfter: true });
      expect(messagesPageFrameSchema.safeParse(page).success).toBe(true);
      // Cut on the after side only: the store had every message before it, and the page lost none.
      await desk.read(socket(), { type: "messages_around", requestId: "cut-2", seq: 2, before: 1, after: 4 });
      const near = pageOf(seen.sent, "cut-2");
      expect(near.messages.map((message) => message.seq)).toEqual([1, 2, 3, 4, 5]);
      expect(near).toMatchObject({ found: true, moreBefore: false, moreAfter: true });
      // One message at the bound is the page.
      const big = await store.transcript.commit({ from: "sylo", text: "x".repeat(MAX_AROUND_TEXT), messageId: "m-big" }, 20_000);
      await desk.read(socket(), { type: "messages_around", requestId: "cut-3", seq: big.message.seq, before: 20, after: 20 });
      expect(pageOf(seen.sent, "cut-3")).toMatchObject({
        messages: [expect.objectContaining({ seq: 11, from: "sylo", messageId: "m-big" })],
        found: true,
        moreBefore: true,
        moreAfter: false,
      });
    });
  });

  it("keeps the widest page it can send, 41 messages of the most text and the most cards, within a frame", () => {
    const widest = (index: number): ArtifactRef => ({
      id: `${String(index).padStart(2, "0")}${"x".repeat(20)}`,
      kind: "document",
      format: "md",
      title: "\u{1F994}".repeat(120),
      version: 2_000_000_000,
      state: "writing",
      excerpt: "\u{1F994}".repeat(600),
      bytes: 1_048_576,
      at: "2026-10-16T09:00:00.000Z",
      changedAt: "2026-10-16T09:00:00.000Z",
      kept: false,
      runId: "r".repeat(64),
      thread: "t".repeat(64),
      seq: 2_000_000_000,
    });
    let cards = 0;
    const messages: MessagesPageFrame["messages"] = Array.from({ length: 2 * MAX_AROUND + 1 }, (_, index) => {
      const refs = Array.from({ length: Math.min(4, MAX_PAGE_CARDS - cards) }, (_unused, offset) => widest(cards + offset));
      cards += refs.length;
      return {
        seq: 2_000_000_000 - 100 + index,
        at: 9_007_199_254_740_991,
        from: "sylo" as const,
        // All the page's words in the first message, in the widest characters.
        text: index === 0 ? "\u{1F994}".repeat(MAX_AROUND_TEXT - 40) : "x",
        messageId: "m".repeat(64),
        runId: "r".repeat(64),
        ...(refs.length === 0 ? {} : { artifacts: refs }),
      };
    });
    const page: MessagesPageFrame = { type: "messages_page", requestId: "r".repeat(64), messages, found: true, moreBefore: true, moreAfter: true };
    expect(messagesPageFrameSchema.safeParse(page).error?.issues.slice(0, 3)).toBeUndefined();
    expect(new TextEncoder().encode(encodeServerFrame(page, SERVER_MINOR)).byteLength).toBeLessThan(MAX_FRAME_BYTES);
  });

  it("names the turn of each message of your Sylo's that a turn wrote (rule 172), a run's the turn that started it, none of a person's, and none when the names can't be read", async () => {
    const asked: number[][] = [];
    const turns: MessagesAroundHost["turns"] = (seqs) => {
      asked.push([...seqs]);
      return new Map(seqs.map((seq) => [seq, `turn-${seq}`]));
    };
    await withDesk(
      "around-turns",
      async (desk, seen, store) => {
        await store.transcript.admit({ from: "person", text: "ask", clientMessageId: "c-1" }, 1000);
        await store.transcript.commit({ from: "sylo", text: "On it.", messageId: "m-1" }, 2000);
        await store.transcript.commit({ from: "sylo", text: "Done.", messageId: "m-2" }, 3000);
        await store.transcript.commit({ from: "sylo", text: "A run's report.", messageId: "m-3", runId: "run-1" }, 4000);
        await desk.read(socket(), { type: "messages_around", requestId: "turns-1", seq: 2, before: 3, after: 3 });
        const page = pageOf(seen.sent, "turns-1");
        expect(page.messages.map((message) => (message.from === "sylo" ? message.turn : "person"))).toEqual(["person", "turn-2", "turn-3", "turn-4"]);
        // only your Sylo's messages are looked up, a run's among them: its reply names the turn that started it
        expect(asked).toEqual([[2, 3, 4]]);
        expect(messagesPageFrameSchema.safeParse(page).success).toBe(true);
      },
      undefined,
      undefined,
      turns,
    );
    await withDesk(
      "around-turns-failing",
      async (desk, seen, store) => {
        await store.transcript.commit({ from: "sylo", text: "reply", messageId: "m-1" }, 1000);
        await desk.read(socket(), { type: "messages_around", requestId: "turns-2", seq: 1, before: 0, after: 0 });
        expect(pageOf(seen.sent, "turns-2")).toMatchObject({ found: true, messages: [expect.not.objectContaining({ turn: expect.anything() })] });
      },
      undefined,
      undefined,
      () => {
        throw new Error("locked");
      },
    );
  });

  it("names the message that opened the reply a run's message was started in (rule 172, reply_opener), on a run's message alone, and none when it can't be read", async () => {
    const asked: number[][] = [];
    const turns: MessagesAroundHost["turns"] = (seqs) => new Map(seqs.map((seq) => [seq, "turn-1"]));
    const openers: MessagesAroundHost["openers"] = (seqs) => {
      asked.push([...seqs]);
      return new Map(seqs.map((seq) => [seq, `ask-${seq}`]));
    };
    await withDesk(
      "around-openers",
      async (desk, seen, store) => {
        await store.transcript.commit({ from: "sylo", text: "On it.", messageId: "m-1" }, 1000);
        await store.transcript.commit({ from: "sylo", text: "A run's report.", messageId: "m-2", runId: "run-1" }, 2000);
        await desk.read(socket(), { type: "messages_around", requestId: "openers-1", seq: 1, before: 0, after: 3 });
        const page = pageOf(seen.sent, "openers-1");
        expect(page.messages.map((message) => (message.from === "sylo" ? (message.opener ?? null) : "person"))).toEqual([null, "ask-2"]);
        // it is looked up with the turns, and only a run's message takes it
        expect(asked).toEqual([[1, 2]]);
        expect(messagesPageFrameSchema.safeParse(page).success).toBe(true);
      },
      undefined,
      undefined,
      turns,
      openers,
    );
    await withDesk(
      "around-openers-failing",
      async (desk, seen, store) => {
        await store.transcript.commit({ from: "sylo", text: "A run's report.", messageId: "m-1", runId: "run-1" }, 1000);
        await desk.read(socket(), { type: "messages_around", requestId: "openers-2", seq: 1, before: 0, after: 0 });
        expect(pageOf(seen.sent, "openers-2")).toMatchObject({ found: true, messages: [expect.not.objectContaining({ opener: expect.anything() })] });
      },
      undefined,
      undefined,
      turns,
      () => {
        throw new Error("locked");
      },
    );
  });

  it("carries the cards of the messages it holds, 16 in all and the newest messages' first, and none when they can't be read", async () => {
    const card = (seq: number, index: number): ArtifactRef => ({
      id: `${String(seq).padStart(2, "0")}${String(index).padStart(2, "0")}${"x".repeat(18)}`,
      kind: "document",
      format: "md",
      title: "Report",
      version: 1,
      state: "ready",
      excerpt: "",
      bytes: 1,
      at: "2026-10-16T09:00:00.000Z",
      changedAt: "2026-10-16T09:00:00.000Z",
      kept: false,
      seq,
    });
    const cards: MessagesAroundHost["cards"] = async (seqs) => new Map(seqs.map((seq) => [seq, [0, 1, 2, 3].map((index) => card(seq, index))]));
    await withDesk(
      "around-cards",
      async (desk, seen, store) => {
        for (let n = 1; n <= 7; n++) {
          await store.transcript.commit({ from: "sylo", text: `reply ${n}`, messageId: `m-${n}` }, n * 1000);
        }
        await desk.read(socket(), { type: "messages_around", requestId: "cards-1", seq: 4, before: 3, after: 3 });
        const page = pageOf(seen.sent, "cards-1");
        const counts = page.messages.map((message) => (message.from === "sylo" ? (message.artifacts?.length ?? 0) : 0));
        expect(counts).toEqual([0, 0, 0, 4, 4, 4, 4]);
        expect(messagesPageFrameSchema.safeParse(page).success).toBe(true);
      },
      undefined,
      cards,
    );
    await withDesk(
      "around-cards-failing",
      async (desk, seen, store) => {
        await store.transcript.commit({ from: "sylo", text: "reply", messageId: "m-1" }, 1000);
        await desk.read(socket(), { type: "messages_around", requestId: "cards-2", seq: 1, before: 0, after: 0 });
        expect(pageOf(seen.sent, "cards-2")).toMatchObject({ found: true, messages: [expect.not.objectContaining({ artifacts: expect.anything() })] });
      },
      undefined,
      () => Promise.reject(new Error("locked")),
    );
  });

  it("cuts a newest read from its older end: the newest stay, each older one while the bound allows, and the first that would pass it stays out with every older one", async () => {
    await withDesk("newest-cut", async (desk, seen, store) => {
      // Ten messages of 3000 code points in a side thread, and a main message that is no part of it: the bound holds five.
      for (let n = 1; n <= 10; n++) {
        await store.transcript.admit({ from: "person", text: wide(n, 2999), clientMessageId: `c-${n}`, thread: "side-1" }, n * 1000);
      }
      await store.transcript.admit({ from: "person", text: "main", clientMessageId: "c-main" }, 20_000);
      await desk.read(socket(), { type: "messages_around", requestId: "cut-1", newest: true, thread: "side-1", before: 20, after: 0 });
      const page = pageOf(seen.sent, "cut-1");
      expect(page.messages.map((message) => message.seq)).toEqual([6, 7, 8, 9, 10]);
      expect(page).toMatchObject({ found: true, moreBefore: true, moreAfter: false });
      expect(messagesPageFrameSchema.safeParse(page).success).toBe(true);
      // Asked for fewer than the bound holds, the store's own answer says the thread goes on.
      await desk.read(socket(), { type: "messages_around", requestId: "cut-2", newest: true, thread: "side-1", before: 3, after: 0 });
      expect(pageOf(seen.sent, "cut-2")).toMatchObject({ found: true, moreBefore: true, moreAfter: false });
      expect(pageOf(seen.sent, "cut-2").messages.map((message) => message.seq)).toEqual([8, 9, 10]);
      // One message at the bound is the page.
      const big = await store.transcript.commit({ from: "sylo", text: "x".repeat(MAX_AROUND_TEXT), messageId: "m-big", thread: "side-1" }, 30_000);
      await desk.read(socket(), { type: "messages_around", requestId: "cut-3", newest: true, thread: "side-1", before: 20, after: 0 });
      expect(pageOf(seen.sent, "cut-3")).toMatchObject({
        messages: [expect.objectContaining({ seq: big.message.seq, from: "sylo", messageId: "m-big" })],
        found: true,
        moreBefore: true,
        moreAfter: false,
      });
    });
  });

  it("fits a newest read: nothing cut under the bound, and the newest is never cut for an older message that fits", () => {
    const line = (seq: number, size: number) => ({ seq, at: seq, from: "person" as const, text: "a".repeat(size), clientMessageId: `c-${seq}` });
    expect(fitNewest([])).toEqual({ messages: [], cutBefore: false, cutAfter: false });
    const small = [line(1, 10), line(2, 10)];
    expect(fitNewest(small)).toEqual({ messages: small, cutBefore: false, cutAfter: false });
    // The older message that would pass the bound stays out, and so does the one before it, though that one is small.
    const mixed = [line(1, 5), line(2, MAX_AROUND_TEXT), line(3, 10)];
    expect(fitNewest(mixed)).toEqual({ messages: [line(3, 10)], cutBefore: true, cutAfter: false });
  });

  it("answers a newest read of a Sylo without keys no_keys, of a locked store no_keys, and logs counts and codes, no word of a message", async () => {
    await withDesk("newest-locked", async (desk, seen, store, room) => {
      await store.transcript.admit({ from: "person", text: "the canary word", clientMessageId: "c-1", thread: "side-1" }, 1000);
      const newestOf = (requestId: string, thread: string): Parameters<typeof desk.read>[1] => ({
        type: "messages_around",
        requestId,
        newest: true,
        thread,
        before: 5,
        after: 0,
      });
      await desk.read(socket(), newestOf("r-ok", "side-1"));
      await desk.read(socket(), newestOf("r-gone", "side-9"));
      room.ready = false;
      await desk.read(socket(), newestOf("r-locked", "side-1"));
      expect(pageOf(seen.sent, "r-ok")).toMatchObject({ found: true, moreBefore: false, moreAfter: false });
      expect(pageOf(seen.sent, "r-gone")).toMatchObject({ messages: [], found: false, code: "gone" });
      expect(pageOf(seen.sent, "r-locked")).toEqual({
        type: "messages_page",
        requestId: "r-locked",
        messages: [],
        found: false,
        moreBefore: false,
        moreAfter: false,
        code: "no_keys",
      });
      expect(seen.rekeys).toBe(1);
      expect(seen.logs).toEqual([
        JSON.stringify({ event: "messages.around", messages: 1, found: true, more_before: false, more_after: false }),
        JSON.stringify({ event: "messages.around", code: "gone" }),
        JSON.stringify({ event: "messages.around", code: "no_keys" }),
      ]);
      expect(seen.logs.join("\n")).not.toContain("canary");
    });
    await withDesk(
      "newest-store-locked",
      async (desk, seen) => {
        await desk.read(socket(), { type: "messages_around", requestId: "r-1", newest: true, thread: "side-1", before: 5, after: 0 });
        expect(pageOf(seen.sent, "r-1")).toMatchObject({ messages: [], found: false, code: "no_keys" });
        expect(seen.rekeys).toBe(1);
      },
      () => ({
        around: (): Promise<Around> => Promise.reject(new SealedStoreLocked()),
        newest: (): Promise<Around> => Promise.reject(new SealedStoreLocked()),
      }),
    );
  });

  it("counts a newest read among the minute's 300 lists, with the seq reads and the notes'", async () => {
    await withDesk("newest-busy", async (desk, seen, store, room) => {
      await store.transcript.admit({ from: "person", text: "hello", clientMessageId: "c-1", thread: "side-1" }, 1000);
      for (let n = 0; n < 299; n++) {
        room.allowances.lists.take(Date.now());
      }
      await desk.read(socket(), { type: "messages_around", requestId: "r-last", newest: true, thread: "side-1", before: 5, after: 0 });
      await desk.read(socket(), { type: "messages_around", requestId: "r-over", newest: true, thread: "side-1", before: 5, after: 0 });
      expect(pageOf(seen.sent, "r-last")).toMatchObject({ found: true });
      expect(pageOf(seen.sent, "r-over")).toMatchObject({ messages: [], found: false, code: "busy" });
    });
  });

  it("answers a Sylo without keys no_keys, asks for a session, and reads nothing", async () => {
    await withDesk("around-locked", async (desk, seen, store, room) => {
      await store.transcript.admit({ from: "person", text: "hello", clientMessageId: "c-1" }, 1000);
      room.ready = false;
      await desk.read(socket(), { type: "messages_around", requestId: "r-1", seq: 1, before: 0, after: 0 });
      await desk.read(socket(), { type: "messages_around", requestId: "r-2", seq: 99, before: 0, after: 0 });
      // One answer for a seq it holds and one it doesn't: it says nothing of any message.
      const locked = { messages: [], found: false, moreBefore: false, moreAfter: false, code: "no_keys" };
      expect(seen.sent).toEqual([
        { type: "messages_page", requestId: "r-1", ...locked },
        { type: "messages_page", requestId: "r-2", ...locked },
      ]);
      expect(seen.rekeys).toBe(2);
    });
  });

  it("answers no_keys, and asks for a session, when the store turns out to be locked", async () => {
    await withDesk(
      "around-store-locked",
      async (desk, seen) => {
        await desk.read(socket(), { type: "messages_around", requestId: "r-1", seq: 1, before: 0, after: 0 });
        expect(seen.sent).toEqual([
          { type: "messages_page", requestId: "r-1", messages: [], found: false, moreBefore: false, moreAfter: false, code: "no_keys" },
        ]);
        expect(seen.rekeys).toBe(1);
      },
      () => ({
        around: (): Promise<Around> => Promise.reject(new SealedStoreLocked()),
        newest: (): Promise<Around> => Promise.reject(new SealedStoreLocked()),
      }),
    );
  });

  it("refuses past the minute's 300 lists, counted with the notes' and the pages', and reads nothing then", async () => {
    await withDesk("around-busy", async (desk, seen, store, room) => {
      await store.transcript.admit({ from: "person", text: "hello", clientMessageId: "c-1" }, 1000);
      // Lists of the notes and the pages took 299 of them.
      for (let n = 0; n < 299; n++) {
        room.allowances.lists.take(Date.now());
      }
      await desk.read(socket(), { type: "messages_around", requestId: "r-last", seq: 1, before: 0, after: 0 });
      await desk.read(socket(), { type: "messages_around", requestId: "r-over", seq: 1, before: 0, after: 0 });
      expect(pageOf(seen.sent, "r-last")).toMatchObject({ found: true });
      expect(pageOf(seen.sent, "r-over")).toEqual({
        type: "messages_page",
        requestId: "r-over",
        messages: [],
        found: false,
        moreBefore: false,
        moreAfter: false,
        code: "busy",
      });
    });
  });

  it("logs counts and codes, and no word of a message", async () => {
    await withDesk("around-logs", async (desk, seen, store) => {
      await store.transcript.admit({ from: "person", text: "the canary word", clientMessageId: "c-1" }, 1000);
      await desk.read(socket(), { type: "messages_around", requestId: "r-1", seq: 1, before: 1, after: 1 });
      await desk.read(socket(), { type: "messages_around", requestId: "r-2", seq: 9, before: 1, after: 1 });
      expect(seen.logs).toEqual([
        JSON.stringify({ event: "messages.around", messages: 1, found: true, more_before: false, more_after: false }),
        JSON.stringify({ event: "messages.around", code: "gone" }),
      ]);
      expect(seen.logs.join("\n")).not.toContain("canary");
    });
  });
});
