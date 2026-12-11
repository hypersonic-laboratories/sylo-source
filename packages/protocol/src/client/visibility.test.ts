// The app's word that it is hidden (client protocol, rule 1018): the one frame, its minor, and the session's `setHidden`.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, encodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, PROTOCOL_MINOR } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";
import { HIDDEN_LIMIT_MS, VISIBILITY_MINOR } from "./visibility.ts";

const AT = Date.UTC(2026, 10, 3, 12);

function opened(minor = SESSION_MINOR, chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" })): ChatSession {
  chat.connected();
  for (const frame of [
    { type: "welcome", minor, latestSeq: 0, serverMinor: minor },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as const) {
    chat.received(encodeServerFrame(frame));
  }
  return chat;
}

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(decoded.code);
    }
    return decoded.frame;
  });
}

describe("the frame", () => {
  it("is rule 1018's, from minor 189, with one member and a limit the server keeps a hidden connection to", () => {
    expect(VISIBILITY_MINOR).toBe(189);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(VISIBILITY_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(VISIBILITY_MINOR);
    expect(HIDDEN_LIMIT_MS).toBe(60_000);
    expect(decodeClientFrame(encodeClientFrame({ type: "visibility", hidden: true }))).toEqual({ ok: true, frame: { type: "visibility", hidden: true } });
    expect(decodeClientFrame(encodeClientFrame({ type: "visibility", hidden: false }))).toEqual({ ok: true, frame: { type: "visibility", hidden: false } });
    for (const bad of [{}, { hidden: "yes" }, { hidden: 1 }, { hidden: true, extra: 1 }]) {
      expect(decodeClientFrame(JSON.stringify({ v: 1, type: "visibility", ...bad })), JSON.stringify(bad)).toMatchObject({ ok: false });
    }
  });

  it("is unknown to a connection below the minor, and a full device's or a companion's on a connection of it", () => {
    const wire = encodeClientFrame({ type: "visibility", hidden: true });
    expect(receiveClientFrame("open", wire, { role: "client", minor: VISIBILITY_MINOR })).toMatchObject({
      ok: true,
      frame: { type: "visibility", hidden: true },
    });
    expect(receiveClientFrame("open", wire, { role: "client", minor: VISIBILITY_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
    expect(receiveClientFrame("open", wire, { role: "companion", minor: VISIBILITY_MINOR })).toMatchObject({ ok: true, frame: { type: "visibility" } });
    // it is a frame of an open connection: before the hello it is refused like any other
    expect(receiveClientFrame("hello", wire, { role: "client", minor: VISIBILITY_MINOR })).toMatchObject({ ok: false });
  });
});

describe("the session", () => {
  it("says when the app is hidden, only on a change, and says it again after a connection it opens", () => {
    const chat = opened();
    expect(chat.takesVisibility).toBe(true);
    expect(sent(chat.setHidden(false))).toEqual([]);
    expect(sent(chat.setHidden(true))).toEqual([{ type: "visibility", hidden: true }]);
    expect(sent(chat.setHidden(true))).toEqual([]);
    chat.connected();
    const again = chat.received(encodeServerFrame({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }));
    expect(sent(again)).toContainEqual({ type: "visibility", hidden: true });
    expect(sent(chat.setHidden(false))).toEqual([{ type: "visibility", hidden: false }]);
    chat.connected();
    const front = chat.received(encodeServerFrame({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }));
    expect(sent(front).filter((frame) => frame.type === "visibility")).toEqual([]);
  });

  it("sends nothing on a connection below the minor, takes none for a connection that is not open, and does once one of the minor comes", () => {
    const old = opened(VISIBILITY_MINOR - 1);
    expect(old.takesVisibility).toBe(false);
    expect(sent(old.setHidden(true))).toEqual([]);
    old.connected();
    expect(old.takesVisibility).toBe(false);
    const better = old.received(encodeServerFrame({ type: "welcome", minor: VISIBILITY_MINOR, latestSeq: 0, serverMinor: VISIBILITY_MINOR }));
    expect(sent(better)).toContainEqual({ type: "visibility", hidden: true });
  });
});
