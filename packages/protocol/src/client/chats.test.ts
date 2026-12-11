// The chats list on the wire (client protocol rules 1105 to 1107, capability `chats`): `chat` of each kind, one of a kind this version doesn't name read
// and passed on for the list to skip, `chats_get` at and past its limits, a full `chats_page` that fits a frame, every frame refused or lowered on a
// connection without the capability, and the session's part: a side entry settles this device's change as `thread` does.
import { describe, expect, it } from "vitest";
import { CAPS_MINOR } from "./caps.ts";
import { decodeClientFrame, decodeServerFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import {
  type ChatEntry,
  type ClientFrame,
  chatEntrySchema,
  chatsGetFrameSchema,
  chatsPageFrameSchema,
  MAX_CHATS_PAGE,
  MAX_FRAME_BYTES,
  MAX_THREAD_TITLE,
  type ServerFrame,
} from "./frames.ts";
import { ChatSession, type Step } from "./session.ts";

const AT = Date.UTC(2026, 10, 19, 12, 0, 0);
const CHATS = { minor: CAPS_MINOR, caps: new Set(["chats"]) };
const WITHOUT = { minor: CAPS_MINOR, caps: new Set(["delta_replace"]) };
const entry: ChatEntry = { kind: "side", id: "side-1", made: AT - 60_000, last: AT, title: "Lisbon trip", pinned: true, archived: false, at: AT };

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function opened(caps: string[]): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as ServerFrame[]) {
    chat.received(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(caps) }));
  }
  return chat;
}

describe("chat", () => {
  it("carries an entry of each kind this version names, and one of a later kind, which a client reads and skips", () => {
    for (const kind of ["side", "group", "direct", "circle"]) {
      const frame: ServerFrame = { type: "chat", ...entry, kind };
      expect(decodeServerFrame(encodeServerFrame(frame, CHATS))).toEqual({ ok: true, frame });
    }
    const untitled: ServerFrame = { type: "chat", kind: "side", id: "side-2", made: AT, last: AT, pinned: false, archived: false, at: AT };
    expect(decodeServerFrame(encodeServerFrame(untitled, CHATS))).toEqual({ ok: true, frame: untitled });
  });

  it("holds each member to its limits", () => {
    const ok = (change: Record<string, unknown>) => chatEntrySchema.safeParse({ ...entry, ...change }).success;
    expect(ok({})).toBe(true);
    expect(ok({ kind: "Side" })).toBe(false);
    expect(ok({ kind: "a".repeat(17) })).toBe(false);
    expect(ok({ kind: "" })).toBe(false);
    expect(ok({ id: "no spaces" })).toBe(false);
    expect(ok({ made: -1 })).toBe(false);
    expect(ok({ title: "t".repeat(MAX_THREAD_TITLE + 1) })).toBe(false);
    expect(ok({ title: " padded" })).toBe(false);
    expect(ok({ extra: 1 })).toBe(false);
  });

  it("is never sent to a connection that doesn't speak `chats`, nor is a page", () => {
    expect(() => encodeServerFrame({ type: "chat", ...entry }, WITHOUT)).toThrow();
    expect(() => encodeServerFrame({ type: "chats_page", entries: [entry], more: false }, WITHOUT)).toThrow();
    expect(() => encodeServerFrame({ type: "chat", ...entry }, CAPS_MINOR)).toThrow();
  });
});

