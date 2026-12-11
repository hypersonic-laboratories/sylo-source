// The stills of cloud browser tasks' pages (client protocol, rules 867 to 872): the two frames, their limits and minors, the context a still is
// sealed under, and the session's `watchThumbs` and `thumb` event.
import { describe, expect, it } from "vitest";
import { encodeBase64url } from "../base64url.ts";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, FrameError, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";
import { MAX_THUMB_SEALED_BYTES, MAX_THUMB_SEALED_TEXT, THUMB_MINOR, thumbContext } from "./thumbs.ts";

const AT = Date.UTC(2026, 9, 23, 12);
const SEALED = Uint8Array.from({ length: 300 }, (_, index) => (index * 7) % 256);
const thumb: ServerFrame = { type: "thumb", runId: "run-1", at: AT, w: 128, h: 90, sealed: encodeBase64url(SEALED) };

function session(): ChatSession {
  return new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
}

function opened(minor = SESSION_MINOR, chat = session()): ChatSession {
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

describe("the frames", () => {
  it("are rule 868 and 869's, from the minor that added them, and a still's sealed text is bounded by the sealed limit", () => {
    expect(THUMB_MINOR).toBe(90);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(THUMB_MINOR);
    expect(decodeClientFrame(encodeClientFrame({ type: "thumbs", on: true }))).toEqual({ ok: true, frame: { type: "thumbs", on: true } });
    expect(decodeServerFrame(encodeServerFrame(thumb))).toEqual({ ok: true, frame: thumb });
    expect(() => encodeServerFrame(thumb, THUMB_MINOR - 1)).toThrow(FrameError);
    expect(MAX_THUMB_SEALED_TEXT).toBe(Math.ceil((MAX_THUMB_SEALED_BYTES * 4) / 3));
    expect(() => encodeServerFrame({ ...thumb, type: "thumb", sealed: "A".repeat(MAX_THUMB_SEALED_TEXT) })).not.toThrow();
    for (const bad of [
      { sealed: "A".repeat(MAX_THUMB_SEALED_TEXT + 1) },
      { sealed: "" },
      { sealed: "not base64url!" },
      { w: 0 },
      { w: 257 },
      { h: 1025 },
      { at: -1 },
      { runId: "run 1" },
    ]) {
      expect(() => encodeServerFrame({ ...thumb, ...bad } as ServerFrame), JSON.stringify(bad).slice(0, 40)).toThrow(FrameError);
    }
    expect(decodeClientFrame(JSON.stringify({ v: 1, type: "thumbs", on: "yes" }))).toMatchObject({ ok: false });
    expect(decodeClientFrame(JSON.stringify({ v: 1, type: "thumbs", on: true, extra: 1 }))).toMatchObject({ ok: false });
  });

  it("are unknown to a connection below the minor, and a full device's or a companion's on a connection of it", () => {
    const wire = encodeClientFrame({ type: "thumbs", on: true });
    expect(receiveClientFrame("open", wire, { role: "client", minor: THUMB_MINOR })).toMatchObject({ ok: true, frame: { type: "thumbs", on: true } });
    expect(receiveClientFrame("open", wire, { role: "client", minor: THUMB_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
    // A companion's is heard or ignored by the server by its grant (rule 868), never refused by the codec.
    expect(receiveClientFrame("open", wire, { role: "companion", minor: THUMB_MINOR })).toMatchObject({ ok: true, frame: { type: "thumbs" } });
  });

  it("seal under the blob context of the conversation scope, named for the task and the time", () => {
    expect(thumbContext("run-1", AT)).toEqual({ use: "blob", scope: "conversation", id: `thumb:run-1:${AT}` });
    expect(thumbContext("run-1", AT)).not.toEqual(thumbContext("run-2", AT));
    expect(thumbContext("run-1", AT)).not.toEqual(thumbContext("run-1", AT + 1));
  });
});

describe("the session", () => {
  it("says when it shows stills, only on a change, and says it again after a connection it opens", () => {
    const chat = opened();
    expect(chat.takesThumbs).toBe(true);
    expect(sent(chat.watchThumbs(false))).toEqual([]);
    expect(sent(chat.watchThumbs(true))).toEqual([{ type: "thumbs", on: true }]);
    expect(sent(chat.watchThumbs(true))).toEqual([]);
    expect(sent(chat.watchThumbs(false))).toEqual([{ type: "thumbs", on: false }]);
    expect(sent(chat.watchThumbs(true))).toEqual([{ type: "thumbs", on: true }]);
    chat.connected();
    const again = chat.received(encodeServerFrame({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR }));
    expect(sent(again)).toContainEqual({ type: "thumbs", on: true });
  });

  it("sends nothing on a connection below the minor, and does when one of it comes", () => {
    const old = opened(THUMB_MINOR - 1);
    expect(old.takesThumbs).toBe(false);
    expect(sent(old.watchThumbs(true))).toEqual([]);
    old.connected();
    const better = old.received(encodeServerFrame({ type: "welcome", minor: THUMB_MINOR, latestSeq: 0, serverMinor: THUMB_MINOR }));
    expect(sent(better)).toContainEqual({ type: "thumbs", on: true });
  });

  it("hears each still as an event with its sealed envelope as bytes", () => {
    const chat = opened();
    const step = chat.received(encodeServerFrame(thumb));
    expect(step.events).toEqual([{ kind: "thumb", runId: "run-1", at: AT, w: 128, h: 90, sealed: SEALED }]);
  });
});
