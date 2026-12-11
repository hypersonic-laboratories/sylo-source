import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import { type ClientFrame, PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocketLike } from "./connection.ts";
import { isKeptChat, KEEP_MAIN, KEPT_VERSION, type KeptChat, readableKept } from "./kept-chat.ts";
import { ChatStore } from "./store.ts";

const AT = Date.UTC(2026, 9, 22, 9, 0, 0);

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
    if (!decoded.ok) {
      throw new Error(`refused: ${decoded.code}`);
    }
    this.sent.push(decoded.frame);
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
      ? { seq, at: AT + seq, from: "sylo", text: `line ${seq}`, messageId: `m-${seq}` }
      : { seq, at: AT + seq, from: "person", text: `line ${seq}`, clientMessageId: `c-${seq}` }),
    ...(thread === undefined ? {} : { thread }),
  }) as ServerFrame;
const run = (from: number, to: number, thread?: string) => Array.from({ length: to - from + 1 }, (_, n) => line(from + n, thread));

function store(kept?: KeptChat) {
  const sockets: FakeSocket[] = [];
  let next = 0;
  const chat = new ChatStore({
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
  // the main thread's rows: the snapshot's items hold every thread's, which the screen shows one at a time
  const texts = () => chat.getSnapshot().items.flatMap((item) => ("text" in item && (!("thread" in item) || item.thread === undefined) ? [item.text] : []));
  const open = async () => {
    chat.start();
    await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
    const socket = sockets.at(-1) as FakeSocket;
    socket.accept();
    return socket;
  };
  return { chat, texts, open };
}

/** A chat that synced 1 to 100 of the main thread and 101 to 140 of side thread "s1", then kept what it would keep. */
async function keptAfterSync(): Promise<KeptChat> {
  const t = store();
  const socket = await t.open();
  socket.receive(
    { type: "welcome", minor: 30, latestSeq: 140, serverMinor: 30 },
    ...run(1, 100),
    ...run(101, 140, "s1"),
    { type: "reaction", seq: 99, at: AT, emoji: "👍" },
    { type: "thread", thread: "s1", at: AT, title: "Trip", pinned: true, archived: false },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  );
  expect(t.chat.getSnapshot().hasSynced).toBe(true);
  expect(t.chat.isKeepable).toBe(true);
  const kept = { v: KEPT_VERSION, minor: PROTOCOL_MINOR, ...t.chat.keepable(20) };
  t.chat.stop();
  return JSON.parse(JSON.stringify(kept)) as KeptChat;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});
afterEach(() => vi.useRealTimers());

describe("the chat kept for the next launch", () => {
  it("keeps the newest of the main thread and of each side thread, their reactions and titles, and the highest seq heard", async () => {
    const kept = await keptAfterSync();
    expect(isKeptChat(kept)).toBe(true);
    const main = kept.frames.filter((frame) => frame.thread === undefined).map((frame) => frame.seq);
    const side = kept.frames.filter((frame) => frame.thread === "s1").map((frame) => frame.seq);
    expect(main).toEqual(Array.from({ length: KEEP_MAIN }, (_, n) => 100 - KEEP_MAIN + 1 + n));
    expect(side).toEqual(Array.from({ length: 20 }, (_, n) => 121 + n));
    expect(kept.reactions).toEqual([[99, "👍"]]);
    expect(kept.threads).toMatchObject([{ thread: "s1", title: "Trip", pinned: true, archived: false }]);
    expect(kept.lastSeq).toBe(140);
  });

  it("shows a picture's old title, cut on a code point by an earlier Sylo, at its last word when the kept chat comes back", () => {
    const old = "A hedgehog sitting in a patch of autumn leaves, warm late-afternoon light, soft watercolour illustration, cozy and frien";
    const picture = {
      id: "p".repeat(22),
      kind: "picture",
      format: "webp",
      title: old,
      version: 1,
      state: "ready",
      excerpt: "512x384",
      bytes: 10,
      at: "2026-10-26T09:00:00.000Z",
      changedAt: "2026-10-26T09:00:00.000Z",
      kept: false,
    } as const;
    const message = { type: "message", seq: 2, at: AT, from: "sylo", text: "Here it is.", messageId: "m-2", artifacts: [picture] } as ServerFrame;
    const kept = {
      v: KEPT_VERSION,
      minor: PROTOCOL_MINOR,
      frames: [message],
      reactions: [],
      syloReactions: [],
      threads: [],
      lastSeq: 2,
    } as unknown as KeptChat;
    const t = store(kept);
    expect(t.chat.getSnapshot().items[0]).toMatchObject({ artifacts: [{ title: `${old.slice(0, -5).trimEnd()}\u2026` }] });
    expect(t.chat.getSnapshot().documents).toMatchObject([{ title: `${old.slice(0, -5).trimEnd()}\u2026` }]);
  });

  it("shows what was kept before the connection opens, and asks only for what is newer", async () => {
    const kept = await keptAfterSync();
    const t = store(kept);
    const before = t.chat.getSnapshot();
    expect(before.isRestored).toBe(true);
    expect(before.hasSynced).toBe(false);
    expect(t.texts().slice(-2)).toEqual(["line 99", "line 100"]);
    const socket = await t.open();
    expect(socket.sent.find((frame) => frame.type === "hello")).toMatchObject({ type: "hello", afterSeq: 140 });
    socket.receive(
      { type: "welcome", minor: 30, latestSeq: 142, serverMinor: 30 },
      ...run(141, 142),
      { type: "presence", state: "idle", since: AT },
      {
        type: "pong",
      },
    );
    const after = t.chat.getSnapshot();
    expect(after.hasSynced).toBe(true);
    expect(after.isRestored).toBe(false);
    expect(t.texts().slice(-4)).toEqual(["line 99", "line 100", "line 141", "line 142"]);
  });

  it("puts the replay in place of what was kept when more came than the sync replays (a gap)", async () => {
    const kept = await keptAfterSync();
    const t = store(kept);
    const socket = await t.open();
    socket.receive(
      { type: "welcome", minor: 30, latestSeq: 900, serverMinor: 30 },
      ...run(701, 900),
      { type: "presence", state: "idle", since: AT },
      {
        type: "pong",
      },
    );
    const texts = t.texts();
    expect(texts).not.toContain("line 100");
    expect(texts.at(-1)).toBe("line 900");
  });

  it("drops what was kept when your Sylo's transcript started over (a reset)", async () => {
    const kept = await keptAfterSync();
    const t = store(kept);
    const socket = await t.open();
    socket.receive(
      { type: "welcome", minor: 30, latestSeq: 3, serverMinor: 30 },
      ...run(1, 3),
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    expect(t.texts()).toEqual(["line 1", "line 2", "line 3"]);
  });

  it("takes nothing it can't read as a kept chat", () => {
    const empty = { v: KEPT_VERSION, minor: PROTOCOL_MINOR, frames: [], reactions: [], syloReactions: [], threads: [], lastSeq: 0 };
    expect(isKeptChat(empty)).toBe(true);
    expect(isKeptChat({ ...empty, v: 1 })).toBe(false);
    // kept by an app of another protocol minor (an update came since): it starts bare
    expect(isKeptChat({ ...empty, minor: PROTOCOL_MINOR - 1 })).toBe(false);
    expect(isKeptChat({ ...empty, frames: [{ type: "message" }] })).toBe(false);
    // a frame this app's codec doesn't read as one (a member it doesn't know the shape of) is refused, not drawn
    expect(isKeptChat({ ...empty, frames: [{ type: "message", seq: 1, at: AT, from: "sylo", text: 5, messageId: "m" }] })).toBe(false);
    expect(isKeptChat({ ...empty, lastSeq: -1 })).toBe(false);
    expect(isKeptChat(null)).toBe(false);
  });

  it("shows an older app's copy after an update, without what it can't read, and keeps one a newer app made out", () => {
    const good = { type: "message", seq: 2, at: AT, from: "sylo", text: "kept", messageId: "m-2" };
    const bad = { type: "message", seq: 1, at: AT, from: "sylo", text: 5, messageId: "m-1" };
    const older = {
      v: KEPT_VERSION,
      minor: PROTOCOL_MINOR - 1,
      frames: [bad, good],
      reactions: [[2, "👍"], ["x"]],
      syloReactions: [],
      threads: [],
      lastSeq: 2,
    };
    expect(readableKept(older)).toEqual({ ...older, frames: [good], reactions: [[2, "👍"]] });
    expect(readableKept({ ...older, minor: PROTOCOL_MINOR + 1 })).toBeUndefined();
    expect(readableKept({ ...older, v: 1 })).toBeUndefined();
    expect(readableKept({ ...older, lastSeq: -1 })).toBeUndefined();
    // this app's own copy is read whole or not at all, as before
    expect(readableKept({ ...older, minor: PROTOCOL_MINOR })).toBeUndefined();
    expect(readableKept({ ...older, minor: PROTOCOL_MINOR, frames: [good], reactions: [] })).toMatchObject({ frames: [good] });
  });

  it("shows an older app's copy at once and asks for the whole replay, which takes its place", async () => {
    const kept = { ...(await keptAfterSync()), minor: PROTOCOL_MINOR - 1 };
    const t = store(readableKept(kept));
    expect(t.texts().slice(-2)).toEqual(["line 99", "line 100"]);
    // kept again before any sync, it still asks for the whole replay at the next launch
    expect(t.chat.keepable(20).lastSeq).toBe(0);
    const socket = await t.open();
    expect(socket.sent.find((frame) => frame.type === "hello")).toMatchObject({ type: "hello", afterSeq: 0 });
    socket.receive(
      { type: "welcome", minor: 30, latestSeq: 141, serverMinor: 30 },
      ...run(1, 99),
      { ...(line(100) as object), text: "line 100, as your Sylo has it now" } as ServerFrame,
      ...run(101, 140, "s1"),
      ...run(141, 141),
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    expect(t.chat.getSnapshot().hasSynced).toBe(true);
    expect(t.texts().slice(-3)).toEqual(["line 99", "line 100, as your Sylo has it now", "line 141"]);
    expect(t.chat.keepable(20).lastSeq).toBe(141);
  });

  it("drops an older app's copy when your Sylo's transcript started over, which its hello couldn't tell", async () => {
    const kept = { ...(await keptAfterSync()), minor: PROTOCOL_MINOR - 1 };
    const t = store(readableKept(kept));
    const socket = await t.open();
    socket.receive(
      { type: "welcome", minor: 30, latestSeq: 2, serverMinor: 30 },
      ...run(1, 2),
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    expect(t.texts()).toEqual(["line 1", "line 2"]);
    expect(t.chat.keepable(20).lastSeq).toBe(2);
  });

  it("still asks for the whole replay, and still drops it at a reset, after a launch that showed an older copy and never synced", async () => {
    const older = { ...(await keptAfterSync()), minor: PROTOCOL_MINOR - 1 };
    // launch A shows it and is closed before any sync: what it keeps is stamped with this app's minor, its lastSeq 0 under its rows
    const a = store(readableKept(older));
    const keptByA = readableKept(JSON.parse(JSON.stringify({ v: KEPT_VERSION, minor: PROTOCOL_MINOR, ...a.chat.keepable(20) })));
    expect(keptByA?.lastSeq).toBe(0);
    // launch B, never synced either, keeps asking for the whole replay
    const b = store(keptByA);
    expect(b.texts().slice(-2)).toEqual(["line 99", "line 100"]);
    expect(b.chat.keepable(20).lastSeq).toBe(0);
    const socket = await b.open();
    expect(socket.sent.find((frame) => frame.type === "hello")).toMatchObject({ type: "hello", afterSeq: 0 });
    socket.receive(
      { type: "welcome", minor: 30, latestSeq: 2, serverMinor: 30 },
      ...run(1, 2),
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    expect(b.texts()).toEqual(["line 1", "line 2"]);
    expect(b.chat.keepable(20).lastSeq).toBe(2);
  });

  it("draws an older copy's frames as this app's codec reads them: a field it doesn't know never rides through", async () => {
    const kept = await keptAfterSync();
    const [first, ...rest] = kept.frames;
    const older = { ...kept, minor: PROTOCOL_MINOR - 1, frames: [{ ...first, extra: "not a field" }, ...rest] };
    const shown = readableKept(JSON.parse(JSON.stringify(older)));
    expect(shown?.frames).toEqual(rest);
  });

  // G1: a device draws its kept chat as it drew it live. The frames a session holds carry the members the capabilities added (`turn` and `opener` of a run's
  // message); reading them back through a bare minor stripped them, so after a relaunch every task's reply was a row of its own.
  it("shows a run's messages with the turn and the opener they were kept with", () => {
    const frames = [
      { type: "message", seq: 2, at: AT, from: "sylo", text: "I'll look up desks.", messageId: "m-2", turn: "t-1" },
      { type: "message", seq: 4, at: AT, from: "sylo", text: "Three fit.", messageId: "reply-r1", runId: "r1", turn: "t-1", opener: "m-2" },
    ] as ServerFrame[];
    const kept = JSON.parse(
      JSON.stringify({ v: KEPT_VERSION, minor: PROTOCOL_MINOR, frames, reactions: [], syloReactions: [], threads: [], lastSeq: 4 }),
    ) as KeptChat;
    const read = readableKept(kept);
    expect(read?.frames.map((frame) => ("turn" in frame ? frame.turn : undefined))).toEqual(["t-1", "t-1"]);
    expect(read?.frames.map((frame) => ("opener" in frame ? frame.opener : undefined))).toEqual([undefined, "m-2"]);
    const t = store(read);
    const items = t.chat.getSnapshot().items;
    expect(items.find((item) => item.kind === "sylo" && item.runId === "r1")).toMatchObject({ turn: "t-1", opener: "m-2", runId: "r1" });
    expect(items.find((item) => item.kind === "sylo" && item.runId === undefined)).toMatchObject({ turn: "t-1" });
    expect(isKeptChat(kept)).toBe(true);
  });

  it("takes what was kept when the cache opens after the chat started, unless it already shows something", async () => {
    const kept = await keptAfterSync();
    const late = store();
    expect(late.chat.canRestore).toBe(true);
    late.chat.restoreKept(kept);
    expect(late.chat.getSnapshot().isRestored).toBe(true);
    expect(late.texts().slice(-2)).toEqual(["line 99", "line 100"]);
    expect(late.chat.canRestore).toBe(false);
    // a chat that synced first keeps its own rows
    const synced = store();
    const socket = await synced.open();
    socket.receive(
      { type: "welcome", minor: 30, latestSeq: 1, serverMinor: 30 },
      ...run(1, 1),
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    expect(synced.chat.canRestore).toBe(false);
    synced.chat.restoreKept(kept);
    expect(synced.texts()).toEqual(["line 1"]);
    // nor one that heard its welcome and lost the connection before any message came
    const welcomed = store();
    const dropped = await welcomed.open();
    dropped.receive({ type: "welcome", minor: 30, latestSeq: 5, serverMinor: 30 });
    dropped.readyState = 3;
    dropped.onclose?.({ code: 1006 });
    expect(welcomed.chat.canRestore).toBe(false);
  });
});
