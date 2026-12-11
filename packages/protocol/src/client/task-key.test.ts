// Task keys on the wire (rules 1022 to 1027, from `TASK_KEY_MINOR`): `task_key` in its four states and `task_intent`, and that the codec reads every minor the
// frame types name, so a new type can't be added to the table without raising it.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame } from "./codec.ts";
import { CODEC_MINOR, frameMinor, PROTOCOL_MINOR, type ServerFrame, TASK_KEY_MINOR, typeMinors } from "./frames.ts";

/** The highest minor main's clients spoke before task keys (`CODE_COMMAND_MINOR`); a gate renumbered above it never reaches them. */
const MAIN_TOP_MINOR = 210;
const TASK = "B".repeat(22);
const INTENT = "A".repeat(43);

const open: ServerFrame = {
  type: "task_key",
  state: "open",
  requestId: "req-1",
  task: TASK,
  run: "run-1",
  scopes: ["core", "conversation", "connectors"],
  days: 31,
};
const held: ServerFrame = { type: "task_key", state: "held", task: TASK, run: "run-1", until: 1_800_000_000_000 };
const ended: ServerFrame = { type: "task_key", state: "ended", task: TASK, run: "run-1", intent: INTENT };
const closed: ServerFrame = { type: "task_key", state: "closed", requestId: "req-1", code: "declined" };
const taken: ServerFrame = { type: "task_key", state: "closed", requestId: "req-1", code: "taken", intent: INTENT };

describe("task keys on the wire", () => {
  it("raises the minor the clients and the codec speak", () => {
    expect(TASK_KEY_MINOR).toBeGreaterThanOrEqual(222);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(TASK_KEY_MINOR);
    expect(frameMinor(open)).toBe(TASK_KEY_MINOR);
    expect(frameMinor({ type: "task_intent" })).toBe(TASK_KEY_MINOR);
  });

  it("is above the top minor main had when this was written (210), so a client built from main never takes the frames", () => {
    // Clients are built from main at every merge and decode strictly (rule 4): a gate at or below a minor they already speak sends them what they drop.
    expect(TASK_KEY_MINOR).toBeGreaterThan(MAIN_TOP_MINOR);
    expect(frameMinor(open)).toBeGreaterThan(MAIN_TOP_MINOR);
  });

  it.each([open, held, ended, closed, taken])(
    "sends no $state task_key to a connection at main's top minor or any below 222, and one to a connection at 222",
    (frame) => {
      for (const minor of [MAIN_TOP_MINOR, TASK_KEY_MINOR - 1]) {
        expect(() => encodeServerFrame(frame, minor), `minor ${minor}`).toThrow();
      }
      expect(decodeServerFrame(encodeServerFrame(frame, TASK_KEY_MINOR))).toEqual({ ok: true, frame });
    },
  );

  it("reads every minor the frame types name, so the next new frame cannot miss CODEC_MINOR", () => {
    for (const [type, minor] of typeMinors) {
      expect(minor, type).toBeLessThanOrEqual(CODEC_MINOR);
    }
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(PROTOCOL_MINOR);
  });

  it.each([open, held, ended, closed, taken])("round-trips a $state task_key at its minor", (frame) => {
    expect(decodeServerFrame(encodeServerFrame(frame, TASK_KEY_MINOR))).toEqual({ ok: true, frame });
  });

  it("round-trips a task_intent", () => {
    const frame = { type: "task_intent", requestId: "req-1", intent: "QUJD" } as const;
    expect(decodeClientFrame(encodeClientFrame(frame))).toEqual({ ok: true, frame });
  });

  it.each([
    ["open without scopes", { ...open, scopes: undefined }],
    ["open without days", { ...open, days: undefined }],
    ["open with 32 days", { ...open, days: 32 }],
    ["open that names files", { ...open, scopes: ["core", "conversation", "files"] }],
    ["open without conversation", { ...open, scopes: ["core", "connectors"] }],
    ["open with a repeated scope", { ...open, scopes: ["core", "conversation", "core"] }],
    ["held without until", { ...held, until: undefined }],
    ["held that carries a request", { ...held, requestId: "req-1" }],
    ["ended without the intent", { ...ended, intent: undefined }],
    ["ended with a short intent id", { ...ended, intent: "AAAA" }],
    ["closed without a code", { ...closed, code: undefined }],
    ["closed that names a task", { ...closed, task: TASK }],
    ["taken without the intent it kept", { ...taken, intent: undefined }],
    ["a close other than taken that names an intent", { ...closed, intent: INTENT }],
    ["a task id of the wrong length", { ...open, task: "short" }],
  ])("refuses %s", (_name, frame) => {
    const wire = JSON.stringify({ ...frame, v: undefined });
    expect(() => encodeServerFrame(JSON.parse(wire) as ServerFrame, TASK_KEY_MINOR)).toThrow();
  });
});
