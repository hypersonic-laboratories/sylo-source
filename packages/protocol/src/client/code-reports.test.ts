// A host's numbered coding reports and the `result` that ends a run (client protocol, rules 882 to 884): the members and their pairings, and the
// connections below minor 91, which never defined them.
import { describe, expect, it } from "vitest";
import { CODE_COMMAND_MINOR, CODE_REPORT_MINOR, MAX_CODE_COMMAND, MAX_CODE_RESULT_TEXT, MAX_CODE_SEQ } from "./code-reports.ts";
import { decodeHostFrame, encodeHostFrame, receiveClientFrame } from "./codec.ts";
import { CODEC_MINOR, frameMinor, type HostFrame, hostCodeFrameSchema, PROTOCOL_MINOR } from "./frames.ts";
import { SESSION_MINOR } from "./session.ts";

// biome-ignore lint/security/noSecrets: a run id of 16 hex digits, which only looks random.
const RUN = "r0123456789abcdef";
const SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
const REQUEST = "AAAAAAAAAAAAAAAAAAAAAA";
const HASH = "a".repeat(64);

const state = { type: "host_code", run: RUN, event: "state", state: "waiting", cursor: 3, seq: 4 } as const;
const result = { type: "host_code", run: RUN, event: "result", seq: 9, cursor: 14, exit: 0, text: "Done: the build passes." } as const;
const request = {
  type: "host_code",
  run: RUN,
  event: "request",
  request: REQUEST,
  tool: "Bash",
  input: "npm test",
  hash: HASH,
  waitMs: 60_000,
  seq: 5,
} as const;
const settled = { type: "host_code", run: RUN, event: "settled", request: REQUEST, answer: "allow", seq: 6 } as const;
const accepts = (frame: unknown) => hostCodeFrameSchema.safeParse(frame).success;
const wire = (frame: unknown) => JSON.stringify({ v: 1, ...(frame as object) });

