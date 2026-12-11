// Writing the pages again (client protocol, rules 969 to 971): its two frames, who may send it and from which minor, and the session's
// `rebuildPages` and its `pages_rebuild` event.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, CODEC_MINOR, DEVICE_ONLY_TYPES, frameMinor, REBUILD_PROGRESS_MINOR, type ServerFrame } from "./frames.ts";
import { MAX_REBUILD_PAGES, REBUILD_MINOR, rebuildWhys } from "./rebuild.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 28, 12);

function opened(minor = REBUILD_MINOR): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor, latestSeq: 0, serverMinor: minor },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as const) {
    chat.received(encodeServerFrame(frame, REBUILD_MINOR));
  }
  return chat;
}

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error("a frame the session sent does not decode");
    }
    return decoded.frame;
  });
}

describe("writing the pages again", () => {
  it("is minor 118, which the codec speaks and the protocol's own minor reaches in the global raise", () => {
    expect(REBUILD_MINOR).toBe(118);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(REBUILD_MINOR);
    expect(frameMinor({ type: "pages_rebuild" })).toBe(REBUILD_MINOR);
    expect(frameMinor({ type: "pages_rebuild_result" })).toBe(REBUILD_MINOR);
  });

  it("reads and writes the ask with its op id alone", () => {
    const ask: ClientFrame = { type: "pages_rebuild", opId: "op-1" };
    expect(decodeClientFrame(encodeClientFrame(ask))).toEqual({ ok: true, frame: ask });
    expect(decodeClientFrame(JSON.stringify({ v: 1, type: "pages_rebuild" })).ok).toBe(false);
    expect(decodeClientFrame(JSON.stringify({ v: 1, type: "pages_rebuild", opId: "op-1", pages: 3 })).ok).toBe(false);
  });

  it("takes the ask from a full device of 118, refuses it below as unknown and from a companion as device_required", () => {
    const wire = encodeClientFrame({ type: "pages_rebuild", opId: "op-1" });
    expect(DEVICE_ONLY_TYPES.has("pages_rebuild")).toBe(true);
    expect(receiveClientFrame("open", wire, { role: "client", minor: REBUILD_MINOR })).toMatchObject({ ok: true, frame: { type: "pages_rebuild" } });
    expect(receiveClientFrame("open", wire, { role: "client", minor: REBUILD_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
    expect(receiveClientFrame("open", wire, { role: "companion", minor: REBUILD_MINOR })).toEqual({ ok: false, code: "device_required", close: false });
  });

  it("answers started with a page count, or not started with one of the reasons, and each exactly", () => {
    const started: ServerFrame = { type: "pages_rebuild_result", opId: "op-1", started: true, pages: 42 };
    expect(decodeServerFrame(encodeServerFrame(started, REBUILD_MINOR))).toEqual({ ok: true, frame: started });
    for (const why of rebuildWhys) {
      const frame: ServerFrame = { type: "pages_rebuild_result", opId: "op-1", started: false, why };
      expect(decodeServerFrame(encodeServerFrame(frame, REBUILD_MINOR))).toEqual({ ok: true, frame });
    }
    for (const bad of [
      { started: true },
      { started: true, pages: 0 },
      { started: true, pages: MAX_REBUILD_PAGES + 1 },
      { started: true, pages: 3, why: "running" },
      { started: false },
      { started: false, why: "recent", pages: 3 },
      { started: false, why: "tired" },
    ]) {
      expect(decodeServerFrame(JSON.stringify({ v: 1, type: "pages_rebuild_result", opId: "op-1", ...bad })).ok).toBe(false);
    }
  });
});

describe("the session's rebuildPages", () => {
  it("sends pages_rebuild and tells the answer once, as a pages_rebuild event", () => {
    const chat = opened();
    expect(chat.takesRebuild).toBe(true);
    expect(sent(chat.rebuildPages("op-7"))).toEqual([{ type: "pages_rebuild", opId: "op-7" }]);
    const answered = chat.received(encodeServerFrame({ type: "pages_rebuild_result", opId: "op-7", started: true, pages: 12 }, REBUILD_MINOR));
    expect(answered.events).toContainEqual({ kind: "pages_rebuild", opId: "op-7", outcome: "started", pages: 12 });
    const again = chat.received(encodeServerFrame({ type: "pages_rebuild_result", opId: "op-7", started: false, why: "running" }, REBUILD_MINOR));
    expect(again.events.filter((event) => event.kind === "pages_rebuild")).toEqual([]);
  });

  it("tells why a rebuild did not begin", () => {
    const chat = opened();
    chat.rebuildPages("op-8");
    const answered = chat.received(encodeServerFrame({ type: "pages_rebuild_result", opId: "op-8", started: false, why: "recent" }, REBUILD_MINOR));
    expect(answered.events).toContainEqual({ kind: "pages_rebuild", opId: "op-8", outcome: "not_started", why: "recent" });
  });

  it("takes a rebuild on a connection of the app's own minor only once that reaches 118", () => {
    expect(opened(SESSION_MINOR).takesRebuild).toBe(SESSION_MINOR >= REBUILD_MINOR);
  });

  it("says offline at once below 118, and when the connection closes before the answer", () => {
    const old = opened(REBUILD_MINOR - 1);
    expect(old.takesRebuild).toBe(false);
    const step = old.rebuildPages("op-1");
    expect(step.frames).toEqual([]);
    expect(step.events).toContainEqual({ kind: "pages_rebuild", opId: "op-1", outcome: "offline" });
    const chat = opened();
    chat.rebuildPages("op-2");
    expect(chat.disconnected().events).toContainEqual({ kind: "pages_rebuild", opId: "op-2", outcome: "offline" });
  });

  it("refuses an op id that is not an id", () => {
    expect(opened().rebuildPages("bad id").events).toContainEqual({ kind: "not_sent", problem: "malformed" });
  });
});

describe("how the rebuild stands (minor 203)", () => {
  const result = (extra: Record<string, unknown>): ServerFrame =>
    ({ type: "pages_rebuild_result", opId: "op-1", started: false, why: "running", ...extra }) as ServerFrame;

  it("is minor 203, and a check is minor 203 where a plain ask is 118", () => {
    expect(REBUILD_PROGRESS_MINOR).toBe(203);
    expect(frameMinor({ type: "pages_rebuild", check: true } as { readonly type: string })).toBe(REBUILD_PROGRESS_MINOR);
    expect(frameMinor({ type: "pages_rebuild" })).toBe(REBUILD_MINOR);
  });

  it("reads a check and refuses it with anything else", () => {
    const ask: ClientFrame = { type: "pages_rebuild", opId: "op-1", check: true };
    expect(decodeClientFrame(encodeClientFrame(ask))).toEqual({ ok: true, frame: ask });
    expect(decodeClientFrame(JSON.stringify({ v: 1, type: "pages_rebuild", opId: "op-1", check: false })).ok).toBe(false);
  });

  it("reads done and total together, never done above total, never with a started rebuild", () => {
    const counted = result({ done: 38, total: 120 });
    expect(decodeServerFrame(encodeServerFrame(counted, REBUILD_PROGRESS_MINOR))).toEqual({ ok: true, frame: counted });
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...result({ done: 3 }) })).ok).toBe(false);
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...result({ done: 121, total: 120 }) })).ok).toBe(false);
    expect(decodeServerFrame(JSON.stringify({ v: 1, type: "pages_rebuild_result", opId: "op-1", started: true, pages: 5, done: 1, total: 5 })).ok).toBe(false);
    expect(rebuildWhys).toContain("idle");
  });

  it("sends neither count to a connection below 203", () => {
    const wire = encodeServerFrame(result({ done: 38, total: 120 }), REBUILD_PROGRESS_MINOR - 1);
    expect(decodeServerFrame(wire)).toEqual({ ok: true, frame: result({}) });
  });
});
