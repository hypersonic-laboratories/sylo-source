// Capability `task_record`: an ended task's `run_detail` carries what it took, as six counts and nothing else. Only on a connection that speaks it; a frame
// with anything else in `record` is refused whole.
import { describe, expect, it } from "vitest";
import { CAPS } from "./caps.ts";
import { CAP_LOWERINGS, forCaps, PROTOCOL_MINOR, type ServerFrame, serverFrameSchema, taskRecordSchema } from "./frames.ts";

const AT = Date.UTC(2026, 10, 10, 12, 0, 0);
const record = { calls: 52, steps: 65, input: 120_000, cached: 1_900_000, output: 31_000, sparks: 38_000_000 };
const detail = (extra: object = {}): ServerFrame =>
  ({
    type: "run_detail",
    opId: "op-1",
    runId: "run-1",
    title: "Invite",
    steps: [],
    outcome: "done",
    startedAt: AT,
    endedAt: AT + 720_000,
    ...extra,
  }) as ServerFrame;
const Speaks = { minor: PROTOCOL_MINOR, caps: new Set(["task_record"]) };

describe("task_record: the wire", () => {
  it("is a named capability with a lowering, and no minor", () => {
    expect(CAPS.task_record).not.toHaveProperty("minor");
    expect(CAP_LOWERINGS.some(([cap]) => cap === "task_record")).toBe(true);
  });

  it("takes six whole counts, and nothing else", () => {
    expect(taskRecordSchema.safeParse(record).success).toBe(true);
    expect(serverFrameSchema.safeParse(detail({ record })).success).toBe(true);
    expect(serverFrameSchema.safeParse(detail({ record: { ...record, model: "vendor/model" } })).success).toBe(false);
    for (const bad of [
      { ...record, calls: 0 },
      { ...record, steps: 401 },
      { ...record, output: -1 },
      { ...record, input: 1.5 },
      { ...record, sparks: "9" },
      { ...record, title: "Invite" },
      { ...record, model: "vendor/model" },
      { calls: 1, steps: 0, input: 0, cached: 0, output: 0 },
    ]) {
      expect(taskRecordSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("is lowered away for a connection that did not say it, and kept for one that did", () => {
    const sent = detail({ record });
    expect(forCaps(sent, new Set())).toEqual(detail());
    expect(forCaps(sent, Speaks.caps)).toEqual(sent);
    expect(forCaps(detail(), new Set())).toEqual(detail());
  });
});
