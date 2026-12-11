// A task started beside the watch's open routine card keeps that as a flag in its checkpoint, so a restart can still take the card back for a met target.
import { describe, expect, test } from "vitest";
import { decodeCheckpoint, decodeRunCheckpoint, encodeRunCheckpoint, type RunCheckpoint, type TurnCheckpoint } from "./checkpoint.ts";

const BASE: RunCheckpoint = { runId: "run-1", brief: "Look at the price.", startedAt: 1, stalls: 0 };

describe("a run checkpoint's watchCard", () => {
  test("is read back, and absent when it was never set", () => {
    expect(decodeRunCheckpoint(encodeRunCheckpoint({ ...BASE, watchCard: true }))).toEqual({ ...BASE, watchCard: true });
    expect(decodeRunCheckpoint(encodeRunCheckpoint(BASE))).toEqual(BASE);
  });

  test("a value that is not the flag makes the checkpoint unreadable, never a silent default", () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, ...BASE, watchCard: "yes" }));
    expect(decodeRunCheckpoint(bytes)).toBeUndefined();
  });
});

describe("a checkpoint saved with the watch fields no code reads any more", () => {
  const Turn: TurnCheckpoint = { turnId: "t-1", startedAt: 1, historyTo: 0, input: [1], stalls: 0 };

  test("a run's reserved watch is let go and the rest is read back", () => {
    const watchPending = { text: "tell me when it is under £40", title: "The price", time: "08:30", index: 1, seqs: [3, 4] };
    const read = decodeRunCheckpoint(new TextEncoder().encode(JSON.stringify({ v: 1, ...BASE, watchPending, watchCard: true })));
    expect(read).toEqual({ ...BASE, watchCard: true });
  });

  test("a turn's watch state is let go and the rest is read back", () => {
    for (const watch of ["pending", "open", "yes"]) {
      expect(decodeCheckpoint(new TextEncoder().encode(JSON.stringify({ v: 1, ...Turn, watch })))).toEqual(Turn);
    }
  });
});
