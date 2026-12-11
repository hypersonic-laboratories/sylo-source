// A task's last page at near full size (client protocol, rules 890 to 892): the three frames, their limits and minor, the context the page is sealed
// under, what it seals, and the session's `getStill`, `still` and `still_none`.
import { describe, expect, it } from "vitest";
import { encodeBase64url } from "../base64url.ts";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, FrameError, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";
import {
  MAX_STILL_HOST_BYTES,
  MAX_STILL_PICTURE_BYTES,
  MAX_STILL_SEALED_BYTES,
  MAX_STILL_SEALED_TEXT,
  packStill,
  STILL_MINOR,
  stillContext,
  thumbContext,
  unpackStill,
} from "./thumbs.ts";

const AT = Date.UTC(2026, 9, 25, 12);
const SEALED = Uint8Array.from({ length: 300 }, (_, index) => (index * 7) % 256);
const still: ServerFrame = { type: "still", runId: "run-1", at: AT, w: 768, h: 1400, sealed: encodeBase64url(SEALED) };

function opened(minor = SESSION_MINOR): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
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
  it("are rules 890 to 892's, from minor 95, with the protocol and the app's session at it", () => {
    expect(STILL_MINOR).toBe(95);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(STILL_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(STILL_MINOR);
    expect(decodeClientFrame(encodeClientFrame({ type: "still_get", runId: "run-1" }))).toEqual({ ok: true, frame: { type: "still_get", runId: "run-1" } });
    expect(decodeServerFrame(encodeServerFrame(still))).toEqual({ ok: true, frame: still });
    const none: ServerFrame = { type: "still_none", runId: "run-1" };
    expect(decodeServerFrame(encodeServerFrame(none))).toEqual({ ok: true, frame: none });
    expect(() => encodeServerFrame(still, STILL_MINOR - 1)).toThrow(FrameError);
    expect(() => encodeServerFrame(none, STILL_MINOR - 1)).toThrow(FrameError);
  });

  it("hold a sealed text within a frame, and a picture of at most 768 by 1536", () => {
    expect(MAX_STILL_SEALED_TEXT).toBe(Math.ceil((MAX_STILL_SEALED_BYTES * 4) / 3));
    expect(() => encodeServerFrame({ ...still, type: "still", sealed: "A".repeat(MAX_STILL_SEALED_TEXT) } as ServerFrame)).not.toThrow();
    for (const bad of [
      { sealed: "A".repeat(MAX_STILL_SEALED_TEXT + 1) },
      { sealed: "" },
      { sealed: "not base64url!" },
      { w: 0 },
      { w: 769 },
      { h: 1537 },
      { at: -1 },
      { runId: "run 1" },
    ]) {
      expect(() => encodeServerFrame({ ...still, ...bad } as ServerFrame), JSON.stringify(bad).slice(0, 40)).toThrow(FrameError);
    }
    expect(decodeClientFrame(JSON.stringify({ v: 1, type: "still_get", runId: "run 1" }))).toMatchObject({ ok: false });
    expect(decodeClientFrame(JSON.stringify({ v: 1, type: "still_get", runId: "run-1", extra: 1 }))).toMatchObject({ ok: false });
  });

  it("are unknown to a connection below the minor", () => {
    const wire = encodeClientFrame({ type: "still_get", runId: "run-1" });
    expect(receiveClientFrame("open", wire, { role: "client", minor: STILL_MINOR })).toMatchObject({ ok: true, frame: { type: "still_get" } });
    expect(receiveClientFrame("open", wire, { role: "client", minor: STILL_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
  });

  it("seal under a context of their own, never a small still's", () => {
    expect(stillContext("run-1", AT)).toEqual({ use: "blob", scope: "conversation", id: `still:run-1:${AT}` });
    expect(stillContext("run-1", AT)).not.toEqual(thumbContext("run-1", AT));
    expect(stillContext("run-1", AT)).not.toEqual(stillContext("run-2", AT));
  });
});

describe("what a page still seals", () => {
  const picture = Uint8Array.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);

  it("is the host it was taken on and the picture, taken apart again as they were", () => {
    const packed = packStill("news.ycombinator.com", picture);
    expect(packed).toBeDefined();
    expect(unpackStill(packed as Uint8Array)).toEqual({ host: "news.ycombinator.com", picture });
    expect(unpackStill(packStill("", picture) as Uint8Array)).toEqual({ host: "", picture });
  });

  it("refuses a host or a picture past its limit, and bytes that are not of its form", () => {
    expect(packStill("a".repeat(MAX_STILL_HOST_BYTES + 1), picture)).toBeUndefined();
    expect(packStill("a", new Uint8Array(MAX_STILL_PICTURE_BYTES + 1))).toBeUndefined();
    expect(packStill("a", new Uint8Array(MAX_STILL_PICTURE_BYTES))).toBeDefined();
    expect(unpackStill(new Uint8Array())).toBeUndefined();
    expect(unpackStill(Uint8Array.from([5, 1, 2]))).toBeUndefined();
    expect(unpackStill(Uint8Array.from([1, 0xff, 7]))).toBeUndefined();
    expect(packStill("caf\u00e9.example", picture)).toBeUndefined();
  });
});

describe("the session", () => {
  it("asks for a task's still, and hears a still or a none as an event", () => {
    const chat = opened();
    expect(chat.takesStills).toBe(true);
    expect(sent(chat.getStill("run-1"))).toEqual([{ type: "still_get", runId: "run-1" }]);
    expect(chat.received(encodeServerFrame(still)).events).toEqual([{ kind: "still", runId: "run-1", at: AT, w: 768, h: 1400, sealed: SEALED }]);
    expect(chat.received(encodeServerFrame({ type: "still_none", runId: "run-2" })).events).toEqual([{ kind: "still_none", runId: "run-2" }]);
  });

  it("sends nothing below the minor, or for a task that is not an id", () => {
    const old = opened(STILL_MINOR - 1);
    expect(old.takesStills).toBe(false);
    expect(sent(old.getStill("run-1"))).toEqual([]);
    expect(sent(opened().getStill("run 1"))).toEqual([]);
  });

  it("keeps the box's own code host out of the hosts it tells, which no screen shows yet", () => {
    const chat = opened();
    const mac = { hostId: "mac-1", platform: "macos", state: "ready", since: AT, linkedAt: AT, label: "Studio Mac" } as const;
    const box = { hostId: "box-AAAAAAAAAAAAAAAA", platform: "cloud", state: "offline", since: AT, linkedAt: AT } as const;
    chat.received(encodeServerFrame({ type: "hosts", hosts: [mac, box] }));
    expect(chat.hosts).toEqual([mac]);
  });
});
