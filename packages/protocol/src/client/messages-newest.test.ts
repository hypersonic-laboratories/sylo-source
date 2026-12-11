// A thread's newest messages (client protocol, rules 1074 and 1075): `messages_around` with `newest: true` in place of `seq`, the one frame whose
// members are two shapes, and what a connection below `MESSAGES_NEWEST_MINOR` is taken to say.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, encodeClientFrame, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, MAX_AROUND, MESSAGES_AROUND_MINOR, MESSAGES_NEWEST_MINOR, messagesAroundFrameSchema, PROTOCOL_MINOR } from "./frames.ts";

const newest: ClientFrame = { type: "messages_around", requestId: "around-1", newest: true, thread: "side-1", before: MAX_AROUND, after: 0 };
const wire = (members: Record<string, unknown>): string => JSON.stringify({ v: 1, type: "messages_around", requestId: "around-1", ...members });

describe("a messages_around that asks for a thread's newest messages", () => {
  it("is the minor 244, and PROTOCOL_MINOR is it", () => {
    expect(MESSAGES_NEWEST_MINOR).toBe(244);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(MESSAGES_NEWEST_MINOR);
  });

  it("round trips, with 1 to 20 messages of a thread and none after them", () => {
    expect(decodeClientFrame(encodeClientFrame(newest))).toEqual({ ok: true, frame: newest });
    const one: ClientFrame = { ...newest, before: 1 };
    expect(decodeClientFrame(encodeClientFrame(one))).toEqual({ ok: true, frame: one });
  });

  it("is exactly one of seq and newest, and the seq read is as it was", () => {
    const seq = { type: "messages_around", requestId: "around-1", seq: 5, before: 0, after: 0 } as const;
    expect(messagesAroundFrameSchema.safeParse(seq).success).toBe(true);
    expect(messagesAroundFrameSchema.safeParse({ ...seq, thread: "side-1", before: 20, after: 20 }).success).toBe(true);
    expect(decodeClientFrame(wire({ seq: 5, newest: true, thread: "side-1", before: 20, after: 0 })).ok).toBe(false);
    expect(decodeClientFrame(wire({ thread: "side-1", before: 20, after: 0 })).ok).toBe(false);
    expect(decodeClientFrame(wire({ before: 20, after: 0 })).ok).toBe(false);
  });

  it("reads the main thread's newest without a thread, as a seq read reads the main thread's messages", () => {
    const main: ClientFrame = { type: "messages_around", requestId: "around-1", newest: true, before: 20, after: 0 };
    expect(decodeClientFrame(encodeClientFrame(main))).toEqual({ ok: true, frame: main });
    expect(receiveClientFrame("open", encodeClientFrame(main), { role: "client", minor: MESSAGES_NEWEST_MINOR })).toMatchObject({ ok: true, frame: main });
    expect(receiveClientFrame("open", encodeClientFrame(main), { role: "client", minor: MESSAGES_NEWEST_MINOR - 1 })).toMatchObject({
      ok: false,
      code: "invalid_frame",
    });
  });

  it("takes a thread of 1 or more characters, no after, and 1 to 20 before, and newest is only ever true", () => {
    const base = { newest: true, thread: "side-1", before: 20, after: 0 };
    expect(decodeClientFrame(wire(base)).ok).toBe(true);
    for (const bad of [
      { ...base, thread: "" },
      { ...base, after: 1 },
      { ...base, after: 20 },
      { ...base, before: 0 },
      { ...base, before: MAX_AROUND + 1 },
      { ...base, before: -1 },
      { ...base, newest: false },
      { ...base, newest: "true" },
      { ...base, newest: 1 },
      { ...base, limit: 5 },
    ]) {
      expect(decodeClientFrame(wire(bad)).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it("is refused as invalid on a connection below 244, and taken from a connection of it, a companion's too", () => {
    const text = encodeClientFrame(newest);
    for (const role of ["client", "companion"] as const) {
      expect(receiveClientFrame("open", text, { role, minor: MESSAGES_NEWEST_MINOR - 1 })).toMatchObject({ ok: false, code: "invalid_frame" });
      expect(receiveClientFrame("open", text, { role, minor: MESSAGES_AROUND_MINOR })).toMatchObject({ ok: false, code: "invalid_frame" });
      expect(receiveClientFrame("open", text, { role, minor: MESSAGES_NEWEST_MINOR })).toMatchObject({ ok: true, frame: newest });
    }
    // The seq read is taken below it as before, and a connection below 30 has no messages_around at all.
    const seq = JSON.stringify({ v: 1, type: "messages_around", requestId: "around-2", seq: 9, before: 1, after: 1 });
    expect(receiveClientFrame("open", seq, { role: "client", minor: MESSAGES_AROUND_MINOR }).ok).toBe(true);
    expect(receiveClientFrame("open", text, { role: "client", minor: MESSAGES_AROUND_MINOR - 1 })).toMatchObject({ ok: false, code: "unknown_frame" });
  });
});
