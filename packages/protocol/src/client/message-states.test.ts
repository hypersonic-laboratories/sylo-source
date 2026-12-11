// What became of the person's messages (client protocol, rules 1012 to 1014), past what the vectors say: the order of the states, the frame's limits, the
// minor it needs, that a client never sends it, and what the session does with one.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { PROTOCOL_MINOR, type ServerFrame, serverFrameSchema, typeMinors } from "./frames.ts";
import { higherReceipt, MAX_MESSAGE_STATES, MESSAGE_STATE_MINOR, messageStateFrameSchema } from "./message-states.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 10, 3, 12, 0, 0);

function opened(minor = MESSAGE_STATE_MINOR): { chat: ChatSession; feed: (...frames: ServerFrame[]) => Step[] } {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  const feed = (...frames: ServerFrame[]): Step[] => frames.map((frame) => chat.received(encodeServerFrame(frame, minor)));
  feed({ type: "welcome", minor, latestSeq: 0, serverMinor: minor }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
  return { chat, feed };
}

describe("the states of a message", () => {
  it("only go up: the higher of two, and any beats none", () => {
    expect(higherReceipt("sent", "delivered")).toBe("delivered");
    expect(higherReceipt("read", "delivered")).toBe("read");
    expect(higherReceipt("delivered", "sent")).toBe("delivered");
    expect(higherReceipt("read", "read")).toBe("read");
    expect(higherReceipt(undefined, "sent")).toBe("sent");
    expect(higherReceipt("delivered", undefined)).toBe("delivered");
    expect(higherReceipt(undefined, undefined)).toBeUndefined();
  });
});

describe("the message_state frame", () => {
  it("is of minor 170, which the codec and the session carry", () => {
    expect(MESSAGE_STATE_MINOR).toBe(170);
    expect(typeMinors.get("message_state")).toBe(MESSAGE_STATE_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(MESSAGE_STATE_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(MESSAGE_STATE_MINOR);
  });

  it("names 1 to 64 seqs, ascending and none twice, and a state of delivered or read", () => {
    const ok = (frame: object) => messageStateFrameSchema.safeParse({ type: "message_state", state: "read", at: AT, seqs: [1], ...frame }).success;
    expect(ok({})).toBe(true);
    expect(ok({ seqs: Array.from({ length: MAX_MESSAGE_STATES }, (_, i) => i + 1) })).toBe(true);
    expect(ok({ seqs: Array.from({ length: MAX_MESSAGE_STATES + 1 }, (_, i) => i + 1) })).toBe(false);
    expect(ok({ seqs: [] })).toBe(false);
    expect(ok({ seqs: [2, 1] })).toBe(false);
    expect(ok({ seqs: [1, 1] })).toBe(false);
    expect(ok({ seqs: [0] })).toBe(false);
    expect(ok({ state: "sent" })).toBe(false);
    expect(ok({ state: "queued" })).toBe(false);
    expect(ok({ text: "hi" })).toBe(false);
  });

  it("is in the server's union and never one a client sends", () => {
    expect(serverFrameSchema.safeParse({ type: "message_state", state: "read", seqs: [3], at: AT }).success).toBe(true);
    const decoded = decodeClientFrame(JSON.stringify({ type: "message_state", state: "read", seqs: [3], at: AT }));
    expect(decoded.ok).toBe(false);
  });

  it("is not written to a connection below minor 170", () => {
    const frame: ServerFrame = { type: "message_state", state: "read", seqs: [3], at: AT };
    expect(() => encodeServerFrame(frame, MESSAGE_STATE_MINOR - 1)).toThrow();
    expect(decodeServerFrame(encodeServerFrame(frame, MESSAGE_STATE_MINOR)).ok).toBe(true);
  });
});

describe("the session", () => {
  it("hands the state on as an event with its seqs, and sends nothing back", () => {
    const { feed } = opened();
    const [step] = feed({ type: "message_state", state: "delivered", seqs: [4, 5], at: AT });
    expect(step?.events).toEqual([{ kind: "message_state", state: "delivered", seqs: [4, 5] }]);
    expect(step?.frames).toEqual([]);
  });
});