describe("chats_get and chats_page", () => {
  it("asks for 1 to 500 entries, with or without `before`", () => {
    const ok = (frame: Record<string, unknown>) => chatsGetFrameSchema.safeParse({ type: "chats_get", ...frame }).success;
    expect(ok({ limit: 1 })).toBe(true);
    expect(ok({ limit: 500, before: { last: AT, id: "side-1" } })).toBe(true);
    expect(ok({ limit: 0 })).toBe(false);
    expect(ok({ limit: 501 })).toBe(false);
    expect(ok({ limit: 1.5 })).toBe(false);
    expect(ok({ limit: 10, before: { last: AT } })).toBe(false);
    expect(ok({ limit: 10, before: { last: AT, id: "side-1", kind: "side" } })).toBe(false);
  });

  it("is taken only from a connection that said `chats`, a companion's too", () => {
    const wire = JSON.stringify({ v: 1, type: "chats_get", limit: 500 });
    expect(receiveClientFrame("open", wire, { role: "client", ...WITHOUT })).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(receiveClientFrame("open", wire, { role: "client", ...CHATS })).toMatchObject({ ok: true, frame: { type: "chats_get", limit: 500 } });
    expect(receiveClientFrame("open", wire, { role: "companion", ...CHATS })).toMatchObject({ ok: true });
  });

  it("answers at most 200 entries, and a page of the widest fits a frame", () => {
    const widest = (index: number): ChatEntry => ({
      kind: "a".repeat(16),
      id: `${"x".repeat(60)}${String(index).padStart(4, "0")}`,
      made: Number.MAX_SAFE_INTEGER,
      last: Number.MAX_SAFE_INTEGER,
      // Three bytes each in UTF-8, the most a title of this length can take.
      title: "中".repeat(MAX_THREAD_TITLE),
      pinned: false,
      archived: false,
      at: Number.MAX_SAFE_INTEGER,
    });
    const full: ServerFrame = { type: "chats_page", entries: Array.from({ length: MAX_CHATS_PAGE }, (_, index) => widest(index)), more: true };
    const text = encodeServerFrame(full, CHATS);
    expect(new TextEncoder().encode(text).byteLength).toBeLessThan(MAX_FRAME_BYTES);
    expect(decodeServerFrame(text)).toEqual({ ok: true, frame: full });
    expect(chatsPageFrameSchema.safeParse({ ...full, entries: [...full.entries, widest(MAX_CHATS_PAGE)] }).success).toBe(false);
  });
});

describe("the session and the chats list", () => {
  it("asks for the rest only where the welcome named `chats`", () => {
    const speaking = opened(["chats"]);
    expect(speaking.takesChats).toBe(true);
    expect(sent(speaking.chatsGet(500, { last: AT, id: "side-1" }))).toEqual([{ type: "chats_get", limit: 500, before: { last: AT, id: "side-1" } }]);
    expect(sent(speaking.chatsGet(200))).toEqual([{ type: "chats_get", limit: 200 }]);
    const old = opened(["delta_replace"]);
    expect(old.takesChats).toBe(false);
    expect(sent(old.chatsGet(500))).toEqual([]);
  });

  it("passes on each entry and page, and settles this device's change with a side entry that shows it, as `thread` does", () => {
    const chat = opened(["chats"]);
    chat.setThread("side-1", { title: "Lisbon trip", pinned: true });
    expect(chat.threadChanges.get("side-1")).toEqual({ title: "Lisbon trip", pinned: true });
    const told: ServerFrame = { type: "chat", ...entry };
    expect(chat.received(encodeServerFrame(told, CHATS)).events).toEqual([{ kind: "chat", chat: told }]);
    expect(chat.threadChanges.has("side-1")).toBe(false);
    chat.setThread("side-2", { archived: true });
    const page: ServerFrame = {
      type: "chats_page",
      entries: [{ kind: "side", id: "side-2", made: AT, last: AT, pinned: false, archived: true, at: AT }],
      more: false,
    };
    expect(chat.received(encodeServerFrame(page, CHATS)).events).toEqual([{ kind: "chats_page", page }]);
    expect(chat.threadChanges.has("side-2")).toBe(false);
  });

  it("settles nothing with an entry of another kind that shares a side thread's id", () => {
    const chat = opened(["chats"]);
    chat.setThread("side-1", { pinned: true });
    chat.received(encodeServerFrame({ type: "chat", ...entry, kind: "group" }, CHATS));
    expect(chat.threadChanges.get("side-1")).toEqual({ pinned: true });
  });
});