describe("the minor of the numbered reports", () => {
  it("is 91, with the protocol and the session at it and the codec reading and writing as far", () => {
    expect(CODE_REPORT_MINOR).toBe(91);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(CODE_REPORT_MINOR);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(PROTOCOL_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(CODE_REPORT_MINOR);
  });
});

describe("seq on a report (rule 882)", () => {
  it("is on any report of a run or a session, 1 to 2147483647", () => {
    for (const frame of [state, request, settled, result, { type: "host_code", session: SESSION, event: "state", state: "needs_computer", seq: 1 }]) {
      expect(accepts(frame), JSON.stringify(frame).slice(0, 60)).toBe(true);
      expect(decodeHostFrame(encodeHostFrame(frame as HostFrame))).toEqual({ ok: true, frame });
    }
    expect(accepts({ ...state, seq: MAX_CODE_SEQ })).toBe(true);
  });

  it("is absent as it always was", () => {
    const { seq: _, ...plain } = state;
    expect(accepts(plain)).toBe(true);
  });

  it("is refused at 0, over 2147483647, fractional, negative or not a number", () => {
    for (const seq of [0, MAX_CODE_SEQ + 1, 1.5, -1, "4", null]) {
      expect(accepts({ ...state, seq }), String(seq)).toBe(false);
    }
  });
});

describe("the event result (rule 883)", () => {
  it("is a run's, with its last line, and its exit and last words when there are some", () => {
    expect(accepts(result)).toBe(true);
    const { text: _text, ...noText } = result;
    expect(accepts(noText)).toBe(true);
    const { exit: _exit, ...noExit } = result;
    expect(accepts(noExit)).toBe(true);
    expect(accepts({ type: "host_code", run: RUN, event: "result", seq: 2, cursor: 0 })).toBe(true);
    expect(accepts({ ...result, exit: -255 })).toBe(true);
    expect(accepts({ ...result, exit: 255 })).toBe(true);
  });

  it("is refused for a session, without a cursor, with an exit out of range, or with a question's or a state's members", () => {
    const { cursor: _, ...noCursor } = result;
    expect(accepts({ ...result, run: undefined, session: SESSION })).toBe(false);
    expect(accepts(noCursor)).toBe(false);
    expect(accepts({ ...result, exit: 256 })).toBe(false);
    expect(accepts({ ...result, exit: -256 })).toBe(false);
    for (const extra of [
      { request: REQUEST },
      { tool: "Bash" },
      { input: "npm test" },
      { hash: HASH },
      { waitMs: 60_000 },
      { answer: "allow" },
      { state: "ended" },
    ]) {
      expect(accepts({ ...result, ...extra }), JSON.stringify(extra)).toBe(false);
    }
  });

  it("keeps its last words to 1 to 8000 characters, with a line feed and a tab but no other control character", () => {
    expect(accepts({ ...result, text: "a".repeat(MAX_CODE_RESULT_TEXT) })).toBe(true);
    expect(accepts({ ...result, text: "a".repeat(MAX_CODE_RESULT_TEXT + 1) })).toBe(false);
    expect(accepts({ ...result, text: "\u{1F600}".repeat(4000) })).toBe(true);
    // The codec counts code points, as the spec does (rule 5), so the host's cut at 8000 UTF-16 units always fits.
    expect(accepts({ ...result, text: "\u{1F600}".repeat(MAX_CODE_RESULT_TEXT) })).toBe(true);
    expect(accepts({ ...result, text: "\u{1F600}".repeat(MAX_CODE_RESULT_TEXT + 1) })).toBe(false);
    expect(accepts({ ...result, text: "" })).toBe(false);
    expect(accepts({ ...result, text: "one\n\ttwo" })).toBe(true);
    expect(accepts({ ...result, text: "bell\u0007" })).toBe(false);
    expect(accepts({ ...result, text: "lone \ud800" })).toBe(false);
  });

  it("is the only report that carries text, and exit stays with a state ended alone otherwise", () => {
    expect(accepts({ ...state, text: "x" })).toBe(false);
    expect(accepts({ ...settled, text: "x" })).toBe(false);
    expect(accepts({ ...request, text: "x" })).toBe(false);
    expect(accepts({ type: "host_code", run: RUN, event: "state", state: "ended", exit: 0, cursor: 40, seq: 8 })).toBe(true);
    expect(accepts({ ...state, exit: 0 })).toBe(false);
  });
});

describe("a connection below minor 91 (rule 884)", () => {
  const take = (frame: unknown, minor: number) => receiveClientFrame("open", wire(frame), { role: "host", minor });

  it("is refused a report with seq or a result, as a frame it never defined", () => {
    for (const frame of [state, request, settled, result]) {
      expect(take(frame, CODE_REPORT_MINOR - 1), JSON.stringify(frame).slice(0, 60)).toMatchObject({ ok: false, code: "invalid_frame" });
      expect(take(frame, CODE_REPORT_MINOR), JSON.stringify(frame).slice(0, 60)).toMatchObject({ ok: true });
    }
    const { text: _, exit: _e, seq: _s, ...bare } = result;
    expect(take(bare, CODE_REPORT_MINOR - 1)).toMatchObject({ ok: false, code: "invalid_frame" });
  });

  it("takes a report without them as it always did, from minor 85", () => {
    const { seq: _, ...plain } = state;
    expect(take(plain, 85)).toMatchObject({ ok: true });
    expect(take(plain, CODE_REPORT_MINOR - 1)).toMatchObject({ ok: true });
    expect(take(plain, 84)).toMatchObject({ ok: false, code: "unknown_frame" });
  });

  it("needs minor 91 of the frame, by the member and not the type", () => {
    const { seq: _, ...plain } = state;
    expect(frameMinor(plain)).toBe(85);
    expect(frameMinor(state)).toBe(CODE_REPORT_MINOR);
    expect(frameMinor(result)).toBe(CODE_REPORT_MINOR);
  });
});

describe("a coding run's command lines (rules 1036 and 1037, minor 210)", () => {
  const Call = "BBBBBBBBBBBBBBBBBBBBBB";
  const command = { type: "host_code", run: RUN, event: "command", call: Call, command: "tasks list --open", seq: 10 } as const;
  const over = { type: "host_code", run: RUN, event: "command_over", call: Call, seq: 11 } as const;
  const take = (frame: unknown, minor: number) => receiveClientFrame("open", wire(frame), { role: "host", minor });

  it("is minor 210, with the protocol and the session at it and the codec reading and writing as far", () => {
    expect(CODE_COMMAND_MINOR).toBe(210);
    expect(MAX_CODE_COMMAND).toBe(4000);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(CODE_COMMAND_MINOR);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(PROTOCOL_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(CODE_COMMAND_MINOR);
  });

  it("names the call and, for the first, the line: a command has both, its end the call alone", () => {
    expect(accepts(command)).toBe(true);
    expect(accepts(over)).toBe(true);
    const { command: _, ...noLine } = command;
    const { call: _c, ...noCall } = command;
    expect(accepts(noLine)).toBe(false);
    expect(accepts(noCall)).toBe(false);
    expect(accepts({ ...over, command: "x" })).toBe(false);
    expect(accepts({ ...over, call: undefined })).toBe(false);
  });

  it("is a run's or a session's, and carries no question's, answer's or state's members", () => {
    const { run: _run, ...noRun } = command;
    expect(accepts({ ...noRun, session: SESSION })).toBe(true);
    for (const extra of [{ request: REQUEST }, { answer: "allow" }, { state: "working" }, { cursor: 1 }, { exit: 0 }, { tool: "Bash" }, { text: "x" }]) {
      expect(accepts({ ...command, ...extra }), JSON.stringify(extra)).toBe(false);
      expect(accepts({ ...over, ...extra }), JSON.stringify(extra)).toBe(false);
    }
    expect(accepts({ ...state, call: Call })).toBe(false);
    expect(accepts({ ...request, command: "x" })).toBe(false);
  });

  it("keeps the line to 1 to 4000 characters, with a line feed and a tab but no other control character", () => {
    expect(accepts({ ...command, command: "x".repeat(MAX_CODE_COMMAND) })).toBe(true);
    expect(accepts({ ...command, command: "x".repeat(MAX_CODE_COMMAND + 1) })).toBe(false);
    expect(accepts({ ...command, command: "" })).toBe(false);
    expect(accepts({ ...command, command: "a\n\tb" })).toBe(true);
    expect(accepts({ ...command, command: "a\u0007b" })).toBe(false);
    expect(accepts({ ...command, call: "short" })).toBe(false);
  });

  it("is refused a connection below minor 210, as a frame it never defined, and taken from 210", () => {
    for (const frame of [command, over]) {
      expect(take(frame, CODE_COMMAND_MINOR - 1), JSON.stringify(frame).slice(0, 60)).toMatchObject({ ok: false, code: "invalid_frame" });
      expect(take(frame, CODE_COMMAND_MINOR), JSON.stringify(frame).slice(0, 60)).toMatchObject({ ok: true });
      expect(frameMinor(frame)).toBe(CODE_COMMAND_MINOR);
    }
  });

  it("goes over the wire as it was written", () => {
    for (const frame of [command, over]) {
      const decoded = decodeHostFrame(encodeHostFrame(frame as HostFrame));
      expect(decoded).toEqual({ ok: true, frame });
    }
  });
});
