// The inbox watch (client protocol, rules 894 to 899): its two frames, the member that marks its card and its routine, what a connection below
// minor 97 is sent and refuses, and the session's `setWatch` and its `watch` event.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeClientFrame, encodeServerFrame, FrameError, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, forMinor, frameMinor, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import { SESSION_MINOR } from "./session.ts";
import { LOOK_MINOR, WATCH_MINOR, WATCH_PLAN_MINOR, watchRefusals } from "./watch.ts";

const AT = Date.UTC(2026, 9, 25, 12);
const card: ServerFrame = {
  type: "card",
  cardId: "card-30",
  kind: "routine",
  state: "open",
  schedule: { tz: "Europe/Madrid", at: [427, 457] },
  scopes: ["connectors", "conversation", "core", "profile"],
  expires: AT + 3_600_000,
  watch: true,
};
const listed: ServerFrame = {
  type: "routines",
  routines: [
    {
      routine: "R".repeat(22),
      title: "Inbox watch",
      schedule: { tz: "Europe/Madrid", at: [427, 457] },
      scopes: [{ scope: "core", epoch: 1 }],
      root: "a".repeat(43),
      intent: "b".repeat(43),
      exp: AT + 86_400_000,
      state: "active",
      next: AT + 1_800_000,
      watch: true,
    },
  ],
};

