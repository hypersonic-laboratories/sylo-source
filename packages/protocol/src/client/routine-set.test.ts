// A device changing a routine itself (client protocol, rule 992): its two frames, the minor they need, and what a connection below it is sent of a listed routine.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeClientFrame, encodeServerFrame, FrameError, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, DEVICE_ONLY_TYPES, forMinor, frameMinor, MAX_ROUTINE_INSTRUCTIONS, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import { SESSION_MINOR } from "./session.ts";
import { LOOK_MINOR, ROUTINE_SET_MINOR } from "./watch.ts";

const set: ClientFrame = {
  type: "routine_set",
  opId: "set-1",
  routine: "R".repeat(22),
  replaces: "a".repeat(43),
  title: "Morning plan",
  instructions: "Lay out my day.",
  intent: "aW50ZW50",
};
const row = (extra: object) =>
  ({
    routine: "R".repeat(22),
    title: "Morning plan",
    schedule: { tz: "Europe/Madrid", at: [450] },
    scopes: [{ scope: "core", epoch: 1 }],
    root: "a".repeat(43),
    intent: "b".repeat(43),
    exp: 1_790_000_000_000,
    state: "active",
    ...extra,
  }) as never;

describe("routine_set and routine_set_result", () => {
  it("is minor 145, which the protocol and the session speak (and any later one)", () => {
    expect(ROUTINE_SET_MINOR).toBe(145);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(ROUTINE_SET_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(ROUTINE_SET_MINOR);
    expect(frameMinor(set)).toBe(ROUTINE_SET_MINOR);
    const result: ServerFrame = { type: "routine_set_result", opId: "set-1", outcome: "done" };
    expect(frameMinor(result)).toBe(ROUTINE_SET_MINOR);
  });

  it("reads and writes the request with or without its words, and refuses a connection below 145 and an empty or too long text", () => {
    expect(receiveClientFrame("open", encodeClientFrame(set), { role: "client", minor: ROUTINE_SET_MINOR })).toMatchObject({ ok: true, frame: set });
    const bare = { type: "routine_set", opId: "set-1", routine: "R".repeat(22), replaces: "a".repeat(43), intent: "aW50ZW50" } as const;
    expect(receiveClientFrame("open", encodeClientFrame(bare), { role: "client", minor: ROUTINE_SET_MINOR })).toMatchObject({ ok: true, frame: bare });
    // Words alone carry no intent: nothing is signed for them.
    const words = { type: "routine_set", opId: "set-1", routine: "R".repeat(22), replaces: "a".repeat(43), instructions: "Lay out my day." } as const;
    expect(receiveClientFrame("open", encodeClientFrame(words), { role: "client", minor: ROUTINE_SET_MINOR })).toMatchObject({ ok: true, frame: words });
    // It changes something, and names the root it replaces.
    const nothing = { v: 1, type: "routine_set", opId: "set-1", routine: "R".repeat(22), replaces: "a".repeat(43) };
    expect(receiveClientFrame("open", JSON.stringify(nothing), { role: "client", minor: ROUTINE_SET_MINOR }).ok).toBe(false);
    const { replaces: _, ...unplaced } = { ...nothing, intent: "aW50ZW50" };
    expect(receiveClientFrame("open", JSON.stringify(unplaced), { role: "client", minor: ROUTINE_SET_MINOR }).ok).toBe(false);
    expect(receiveClientFrame("open", encodeClientFrame(set), { role: "client", minor: LOOK_MINOR }).ok).toBe(false);
    for (const instructions of ["", "x".repeat(MAX_ROUTINE_INSTRUCTIONS + 1)]) {
      expect(receiveClientFrame("open", JSON.stringify({ v: 1, ...set, instructions }), { role: "client", minor: ROUTINE_SET_MINOR }).ok).toBe(false);
    }
  });

  it("is a device's frame only: a companion's connection is refused device_required", () => {
    const refused = receiveClientFrame("open", encodeClientFrame(set), { role: "companion", minor: ROUTINE_SET_MINOR });
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.code).toBe("device_required");
    expect(DEVICE_ONLY_TYPES.has("routine_set")).toBe(true);
  });

  it("answers done alone, or refused with a code", () => {
    for (const frame of [
      { type: "routine_set_result", opId: "set-1", outcome: "done" },
      { type: "routine_set_result", opId: "set-1", outcome: "refused", code: "wrong_routine" },
      { type: "routine_set_result", opId: "set-1", outcome: "refused", code: "stale" },
    ] as const) {
      expect(decodeServerFrame(encodeServerFrame(frame))).toEqual({ ok: true, frame });
    }
    for (const frame of [
      { type: "routine_set_result", opId: "set-1", outcome: "done", code: "locked" },
      { type: "routine_set_result", opId: "set-1", outcome: "refused" },
    ]) {
      expect(decodeServerFrame(JSON.stringify({ v: 1, ...frame })).ok).toBe(false);
    }
    expect(() => encodeServerFrame({ type: "routine_set_result", opId: "set-1", outcome: "done" }, LOOK_MINOR)).toThrow(FrameError);
  });

  it("lists a routine's instructions to a connection of 145 or more, and without them below", () => {
    const listed: ServerFrame = { type: "routines", routines: [row({ instructions: "Lay out my day." })] };
    expect(decodeServerFrame(encodeServerFrame(listed))).toEqual({ ok: true, frame: listed });
    expect(forMinor(listed, ROUTINE_SET_MINOR)).toEqual(listed);
    const older = forMinor(listed, LOOK_MINOR);
    expect(older.type === "routines" && older.routines.every((routine) => !("instructions" in routine))).toBe(true);
    const oldest = forMinor({ type: "routines", routines: [row({ instructions: "x", look: true, origin: "default" })] }, LOOK_MINOR - 1);
    expect(oldest.type === "routines" && oldest.routines[0]).toEqual(row({}));
  });

  it("lists the roots a change replaced to a connection of 145 or more, and not below", () => {
    const listed: ServerFrame = { type: "routines", routines: [row({ replaced: ["c".repeat(43)] })] };
    expect(decodeServerFrame(encodeServerFrame(listed))).toEqual({ ok: true, frame: listed });
    expect(forMinor(listed, ROUTINE_SET_MINOR)).toEqual(listed);
    const older = forMinor(listed, LOOK_MINOR);
    expect(older.type === "routines" && older.routines.every((routine) => !("replaced" in routine))).toBe(true);
    expect(decodeServerFrame(JSON.stringify({ v: 1, type: "routines", routines: [row({ replaced: [] })] })).ok).toBe(false);
  });
});
