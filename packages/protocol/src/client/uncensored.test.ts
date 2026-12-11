import { describe, expect, test } from "vitest";
import { CAPS_MINOR } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame, FrameError, receiveClientFrame } from "./codec.ts";
import type { ServerFrame, SparksFrame } from "./frames.ts";
import {
  UNCENSORED_CLIENT_TYPES,
  UNCENSORED_SERVER_TYPES,
  UNCENSORED_TERMS_SINCE,
  uncensoredFrameSchema,
  uncensoredRecordSchema,
  uncensoredRefusals,
} from "./uncensored.ts";

const withIt = { minor: CAPS_MINOR, caps: new Set(["uncensored"]) };
const without = { minor: CAPS_MINOR, caps: new Set<string>() };
const wire = (frame: Record<string, unknown>): string => JSON.stringify({ v: 1, ...frame });

const CLIENT: Record<(typeof UNCENSORED_CLIENT_TYPES)[number], Record<string, unknown>> = {
  uncensored_get: { type: "uncensored_get" },
  uncensored_accept: { type: "uncensored_accept", opId: "o1", termsVersion: "2026-12-01" },
  uncensored_set: { type: "uncensored_set", opId: "o1", on: true },
  uncensored_chat: { type: "uncensored_chat", opId: "o1", thread: "side-1" },
};
const SERVER: Record<(typeof UNCENSORED_SERVER_TYPES)[number], ServerFrame> = {
  uncensored: { type: "uncensored", offered: true, on: true, accepted: { termsVersion: "2026-12-01", at: 5 }, current: true, chats: ["side-1"], ref: "o1" },
};

describe("the Uncensored frames (capability uncensored)", () => {
  test("every client frame is taken from a connection that said uncensored and refused as unknown from one that did not", () => {
    for (const type of UNCENSORED_CLIENT_TYPES) {
      expect(receiveClientFrame("open", wire(CLIENT[type]), { role: "client", ...withIt }), type).toMatchObject({ ok: true });
      expect(receiveClientFrame("open", wire(CLIENT[type]), { role: "client", ...without }), type).toMatchObject({ ok: false, code: "unknown_frame" });
    }
  });

  test("the server frame is lowered away from a connection that did not say uncensored, and round-trips for one that did", () => {
    for (const type of UNCENSORED_SERVER_TYPES) {
      expect(() => encodeServerFrame(SERVER[type], without), type).toThrow(FrameError);
      expect(decodeServerFrame(encodeServerFrame(SERVER[type], withIt)), type).toMatchObject({ ok: true, frame: SERVER[type] });
    }
  });

  test("the Sparks row uncensored is told as chat, folded into any chat row, to a connection that did not say uncensored", () => {
    const week: SparksFrame = {
      type: "sparks",
      requestId: "s1",
      plan: "free",
      used: 300,
      limit: 250_000_000,
      renews: 1,
      breakdown: [
        { category: "uncensored", sparks: 200 },
        { category: "chat", sparks: 100 },
      ],
    };
    expect(JSON.parse(encodeServerFrame(week, withIt)).breakdown).toEqual(week.breakdown);
    const lowered = JSON.parse(encodeServerFrame(week, without)) as { breakdown: { category: string; sparks: number }[] };
    expect(lowered.breakdown).toEqual([{ category: "chat", sparks: 300 }]);
    const only = { ...week, used: 50, breakdown: [{ category: "uncensored" as const, sparks: 50 }] };
    expect(JSON.parse(encodeServerFrame(only, without)).breakdown).toEqual([{ category: "chat", sparks: 50 }]);
  });

  test("a frame carries no words: a member the schema does not name is refused", () => {
    expect(receiveClientFrame("open", wire({ ...CLIENT.uncensored_accept, text: "hi" }), { role: "client", ...withIt })).toMatchObject({ ok: false });
    expect(receiveClientFrame("open", wire({ ...CLIENT.uncensored_accept, termsVersion: "last week" }), { role: "client", ...withIt })).toMatchObject({
      ok: false,
    });
    expect(uncensoredFrameSchema.safeParse({ ...SERVER.uncensored, text: "x" }).success).toBe(false);
    expect(uncensoredRecordSchema.safeParse({ on: true, chats: [], words: "x" }).success).toBe(false);
  });

  test("names the refusals the edge checks, in its order, and a terms date no later than a version of the Terms can be", () => {
    expect(uncensoredRefusals).toEqual(["not_here", "client", "region", "not_accepted", "stale_terms", "off", "unavailable", "limit_reached"]);
    expect(UNCENSORED_TERMS_SINCE).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
  });
});
