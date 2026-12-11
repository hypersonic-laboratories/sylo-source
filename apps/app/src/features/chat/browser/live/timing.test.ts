import { isFieldName, isFieldValue } from "@sylo/diagnostics/fields";
import { describe, expect, it } from "vitest";

import { driveFields, timingFields } from "./timing";

describe("what a view's timing says to the log", () => {
  it("is numbers, a flag and fixed codes, each a field the log keeps", () => {
    const fields = timingFields({ outcome: "frame", offerMs: 40, socketMs: 100, liveMs: 1200, frameMs: 1800, reopens: 1, sealed: false });
    expect(fields).toEqual({ outcome: "frame", offer_ms: 40, socket_ms: 100, live_ms: 1200, frame_ms: 1800, reopens: 1, sealed: false });
    for (const [name, value] of Object.entries(fields)) {
      expect(isFieldName(name)).toBe(true);
      expect(isFieldValue(value)).toBe(true);
    }
  });

  it("leaves out a step that never came, and carries the code of a refusal", () => {
    expect(timingFields({ outcome: "refused", reopens: 0, sealed: false, code: "device_required" })).toEqual({
      outcome: "refused",
      reopens: 0,
      sealed: false,
      code: "device_required",
    });
    expect(Object.keys(timingFields({ outcome: "left", offerMs: 5, reopens: 0, sealed: true }))).toEqual(["outcome", "offer_ms", "reopens", "sealed"]);
  });
});

describe("what a driven view says to the log", () => {
  it("is flags, counts and a phase code, each a field the log keeps, and leaves out frames the stream cannot count", () => {
    const base = { host: true, wants: true, held: false, phase: "live", channel: true, sealed: false, ms: 10_000, inputs: 4, dropped: 1 } as const;
    expect(driveFields({ ...base, frames: 300, framesNew: 150 })).toEqual({
      host: true,
      wants: true,
      held: false,
      phase: "live",
      channel: true,
      sealed: false,
      ms: 10_000,
      frames: 300,
      frames_new: 150,
      inputs: 4,
      dropped: 1,
    });
    expect(Object.keys(driveFields(base))).not.toContain("frames");
    // what neko says of its own session, and the inputs since the last report: a view that says it has control and has none shows here
    expect(driveFields({ ...base, nekoHost: false, inputsNew: 3, droppedNew: 3 })).toMatchObject({ neko_host: false, inputs_new: 3, dropped_new: 3 });
    expect(Object.keys(driveFields(base))).not.toContain("neko_host");
    for (const [name, value] of Object.entries(driveFields({ ...base, frames: 1, framesNew: 1, nekoHost: true, inputsNew: 1, droppedNew: 0 }))) {
      expect(isFieldName(name)).toBe(true);
      expect(isFieldValue(value)).toBe(true);
    }
  });
});
