// A listed routine's `ranNow` (capability `routine_ran_now`): a time alone, sent only to a connection that said the name, lowered away for any other.
import { describe, expect, it } from "vitest";

import { CAPS, CAPS_MINOR } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { CAP_LOWERINGS, PROTOCOL_MINOR, type ServerFrame, serverFrameSchema } from "./frames.ts";

const AT = Date.UTC(2026, 10, 9, 12, 0, 0);
const listed = {
  routine: "r".repeat(22),
  schedule: { tz: "UTC", at: [60] },
  scopes: [{ scope: "core", epoch: 1 }],
  root: "a".repeat(43),
  intent: "a".repeat(43),
  exp: AT,
  state: "active",
};
const frame = (...routines: object[]): ServerFrame => ({ type: "routines", routines }) as ServerFrame;
const SPEAKS = { minor: PROTOCOL_MINOR, caps: new Set(["routine_ran_now"]) };
const SILENT = { minor: PROTOCOL_MINOR, caps: new Set<string>() };

describe("routine_ran_now", () => {
  it("is a named capability with a lowering and no minor", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.routine_ran_now;
    expect(entry.minor).toBeUndefined();
    expect(CAP_LOWERINGS.map(([cap]) => cap)).toContain("routine_ran_now");
    expect(CAPS_MINOR).toBe(273);
  });

  it("holds ranNow as a time and nothing else", () => {
    expect(serverFrameSchema.safeParse(frame({ ...listed, ranNow: AT })).success).toBe(true);
    expect(serverFrameSchema.safeParse(frame(listed)).success).toBe(true);
    for (const bad of ["yesterday", -1, 1.5, { at: AT }, null]) {
      expect(serverFrameSchema.safeParse(frame({ ...listed, ranNow: bad })).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("is written to a connection that speaks it and lowered away from one that does not", () => {
    const withIt = frame({ ...listed, ranNow: AT }, { ...listed, routine: "s".repeat(22) });
    const sent = decodeServerFrame(encodeServerFrame(withIt, SPEAKS));
    expect(sent.ok && sent.frame).toEqual(withIt);
    const lowered = decodeServerFrame(encodeServerFrame(withIt, SILENT));
    expect(lowered.ok && lowered.frame).toEqual(frame(listed, { ...listed, routine: "s".repeat(22) }));
    expect(encodeServerFrame(withIt, SILENT)).not.toContain("ranNow");
    expect(encodeServerFrame(withIt, CAPS_MINOR)).not.toContain("ranNow");
  });

  it("leaves a list without ranNow as it was", () => {
    const plain = frame(listed);
    expect(encodeServerFrame(plain, SILENT)).toBe(encodeServerFrame(plain, SPEAKS));
  });
});
