// What a task kept for the person at its end (client protocol, rule 634) rides its sealed checkpoint, so a restart keeps it; a damaged one is dropped, never the checkpoint.
import { describe, expect, test } from "vitest";
import { decodeRunCheckpoint, encodeRunCheckpoint, type RunCheckpoint } from "./checkpoint.ts";

const BASE: RunCheckpoint = { runId: "run-1", brief: "Find flights.", startedAt: 1, stalls: 0 };
const bytes = (value: object): Uint8Array => new TextEncoder().encode(JSON.stringify({ v: 1, ...BASE, ...value }));
const KEPT = { next: ["Book the 9:40 flight"], notes: ["The fare leaves out a bag"], blockers: ["The site asked for a login"] };

describe("a run checkpoint's finish", () => {
  test("is read back as it was kept", () => {
    expect(decodeRunCheckpoint(encodeRunCheckpoint({ ...BASE, finish: KEPT }))).toEqual({ ...BASE, finish: KEPT });
    expect(decodeRunCheckpoint(encodeRunCheckpoint({ ...BASE, finish: { notes: ["One"] } }))?.finish).toEqual({ notes: ["One"] });
  });

  test("is absent for a checkpoint that kept none, or kept only what would not validate", () => {
    expect(decodeRunCheckpoint(encodeRunCheckpoint(BASE))).toEqual(BASE);
    for (const finish of [{}, { next: [] }, { next: [""] }, { next: "Book it" }, "next", 7, null, [], { other: ["x"] }]) {
      expect(decodeRunCheckpoint(bytes({ finish })), JSON.stringify(finish)).toEqual(BASE);
    }
  });

  test("is made of lines that validate, whatever was written: laid flat, none twice, at most five, none over 300 code points", () => {
    const read = decodeRunCheckpoint(bytes({ finish: { next: ["  A \n b ", "a b", "x".repeat(301), 4, "c", "d", "e", "f", "g"] } }));
    expect(read?.finish).toEqual({ next: ["A b", "c", "d", "e", "f"] });
  });
});