describe("the inbox watch", () => {
  it("is minor 97, with the protocol and the app's session past it", () => {
    expect(WATCH_MINOR).toBe(97);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(WATCH_MINOR);
    expect(SESSION_MINOR).toBe(PROTOCOL_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(WATCH_PLAN_MINOR);
    const set: ClientFrame = { type: "watch_set", opId: "op-1", on: true };
    const result: ServerFrame = { type: "watch_result", opId: "op-1", outcome: "done" };
    expect(frameMinor(set)).toBe(WATCH_MINOR);
    expect(frameMinor(result)).toBe(WATCH_MINOR);
    expect(frameMinor(card)).toBe(WATCH_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(LOOK_MINOR);
  });

  it("reads and writes a card and a listed routine that carry watch true, and refuses false", () => {
    for (const frame of [card, listed]) {
      expect(decodeServerFrame(encodeServerFrame(frame, WATCH_PLAN_MINOR))).toEqual({ ok: true, frame });
    }
    const wire = JSON.stringify({ v: 1, ...card, watch: false });
    expect(decodeServerFrame(wire).ok).toBe(false);
  });

  it("sends a connection below 97 the routine as the ordinary one it is, and no card marked watch", () => {
    const old = forMinor(listed, WATCH_MINOR - 1);
    expect(old.type === "routines" && old.routines.every((routine) => !("watch" in routine))).toBe(true);
    expect(() => encodeServerFrame(card, WATCH_MINOR - 1)).toThrow(FrameError);
    expect(() => encodeServerFrame({ type: "watch_result", opId: "op-1", outcome: "done" }, WATCH_MINOR - 1)).toThrow(FrameError);
  });

  it("lists `watchable` true where the deployment can run the watch, never false, and sends it to no connection below 97", () => {
    const watchable: ServerFrame = { type: "routines", routines: [], watchable: true };
    expect(decodeServerFrame(encodeServerFrame(watchable, WATCH_PLAN_MINOR))).toEqual({ ok: true, frame: watchable });
    expect(decodeServerFrame(JSON.stringify({ v: 1, type: "routines", routines: [], watchable: false })).ok).toBe(false);
    expect(forMinor(watchable, WATCH_PLAN_MINOR)).toEqual(watchable);
    expect(forMinor(watchable, WATCH_MINOR - 1)).toEqual({ type: "routines", routines: [] });
    const both = forMinor({ ...listed, watchable: true } as ServerFrame, WATCH_MINOR - 1);
    expect(both).not.toHaveProperty("watchable");
    expect(both.type === "routines" && both.routines.every((routine) => !("watch" in routine))).toBe(true);
  });

  it("takes watch_set from a connection of 97, and refuses it below", () => {
    const wire = encodeClientFrame({ type: "watch_set", opId: "op-1", on: true });
    expect(receiveClientFrame("open", wire, { role: "client", minor: WATCH_MINOR })).toMatchObject({ ok: true, frame: { type: "watch_set", on: true } });
    expect(receiveClientFrame("open", wire, { role: "client", minor: WATCH_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
  });

  it("answers done, or refuses with a code of the list, and a code exactly with refused", () => {
    for (const code of watchRefusals) {
      const frame: ServerFrame = { type: "watch_result", opId: "op-1", outcome: "refused", code };
      expect(decodeServerFrame(encodeServerFrame(frame))).toEqual({ ok: true, frame });
    }
    for (const bad of [
      { type: "watch_result", opId: "op-1", outcome: "refused" },
      { type: "watch_result", opId: "op-1", outcome: "done", code: "busy" },
      { type: "watch_result", opId: "op-1", outcome: "refused", code: "nope" },
    ]) {
      expect(decodeServerFrame(JSON.stringify({ v: 1, ...bad })).ok).toBe(false);
    }
  });
});

describe("a routine that only looks (rules 987 to 991)", () => {
  const lookCard: ServerFrame = {
    type: "card",
    cardId: "card-31",
    kind: "routine",
    state: "open",
    schedule: { tz: "Europe/Madrid", at: [450] },
    scopes: ["connectors", "conversation", "core", "profile"],
    expires: AT + 3_600_000,
    look: true,
  };
  const row = (extra: object) =>
    ({
      routine: "R".repeat(22),
      title: "Morning plan",
      schedule: { tz: "Europe/Madrid", at: [450] },
      scopes: [{ scope: "core", epoch: 1 }],
      root: "a".repeat(43),
      intent: "b".repeat(43),
      exp: AT + 86_400_000,
      state: "active",
      ...extra,
    }) as never;
  const lookListed: ServerFrame = { type: "routines", routines: [row({ look: true, origin: "default" })] };

  it("is minor 143, which the protocol and the session speak at least", () => {
    expect(LOOK_MINOR).toBe(143);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(LOOK_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(LOOK_MINOR);
    expect(frameMinor(lookCard)).toBe(LOOK_MINOR);
  });

  it("reads and writes a card and a listed routine with look true and origin default, and refuses false and other origins", () => {
    for (const frame of [lookCard, lookListed]) {
      expect(decodeServerFrame(encodeServerFrame(frame))).toEqual({ ok: true, frame });
    }
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...lookCard, look: false })).ok).toBe(false);
    expect(decodeServerFrame(JSON.stringify({ v: 1, type: "routines", routines: [row({ origin: "user" })] })).ok).toBe(false);
    expect(decodeServerFrame(JSON.stringify({ v: 1, type: "routines", routines: [row({ look: false })] })).ok).toBe(false);
  });

  it("sends a connection below 143 no look card and the list without look and origin", () => {
    expect(() => encodeServerFrame(lookCard, LOOK_MINOR - 1)).toThrow(FrameError);
    const old = forMinor(lookListed, LOOK_MINOR - 1);
    expect(old.type === "routines" && old.routines.every((routine) => !("look" in routine) && !("origin" in routine))).toBe(true);
  });

  it("sends a connection of 143 or more none of the inbox watch's members", () => {
    const legacy: ServerFrame = { type: "routines", watchable: true, routines: [row({ watch: true, cadence: "steady", plan: false, look: true })] };
    const current = forMinor(legacy, LOOK_MINOR);
    expect(current).not.toHaveProperty("watchable");
    expect(current.type === "routines" && current.routines[0]).toEqual(row({ look: true }));
    const older = forMinor(legacy, WATCH_PLAN_MINOR);
    expect(older.type === "routines" && older.routines[0]).toEqual(row({ watch: true, cadence: "steady", plan: false }));
  });

  it("reads a hello with the device's locale, and refuses one that is not a tag", () => {
    const hello = { type: "hello", minor: LOOK_MINOR, afterSeq: 0, locale: "en-US" } as const;
    expect(receiveClientFrame("hello", encodeClientFrame(hello), { role: "client", minor: 0 })).toMatchObject({ ok: true, frame: hello });
    for (const locale of ["", "e", "en US", "en-US-".repeat(8), 12]) {
      expect(receiveClientFrame("hello", JSON.stringify({ v: 1, ...hello, locale }), { role: "client", minor: 0 }).ok).toBe(false);
    }
  });
});
