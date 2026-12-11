// The cards of the nightly tidy (client protocol, rules 1019 to 1021): the answer frame, who may send it and from which minor, and the session's `answerDream`.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { DREAM_MINOR, dreamKinds, dreamOutcomes, dreamStates } from "./dream.ts";
import { CODEC_MINOR, DEVICE_ONLY_TYPES, frameMinor, PROTOCOL_MINOR } from "./frames.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 10, 4, 12);

function opened(minor = DREAM_MINOR): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor, latestSeq: 0, serverMinor: minor },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as const) {
    chat.received(encodeServerFrame(frame, DREAM_MINOR));
  }
  return chat;
}

describe("the nightly tidy's cards", () => {
  it("is minor 204, which the codec, the protocol and the session speak (or a later one)", () => {
    expect(DREAM_MINOR).toBe(204);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(DREAM_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(DREAM_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(DREAM_MINOR);
    expect(frameMinor({ type: "dream_answer" })).toBe(DREAM_MINOR);
    expect(frameMinor({ type: "dream_answer_result" })).toBe(DREAM_MINOR);
    expect(DEVICE_ONLY_TYPES.has("dream_answer")).toBe(true);
    expect([dreamKinds, dreamStates, dreamOutcomes].map((list) => list.length)).toEqual([3, 3, 3]);
  });

  it("reads the answer with its members alone, and the result with an outcome from the list", () => {
    const ask = { type: "dream_answer", opId: "op-1", proposal: "p1a2b3c4d", keep: false } as const;
    expect(decodeClientFrame(encodeClientFrame(ask))).toEqual({ ok: true, frame: ask });
    expect(decodeClientFrame(JSON.stringify({ v: 1, type: "dream_answer", opId: "op-1", proposal: "p1a2b3c4d" })).ok).toBe(false);
    expect(decodeClientFrame(JSON.stringify({ v: 1, ...ask, extra: 1 })).ok).toBe(false);
    const result = { type: "dream_answer_result", opId: "op-1", outcome: "kept" } as const;
    expect(decodeServerFrame(encodeServerFrame(result, DREAM_MINOR))).toEqual({ ok: true, frame: result });
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...result, outcome: "later" })).ok).toBe(false);
  });

  it("takes the answer from a full device of 204, refuses it below as unknown and from a companion as device_required", () => {
    const wire = encodeClientFrame({ type: "dream_answer", opId: "op-1", proposal: "p1a2b3c4d", keep: true });
    expect(receiveClientFrame("open", wire, { role: "client", minor: DREAM_MINOR })).toMatchObject({ ok: true, frame: { type: "dream_answer" } });
    expect(receiveClientFrame("open", wire, { role: "client", minor: DREAM_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
    expect(receiveClientFrame("open", wire, { role: "companion", minor: DREAM_MINOR })).toEqual({ ok: false, code: "device_required", close: false });
  });

  it("sends the answer once and tells its result as an event", () => {
    const chat = opened();
    expect(chat.takesDreams).toBe(true);
    const step = chat.answerDream("op-1", "p1a2b3c4d", true);
    expect(step.frames.map((wire) => decodeClientFrame(wire))).toEqual([
      { ok: true, frame: { type: "dream_answer", opId: "op-1", proposal: "p1a2b3c4d", keep: true } },
    ]);
    const told = chat.received(encodeServerFrame({ type: "dream_answer_result", opId: "op-1", outcome: "kept" }, DREAM_MINOR));
    expect(told.events).toContainEqual({ kind: "dream_answer", opId: "op-1", outcome: "kept" });
    expect(
      chat
        .received(encodeServerFrame({ type: "dream_answer_result", opId: "op-1", outcome: "kept" }, DREAM_MINOR))
        .events.some((e) => e.kind === "dream_answer"),
    ).toBe(false);
  });

  it("says offline at once on a connection below 204 or a malformed card, and sends nothing", () => {
    const old = opened(DREAM_MINOR - 1);
    expect(old.takesDreams).toBe(false);
    const step = old.answerDream("op-1", "p1a2b3c4d", false);
    expect(step.frames).toEqual([]);
    expect(step.events).toContainEqual({ kind: "dream_answer", opId: "op-1", outcome: "offline" });
    expect(opened().answerDream("op-2", "Not A Token!", true).events).toContainEqual({ kind: "not_sent", problem: "malformed" });
  });
});
