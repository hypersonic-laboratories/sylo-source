// What a finished task took, in the words of its page (./record.ts): the one line and the rows behind it, from the record the server made when the task ended.
import { describe, expect, it } from "vitest";
import { readOf } from "../sylo/journal/task-read";
import { countWords, recordLine, recordRows } from "./record";
import { taskFromDetail } from "./task";

const RECORD = { calls: 52, steps: 65, input: 120_000, cached: 1_900_000, output: 31_000, sparks: 38_000_000 } as const;
const done = { startedAt: 1_000_000, endedAt: 1_000_000 + 720_000, record: RECORD };

describe("what a finished task took", () => {
  it("says the time, the steps and the cost in one line", () => {
    expect(recordLine(done)).toBe("12 min · 65 steps · 38M Sparks");
    expect(recordLine({ ...done, record: { ...RECORD, steps: 1 } })).toBe("12 min · 1 step · 38M Sparks");
  });

  it("leaves out what the record does not have: no steps, no cost, a task without an end", () => {
    expect(recordLine({ ...done, record: { ...RECORD, steps: 0, sparks: 0 } })).toBe("12 min");
    const { endedAt: _, ...going } = done;
    expect(recordLine(going)).toBe("65 steps · 38M Sparks");
  });

  it("has nothing for a task without a record", () => {
    const { record: _, ...none } = done;
    expect(recordLine(none)).toBeUndefined();
    expect(recordRows(none)).toEqual([]);
  });

  it("lists the rows: time, steps, model calls, what was read and written, and the cost", () => {
    expect(recordRows(done)).toEqual([
      { label: "Time", value: "12 min" },
      { label: "Steps", value: "65" },
      { label: "Model calls", value: "52" },
      { label: "Read", value: "2M tokens, 1.9M reused" },
      { label: "Written", value: "31K tokens" },
      { label: "Cost", value: "38M Sparks" },
    ]);
    expect(recordRows({ ...done, record: { ...RECORD, cached: 0, sparks: 0 } }).map((row) => row.value)).toEqual([
      "12 min",
      "65",
      "52",
      "120K tokens",
      "31K tokens",
      "None",
    ]);
  });

  it("says counts as a person reads them", () => {
    expect([0, 999, 1000, 31_400, 999_500, 1_900_000, 12_345_678, 2_500_000_000].map(countWords)).toEqual([
      "0",
      "999",
      "1K",
      "31K",
      "1M",
      "1.9M",
      "12M",
      "2.5B",
    ]);
  });

  it("uses none of the words the app never says of itself, and no em dash", () => {
    const words = [recordLine(done), ...recordRows(done).flatMap((row) => [row.label, row.value])].join(" ");
    expect(words).not.toMatch(/\b(?:agents?|assistants?|bots?|workers?)\b/i);
    expect(words).not.toContain("—");
  });

  it("reaches the page of a task this device heard end, from the journal's read of it", () => {
    const base = { runId: "r1", title: "Invite", steps: [], outcome: "done" as const, startedAt: 1_000_000, endedAt: 1_720_000 };
    const heard = taskFromDetail(base);
    expect(heard.record).toBeUndefined();
    const read = readOf({ ...heard, live: false }, { kind: "ready", task: taskFromDetail({ ...base, record: RECORD }) });
    expect(read.kind === "ready" ? recordLine(read.task) : undefined).toBe("12 min · 65 steps · 38M Sparks");
    // a journal read without one never makes one up, and a task read without one has no line
    const none = readOf({ ...heard, live: false }, { kind: "ready", task: heard });
    expect(none.kind === "ready" ? recordLine(none.task) : "x").toBeUndefined();
  });
});
