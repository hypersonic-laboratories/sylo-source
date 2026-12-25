// A reply names the message it answers (client protocol, rules 640 to 642): `replyTo` on a `send` and on a person's `message`, taken from minor 51,
// left off below it, and the session writes it only where the connection takes it.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS } from "./caps.ts";
import { CAP_CLIENT_CHECKS, decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, CODEC_MINOR, forMinor, MAX_REPLY_QUOTE, PROTOCOL_MINOR, REPLY_MINOR, type ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 20, 12, 0, 0);
const replyTo = { messageId: "m-7", quote: "Booked for 8." };
const send: ClientFrame = { type: "send", clientMessageId: "c-1", text: "> Booked for 8.\n\nthanks", replyTo };
const toldReplyTo = { messageId: "m-7" };
const told: ServerFrame = { type: "message", seq: 4, at: AT, from: "person", text: "> Booked for 8.\n\nthanks", clientMessageId: "c-1", replyTo: toldReplyTo };

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function opened(minor: number, caps?: string[]): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "c-1" });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor, latestSeq: 0, serverMinor: minor, ...(caps === undefined ? {} : { caps }) },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as const) {
    chat.received(encodeServerFrame(frame));
  }
  return chat;
}

describe("the minor of a reply that names its message", () => {
  it("is 51 in the reply, with the protocol and the session at it or later, and the codec reading and writing as far", () => {
    expect(REPLY_MINOR).toBe(51);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(REPLY_MINOR);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(PROTOCOL_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(REPLY_MINOR);
  });
});

describe("replyTo on a send", () => {
  it("round-trips on a connection of minor 51, with its quote at the limit", () => {
    expect(decodeClientFrame(encodeClientFrame(send))).toEqual({ ok: true, frame: send });
    const widest = { ...send, replyTo: { messageId: "m-7", quote: "q".repeat(MAX_REPLY_QUOTE) } } satisfies ClientFrame;
    expect(decodeClientFrame(encodeClientFrame(widest))).toEqual({ ok: true, frame: widest });
  });

  it("is refused with a quote of none, one over the limit, an id that is no id, another member, or a lone surrogate", () => {
    const bad = (replyToValue: unknown) => decodeClientFrame(JSON.stringify({ v: 1, ...send, replyTo: replyToValue })).ok;
    expect(bad({ messageId: "m-7", quote: "" })).toBe(false);
    expect(bad({ messageId: "m-7", quote: "q".repeat(MAX_REPLY_QUOTE + 1) })).toBe(false);
    expect(bad({ messageId: "not an id!", quote: "x" })).toBe(false);
    expect(bad({ messageId: "m-7" })).toBe(false);
    expect(bad({ messageId: "m-7", quote: "x", seq: 3 })).toBe(false);
    expect(bad({ messageId: "m-7", quote: "\ud800" })).toBe(false);
  });

  it("is taken from a connection of minor 51 and refused as an invalid frame on one of minor 50, which still takes the words alone", () => {
    const wire = JSON.stringify({ v: 1, ...send });
    expect(receiveClientFrame("open", wire, { role: "client", minor: REPLY_MINOR })).toMatchObject({ ok: true, frame: send });
    expect(receiveClientFrame("open", wire, { role: "client", minor: REPLY_MINOR - 1 })).toMatchObject({
      ok: false,
      code: "invalid_frame",
      clientMessageId: "c-1",
    });
    const plain = JSON.stringify({ v: 1, type: "send", clientMessageId: "c-1", text: send.text });
    expect(receiveClientFrame("open", plain, { role: "client", minor: REPLY_MINOR - 1 })).toMatchObject({ ok: true });
  });
});

describe("replyTo on a person's message", () => {
  it("round-trips on a connection of minor 51, in a message and in an entry of a messages_page", () => {
    expect(decodeServerFrame(encodeServerFrame(told))).toEqual({ ok: true, frame: told });
    const page: ServerFrame = {
      type: "messages_page",
      requestId: "r-1",
      messages: [{ seq: 4, at: AT, from: "person", text: "> Booked for 8.\n\nthanks", clientMessageId: "c-1", replyTo: toldReplyTo }],
      found: true,
      moreBefore: false,
      moreAfter: false,
    };
    expect(decodeServerFrame(encodeServerFrame(page))).toEqual({ ok: true, frame: page });
    expect(JSON.stringify(forMinor(page, REPLY_MINOR - 1))).not.toContain("replyTo");
    expect(JSON.stringify(forMinor(page, REPLY_MINOR))).toContain("replyTo");
  });

  it("is the id alone: a quote beside it is refused, as the words carry the quote", () => {
    const withQuote = { ...told, replyTo } as unknown as ServerFrame;
    expect(() => encodeServerFrame(withQuote)).toThrow();
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...withQuote })).ok).toBe(false);
  });

  it("is left out for a connection below minor 51, whose words still carry the quote lines", () => {
    const older = forMinor(told, REPLY_MINOR - 1);
    expect(older).not.toHaveProperty("replyTo");
    expect(older).toMatchObject({ text: "> Booked for 8.\n\nthanks", clientMessageId: "c-1" });
    expect(forMinor(told, REPLY_MINOR)).toEqual(told);
    expect(() => encodeServerFrame(told, REPLY_MINOR - 1)).not.toThrow();
    expect(JSON.parse(encodeServerFrame(told, REPLY_MINOR - 1))).not.toHaveProperty("replyTo");
  });

  it("is not on a message of your Sylo's", () => {
    const sylo = { type: "message", seq: 5, at: AT, from: "sylo", text: "ok", messageId: "m-8", replyTo } as unknown as ServerFrame;
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...sylo })).ok).toBe(false);
  });
});

