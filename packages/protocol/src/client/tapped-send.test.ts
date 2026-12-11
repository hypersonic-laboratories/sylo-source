// A send says it is a tap on a quick reply (client protocol, rules 269 and 1028): `tapped` on a `send`, taken from minor 254, refused below it, and the session
// writes it only where the connection takes it.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, encodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, CODEC_MINOR, PROTOCOL_MINOR, TAPPED_MINOR } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 10, 4, 12, 0, 0);
const send: ClientFrame = { type: "send", clientMessageId: "c-1", text: "Yes, book it", tapped: "m-7" };

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function opened(minor: number): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "c-1" });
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

describe("the minor of a send that says it is a tap", () => {
  it("is 254, with the protocol, the session and the codec at it or later", () => {
    expect(TAPPED_MINOR).toBe(254);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(TAPPED_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(TAPPED_MINOR);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(TAPPED_MINOR);
  });
});

describe("tapped on a send", () => {
  it("round-trips, and is refused as an id that is no id, or another type", () => {
    expect(decodeClientFrame(encodeClientFrame(send))).toEqual({ ok: true, frame: send });
    const bad = (tapped: unknown) => decodeClientFrame(JSON.stringify({ v: 1, ...send, tapped })).ok;
    expect(bad("not an id!")).toBe(false);
    expect(bad("")).toBe(false);
    expect(bad(7)).toBe(false);
    expect(bad({ messageId: "m-7" })).toBe(false);
  });

  it("is taken from a connection of minor 254 and refused as an invalid frame on one of minor 253, which still takes the words alone", () => {
    const wire = JSON.stringify({ v: 1, ...send });
    expect(receiveClientFrame("open", wire, { role: "client", minor: TAPPED_MINOR })).toMatchObject({ ok: true, frame: send });
    expect(receiveClientFrame("open", wire, { role: "client", minor: TAPPED_MINOR - 1 })).toMatchObject({
      ok: false,
      code: "invalid_frame",
      clientMessageId: "c-1",
    });
    const plain = JSON.stringify({ v: 1, type: "send", clientMessageId: "c-1", text: send.text });
    expect(receiveClientFrame("open", plain, { role: "client", minor: TAPPED_MINOR - 1 })).toMatchObject({ ok: true });
  });
});

describe("the session's tap", () => {
  it("sends the message it tapped on a connection of minor 254", () => {
    const chat = opened(TAPPED_MINOR);
    expect(sent(chat.send("Yes, book it", { tapped: "m-7" }))).toEqual([send]);
  });

  it("leaves it out on a connection of minor 253, and from a send that waited for the connection to open", () => {
    const old = opened(TAPPED_MINOR - 1);
    expect(sent(old.send("Yes, book it", { tapped: "m-7" }))).toEqual([{ type: "send", clientMessageId: "c-1", text: "Yes, book it" }]);
    const waiting = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "c-1" });
    waiting.send("Yes, book it", { tapped: "m-7" });
    waiting.connected();
    const frames: ClientFrame[] = [];
    for (const frame of [
      { type: "welcome", minor: TAPPED_MINOR - 1, latestSeq: 0, serverMinor: TAPPED_MINOR - 1 },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    ] as const) {
      frames.push(...sent(waiting.received(encodeServerFrame(frame))));
    }
    expect(frames.filter((frame) => frame.type === "send")).toEqual([{ type: "send", clientMessageId: "c-1", text: "Yes, book it" }]);
  });

  it("is not on a send that taps nothing", () => {
    const chat = opened(TAPPED_MINOR);
    expect(sent(chat.send("thanks"))).toEqual([{ type: "send", clientMessageId: "c-1", text: "thanks" }]);
  });
});
