// Where the person is (client protocol, rule 994): `place_set` and the `place` a listed routine carries, the minor they need, who may send the frame, what a
// connection below 145 is sent, and what a device sends and where.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, DEVICE_ONLY_TYPES, forMinor, frameMinor, MAX_PLACE, type ServerFrame } from "./frames.ts";
import { ChatSession } from "./session.ts";
import { LOOK_MINOR, ROUTINE_SET_MINOR } from "./watch.ts";

const set: ClientFrame = { type: "place_set", text: "Oakland, California, United States" };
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
const open = (wire: string, role: "client" | "companion" = "client", minor = ROUTINE_SET_MINOR) => receiveClientFrame("open", wire, { role, minor });

describe("place_set", () => {
  it("is minor 145, a full device's alone", () => {
    expect(frameMinor(set)).toBe(ROUTINE_SET_MINOR);
    expect(DEVICE_ONLY_TYPES.has("place_set")).toBe(true);
    expect(open(encodeClientFrame(set), "companion")).toMatchObject({ ok: false, code: "device_required" });
  });

  it("reads a place, or none to take it back, and refuses a connection below 145", () => {
    expect(open(encodeClientFrame(set))).toMatchObject({ ok: true, frame: set });
    expect(open(encodeClientFrame({ type: "place_set" }))).toMatchObject({ ok: true, frame: { type: "place_set" } });
    expect(open(encodeClientFrame(set), "client", LOOK_MINOR).ok).toBe(false);
  });

  it("takes a name and nothing else: not empty, not long, no markup, no line break, no stray space", () => {
    for (const text of ["", "x".repeat(MAX_PLACE + 1), "<b>Lisbon</b>", "Lisbon\nPortugal", " Lisbon", "Lisbon ", "https://example.com/a"]) {
      expect(open(JSON.stringify({ v: 1, type: "place_set", text })).ok, JSON.stringify(text)).toBe(false);
    }
    expect(open(JSON.stringify({ v: 1, type: "place_set", text: "São Paulo, Brazil" })).ok).toBe(true);
    expect(open(JSON.stringify({ v: 1, type: "place_set", text: "x".repeat(MAX_PLACE) })).ok).toBe(true);
  });
});

describe("the place a listed routine carries", () => {
  const listed: ServerFrame = { type: "routines", routines: [row({ place: { text: "Lisbon, Portugal", by: "you" } })] };

  it("is the words and whose word it is, to a connection of 145 or more", () => {
    expect(decodeServerFrame(encodeServerFrame(listed))).toEqual({ ok: true, frame: listed });
    expect(forMinor(listed, ROUTINE_SET_MINOR)).toEqual(listed);
    for (const place of [{ text: "Lisbon", by: "model" }, { text: "", by: "you" }, { text: "Lisbon", by: "you", extra: 1 }, { by: "you" }]) {
      expect(decodeServerFrame(JSON.stringify({ v: 1, type: "routines", routines: [row({ place })] })).ok).toBe(false);
    }
  });

  it("is left out for a connection below 145", () => {
    const older = forMinor(listed, LOOK_MINOR);
    expect(older.type === "routines" && older.routines.every((routine) => !("place" in routine))).toBe(true);
  });
});

describe("a device that says where the person is", () => {
  const minor = (value: number): ServerFrame => ({ type: "welcome", minor: value, latestSeq: 0, serverMinor: value });
  const idle: ServerFrame = { type: "presence", state: "idle", since: 0 };
  const chat = () => new ChatSession({ afterSeq: 0, client: "test/1.0", now: () => 0, newId: () => "id-1" });
  const written = (step: { readonly frames: readonly string[] }) => step.frames.map((wire) => JSON.parse(wire));

  it("sends the place, or its absence, once on a connection of 145 or more", () => {
    const session = chat();
    session.connected();
    for (const frame of [minor(ROUTINE_SET_MINOR), idle, { type: "pong" } as const]) {
      session.received(encodeServerFrame(frame));
    }
    expect(written(session.setPlace("Lisbon, Portugal"))).toEqual([{ v: 1, type: "place_set", text: "Lisbon, Portugal" }]);
    expect(written(session.setPlace())).toEqual([{ v: 1, type: "place_set" }]);
  });

  it("refuses with not_sent on a connection below 145, and sends nothing", () => {
    const session = chat();
    session.connected();
    for (const frame of [minor(LOOK_MINOR), idle, { type: "pong" } as const]) {
      session.received(encodeServerFrame(frame));
    }
    const step = session.setPlace("Lisbon");
    expect(step.frames).toEqual([]);
    expect(step.events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });

  it("refuses with not_sent on a companion's connection", () => {
    const session = new ChatSession({ afterSeq: 0, client: "test/1.0", now: () => 0, newId: () => "id-1", companion: true });
    const step = session.setPlace("Lisbon");
    expect(step.frames).toEqual([]);
    expect(step.events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });

  it("keeps a place told while no connection is open and sends it once after the next welcome, the last one told", () => {
    const session = chat();
    expect(session.setPlace("Lisbon").frames).toEqual([]);
    expect(session.setPlace("Lisboa, Portugal").frames).toEqual([]);
    session.connected();
    const first = session.received(encodeServerFrame(minor(ROUTINE_SET_MINOR)));
    expect(written(first).filter((frame) => frame.type === "place_set")).toEqual([{ v: 1, type: "place_set", text: "Lisboa, Portugal" }]);
    session.received(encodeServerFrame(idle));
    session.received(encodeServerFrame({ type: "pong" }));
    session.connected();
    const second = session.received(encodeServerFrame(minor(ROUTINE_SET_MINOR)));
    expect(written(second).filter((frame) => frame.type === "place_set")).toEqual([]);
  });

  it("does not send a kept place again once it went at once on an open connection", () => {
    const session = chat();
    session.setPlace("Lisbon");
    session.connected();
    session.received(encodeServerFrame(minor(ROUTINE_SET_MINOR)));
    session.received(encodeServerFrame(idle));
    session.received(encodeServerFrame({ type: "pong" }));
    expect(written(session.setPlace("Porto, Portugal"))).toEqual([{ v: 1, type: "place_set", text: "Porto, Portugal" }]);
    session.connected();
    expect(written(session.received(encodeServerFrame(minor(ROUTINE_SET_MINOR)))).filter((frame) => frame.type === "place_set")).toEqual([]);
  });
});
