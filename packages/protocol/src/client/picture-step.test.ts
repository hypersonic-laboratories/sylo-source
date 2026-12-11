// A turn's step that makes a picture (rule 58): one fixed label for each shape, which a client reads to hold the picture's place while it is made.
import { describe, expect, it } from "vitest";
import { PICTURE_STEP_LABELS, pictureStepShape, stepFrameSchema } from "./frames.ts";

describe("a picture's step", () => {
  it("is an `other` step with one of the three labels, each a step frame the client takes", () => {
    for (const shape of ["square", "wide", "tall"] as const) {
      const label = PICTURE_STEP_LABELS[shape];
      expect(pictureStepShape({ kind: "other", label })).toBe(shape);
      expect(stepFrameSchema.safeParse({ type: "step", stepId: "s1", state: "running", kind: "other", label }).success).toBe(true);
    }
  });

  it("is no other step: another kind, or words that only look like it", () => {
    expect(pictureStepShape({ kind: "search", label: "Making a picture" })).toBeUndefined();
    expect(pictureStepShape({ kind: "other", label: "Making a picture of a horse" })).toBeUndefined();
    expect(pictureStepShape({ kind: "other", label: "making a picture" })).toBeUndefined();
    expect(pictureStepShape({ kind: "other", label: "Checking the weather" })).toBeUndefined();
  });
});
