// What a task keeps for the person at its end (client protocol, rules 322, 634 and 636): `next`, `notes` and `blockers` on `run_end` and `run_detail`, bounded in one
// function (`keptTaskEnd`) and in one schema, and left out for a connection below `TASK_END_MINOR`.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { forMinor, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import { keptEndLines, keptTaskEnd, MAX_END_ITEMS, MAX_END_LINE, TASK_END_MINOR } from "./journal.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 10, 6, 12);
const kept = { next: ["Book the 9:40 flight"], notes: ["The fare leaves out a checked bag"], blockers: ["The airline site asked for a login"] } as const;
const ended = (more: object = kept): ServerFrame => ({ type: "run_end", runId: "run-1", outcome: "done", at: AT, ...more }) as ServerFrame;
const detail = (more: object = kept): ServerFrame =>
  ({ type: "run_detail", opId: "op-1", runId: "run-1", title: "Flights", steps: [], startedAt: AT, outcome: "done", endedAt: AT + 1, ...more }) as ServerFrame;

describe("what a task keeps for the person at its end", () => {
  it("is the minor 272, and the minor everything speaks", () => {
    expect(TASK_END_MINOR).toBe(272);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(TASK_END_MINOR);
    expect(SESSION_MINOR).toBe(PROTOCOL_MINOR);
  });

  it("is told on a run_end and a run_detail, and read back as sent", () => {
    for (const frame of [ended(), detail(), ended({ next: ["a"] }), ended({ blockers: ["b", "c", "d", "e", "f"] }), ended({})]) {
      expect(decodeServerFrame(encodeServerFrame(frame, TASK_END_MINOR))).toEqual({ ok: true, frame });
    }
  });

  it("refuses a list that is blank, over five, repeated, on two lines, or holds a control or format character, and a line over 300 code points", () => {
    const bad: unknown[] = [
      [],
      [""],
      ["a", "b", "c", "d", "e", "f"],
      ["Same", "same"],
      ["one\ntwo"],
      ["tab\there"],
      ["bell\u0007"],
      ["a\u202eb"],
      ["a\u200bb"],
      ["a\u2028b"],
      [" padded"],
      ["lone \ud800"],
      ["x".repeat(MAX_END_LINE + 1)],
      ["🦔".repeat(MAX_END_LINE + 1)],
      "a line",
    ];
    for (const value of bad) {
      for (const member of ["next", "notes", "blockers"]) {
        for (const frame of [ended({ [member]: value }), detail({ [member]: value })]) {
          expect(() => encodeServerFrame(frame, TASK_END_MINOR), JSON.stringify(value)).toThrow();
        }
      }
    }
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...ended({ next: ["a\nb"] }) })).ok).toBe(false);
  });

  it("holds 300 code points, counted as code points, and five lines", () => {
    const lines = ["🦔".repeat(MAX_END_LINE), "b", "c", "d", "e"];
    expect(lines).toHaveLength(MAX_END_ITEMS);
    const frame = ended({ notes: lines });
    expect(decodeServerFrame(encodeServerFrame(frame, TASK_END_MINOR))).toEqual({ ok: true, frame });
  });

  it("is left out for a connection below 272 and kept for one at it", () => {
    expect(forMinor(ended(), TASK_END_MINOR - 1)).toEqual(ended({}));
    expect(forMinor(detail(), TASK_END_MINOR - 1)).toEqual(detail({}));
    expect(forMinor(ended(), TASK_END_MINOR)).toEqual(ended());
    expect(JSON.parse(encodeServerFrame(ended(), TASK_END_MINOR - 1))).not.toHaveProperty("next");
    expect(JSON.parse(encodeServerFrame(detail(), TASK_END_MINOR - 1))).not.toHaveProperty("blockers");
    // a frame that never held them is as it was
    const bare = ended({});
    expect(forMinor(bare, TASK_END_MINOR - 1)).toBe(bare);
  });

  it("is handed on by the session as the run ends, and an end without them hands none", () => {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    chat.connected();
    for (const frame of [
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
      { type: "run_start", runId: "run-1", title: "Flights", at: AT },
    ] as ServerFrame[]) {
      chat.received(encodeServerFrame(frame));
    }
    const end = chat.received(encodeServerFrame(ended()));
    expect(end.events).toEqual([{ kind: "run_end", run: expect.objectContaining({ runId: "run-1" }), outcome: "done", at: AT, ...kept }]);
    chat.received(encodeServerFrame({ type: "run_start", runId: "run-2", title: "Hotels", at: AT } as ServerFrame));
    const bare = chat.received(encodeServerFrame({ type: "run_end", runId: "run-2", outcome: "done", at: AT }));
    expect(bare.events).toEqual([{ kind: "run_end", run: expect.objectContaining({ runId: "run-2" }), outcome: "done", at: AT }]);
  });
});

describe("keptTaskEnd", () => {
  it("lays a value flat on one line, drops blanks and repeats (any case), and keeps a list only if something is left", () => {
    expect(keptTaskEnd({ next: ["  Book \n the\t flight  ", "", "   ", "book the FLIGHT", "Pay"], notes: [" ", ""], blockers: undefined })).toEqual({
      next: ["Book the flight", "Pay"],
    });
    expect(keptTaskEnd({})).toEqual({});
    expect(keptTaskEnd(undefined)).toEqual({});
  });

  it("turns control, format and separator characters into one space", () => {
    expect(keptEndLines(["a\u202eb\u200bc\u2028d\u0007e"])).toEqual(["a b c d e"]);
  });

  it("drops what would not validate: a line over 300 code points, a lone surrogate, a non-string, and lists past five", () => {
    expect(keptEndLines(["x".repeat(MAX_END_LINE + 1), "fine", "bad \ud800", 7, null, { a: 1 }])).toEqual(["fine"]);
    expect(keptEndLines(["1", "2", "3", "4", "5", "6", "7"])).toEqual(["1", "2", "3", "4", "5"]);
    expect(keptEndLines("not a list")).toEqual([]);
    expect(keptTaskEnd({ next: "a line", notes: { 0: "x" } })).toEqual({});
  });

  it("makes lists the schema takes whatever it was given", () => {
    const wild = ["  A  ", "a", "b\nc", "\u202e", "z".repeat(900), "🦔 ".repeat(200), "ok", "ok too", "and one more", "and another"];
    const made = keptTaskEnd({ next: wild, notes: wild.slice().reverse(), blockers: wild.slice(3) });
    expect(Object.keys(made).length).toBeGreaterThan(0);
    expect(() => encodeServerFrame(ended(made), TASK_END_MINOR)).not.toThrow();
    expect(() => encodeServerFrame(detail(made), TASK_END_MINOR)).not.toThrow();
  });
});