describe("the session's reply", () => {
  it("sends the message it answers on a connection of minor 51", () => {
    const chat = opened(REPLY_MINOR);
    expect(sent(chat.send(send.text, { replyTo }))).toEqual([send]);
  });

  it("leaves it out on a connection of minor 50, and from a send that waited for the connection to open", () => {
    const chat = opened(REPLY_MINOR - 1);
    expect(sent(chat.send(send.text, { replyTo }))).toEqual([{ type: "send", clientMessageId: "c-1", text: send.text }]);

    const waiting = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "c-2" });
    waiting.send(send.text, { replyTo });
    waiting.connected();
    const steps = [
      { type: "welcome", minor: REPLY_MINOR - 1, latestSeq: 0, serverMinor: REPLY_MINOR - 1 },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    ] as const;
    const written = steps.flatMap((frame) => sent(waiting.received(encodeServerFrame(frame))));
    expect(written.filter((frame) => frame.type === "send")).toEqual([{ type: "send", clientMessageId: "c-2", text: send.text }]);
  });

  it("writes the message it answers with the attachments it names, and in a side thread", () => {
    const chat = opened(REPLY_MINOR);
    const frames = sent(chat.sendAttached("look", ["a-1"], { thread: "side-1", replyTo }));
    expect(frames).toEqual([{ type: "send", clientMessageId: "c-1", text: "look", thread: "side-1", replyTo, attachments: ["a-1"] }]);
  });
});

describe("the words selected in the message a reply answers (capability reply_selection)", () => {
  const part = { ...replyTo, quote: "for 8", selected: "for 8" };
  const partSend = { ...send, text: "> for 8\n\nmake it 9", replyTo: part } satisfies ClientFrame;

  it("is a named capability with no minor, advertised and checked on what a client sends", () => {
    expect(CAPS.reply_selection).not.toHaveProperty("minor");
    expect(ADVERTISED_CAPS).toContain("reply_selection");
    expect(CAP_CLIENT_CHECKS.map(([cap]) => cap)).toContain("reply_selection");
  });

  it("is 1 to 1024 units, its line breaks kept", () => {
    const read = (selected: unknown) => decodeClientFrame(JSON.stringify({ v: 1, ...partSend, replyTo: { ...part, selected } })).ok;
    expect(read("one\ntwo")).toBe(true);
    expect(read("s".repeat(MAX_REPLY_QUOTE))).toBe(true);
    for (const bad of ["", "s".repeat(MAX_REPLY_QUOTE + 1), "\ud800", 7]) {
      expect(read(bad)).toBe(false);
    }
  });

  it("is taken from a connection that said it, and refused as an invalid frame from one that did not", () => {
    const wire = encodeClientFrame(partSend);
    expect(receiveClientFrame("open", wire, { role: "client", minor: SESSION_MINOR, caps: new Set(["reply_selection"]) })).toMatchObject({
      ok: true,
      frame: partSend,
    });
    expect(receiveClientFrame("open", wire, { role: "client", minor: SESSION_MINOR })).toMatchObject({ ok: false, code: "invalid_frame" });
  });

  it("is written by the session to a server that said it, and left off for one that did not, which still gets the message and the quote", () => {
    expect(sent(opened(SESSION_MINOR, ["reply_selection"]).send(partSend.text, { replyTo: part }))).toEqual([partSend]);
    expect(sent(opened(SESSION_MINOR, []).send(partSend.text, { replyTo: part }))).toEqual([{ ...partSend, replyTo: { messageId: "m-7", quote: "for 8" } }]);
  });
});
