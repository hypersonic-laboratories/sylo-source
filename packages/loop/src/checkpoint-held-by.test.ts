// The screen that holds a browser task (capability `screen_holds`) rides the hold in the run's checkpoint, so a restart keeps it; it is kept only with the hold and only in its shape.
import { describe, expect, test } from "vitest";
import { decodeRunCheckpoint, encodeRunCheckpoint, type RunCheckpoint } from "./checkpoint.ts";

const BASE: RunCheckpoint = { runId: "run-1", brief: "Book a table.", startedAt: 1, stalls: 0 };
const SCREEN = "1".repeat(22);
const bytes = (value: object): Uint8Array => new TextEncoder().encode(JSON.stringify({ v: 1, ...BASE, ...value }));

describe("a run checkpoint's heldBy", () => {
  test("is read back with the hold it was written with", () => {
    expect(decodeRunCheckpoint(encodeRunCheckpoint({ ...BASE, control: true, heldBy: SCREEN }))).toEqual({ ...BASE, control: true, heldBy: SCREEN });
    expect(decodeRunCheckpoint(encodeRunCheckpoint({ ...BASE, control: true, handedOver: true, heldBy: SCREEN }))).toMatchObject({
      handedOver: true,
      heldBy: SCREEN,
    });
  });

  test("is dropped with no hold, and when it is not a screen id", () => {
    expect(decodeRunCheckpoint(bytes({ heldBy: SCREEN }))).toEqual(BASE);
    for (const heldBy of ["", "short", `${SCREEN}x`, `${"A".repeat(21)} `, 7, null, ["x"]]) {
      expect(decodeRunCheckpoint(bytes({ control: true, heldBy })), JSON.stringify(heldBy)).toEqual({ ...BASE, control: true });
    }
  });
});
