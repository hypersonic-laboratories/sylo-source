// The end notice of a run now (client protocol, rule 134, capability `routine_run_end`): content-free, sent only to a connection that said the name, and
// heard by a session as one event that keys the end by routine.
import { describe, expect, it } from "vitest";

import { CAPS_MINOR } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { FrameError, PROTOCOL_MINOR, routineRunEndFrameSchema, type ServerFrame } from "./frames.ts";
import { ChatSession } from "./session.ts";

const AT = Date.UTC(2026, 10, 9, 12, 0, 0);
const ROUTINE = "AAECAwQFBgcICQoLDA0ODw";
const end: ServerFrame = { type: "routine_run_end", routine: ROUTINE, ended: "done", said: false };
const SPEAKS = { minor: PROTOCOL_MINOR, caps: new Set(["routine_run_end"]) };

function opened(caps: string[]): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as ServerFrame[]) {
    chat.received(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(caps) }));
  }
  return chat;
}

describe("routine_run_end", () => {
  it("holds exactly the routine, how it ended and whether it said anything: no other member, none missing", () => {
    expect(routineRunEndFrameSchema.safeParse(end).success).toBe(true);
    const bad: unknown[] = [
      { ...end, text: "Nothing new" },
      { ...end, title: "Morning plan" },
      { ...end, count: 2 },
      { type: "routine_run_end", routine: ROUTINE, ended: "done" },
      { type: "routine_run_end", routine: ROUTINE, said: true },
      { type: "routine_run_end", ended: "done", said: true },
      { ...end, ended: "started" },
      { ...end, said: "yes" },
      { ...end, routine: "not a routine" },
    ];
    for (const frame of bad) {
      expect(routineRunEndFrameSchema.safeParse(frame).success, JSON.stringify(frame)).toBe(false);
    }
    for (const ended of ["done", "failed", "stopped", "too_late"] as const) {
      expect(routineRunEndFrameSchema.safeParse({ ...end, ended }).success).toBe(true);
    }
  });

  it("is written to a connection that speaks the capability and to none that does not", () => {
    const wire = encodeServerFrame(end, SPEAKS);
    const decoded = decodeServerFrame(wire);
    expect(decoded.ok && decoded.frame).toEqual(end);
    expect(() => encodeServerFrame(end, { minor: PROTOCOL_MINOR, caps: new Set() })).toThrow(FrameError);
    expect(() => encodeServerFrame(end, CAPS_MINOR)).toThrow(FrameError);
  });

  it("is heard as one event naming the routine, and only where the connection speaks it", () => {
    const speaking = opened(["routine_run_end"]);
    expect(speaking.takesRoutineRunEnd).toBe(true);
    expect(speaking.received(encodeServerFrame(end, SPEAKS)).events).toEqual([{ kind: "routine_run_end", routine: ROUTINE, ended: "done", said: false }]);
    const silent = opened([]);
    expect(silent.takesRoutineRunEnd).toBe(false);
  });
});
