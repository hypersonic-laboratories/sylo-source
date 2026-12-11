import { PICTURE_STEP_LABELS } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { StepView } from "../../../../core/chat/thread";
import { isMakingId, makesPicture, makingId, makingPictures, makingShare, SHAPE_SIZES } from "./picture-making";

const step = (stepId: string, state: StepView["state"], label: string, kind: StepView["kind"] = "other"): StepView => ({
  stepId,
  state,
  kind,
  label,
  startedAt: 1000,
});

describe("makingShare", () => {
  it("climbs with the time taken and slows as it nears the end, never past 95 until the picture is made", () => {
    expect(makingShare(0, false)).toBe(0);
    expect(makingShare(-500, false)).toBe(0);
    const at = [2000, 6000, 12_000, 25_000, 40_000, 90_000, 600_000].map((ms) => makingShare(ms, false));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(makingShare(12_000, false)).toBe(63);
    expect(makingShare(25_000, false)).toBe(87);
    expect(makingShare(90_000, false)).toBe(95);
    expect(makingShare(600_000, false)).toBe(95);
    expect(at.every((n) => Number.isInteger(n))).toBe(true);
  });

  it("is 100 once the maker has finished, however soon", () => {
    expect(makingShare(0, true)).toBe(100);
    expect(makingShare(3000, true)).toBe(100);
  });
});

describe("makingPictures", () => {
  it("is one place for each picture step running or done, in its shape, oldest first", () => {
    const places = makingPictures([
      step("a", "running", PICTURE_STEP_LABELS.square),
      step("b", "done", "Reading example.com", "read"),
      step("c", "done", PICTURE_STEP_LABELS.tall),
      step("d", "failed", PICTURE_STEP_LABELS.wide),
    ]);
    expect(places).toEqual([
      { artifact: { id: makingId("a"), kind: "picture", title: "", ...SHAPE_SIZES.square, state: "making" }, at: 1000 },
      { artifact: { id: makingId("c"), kind: "picture", title: "", ...SHAPE_SIZES.tall, state: "making", made: true }, at: 1000 },
    ]);
  });

  it("names its place with an id no picture of the library has", () => {
    expect(isMakingId(makingId("st-1"))).toBe(true);
    expect(isMakingId("k3J9x0Qm1uV2aB7cD4eF5g")).toBe(false);
    expect(makingId("st-1")).not.toMatch(/^[A-Za-z0-9_-]{22}$/u);
  });

  it("holds no place for a model's own words that only say it is making a picture", () => {
    expect(makingPictures([step("a", "running", "Making a picture of a horse"), step("b", "running", "I'll make a picture.")])).toEqual([]);
  });

  it("reads a run's steps too (rule 280: the start is `at`, the kind may be absent), and the running ones alone when asked", () => {
    const run = [
      { stepId: "r", state: "running", label: PICTURE_STEP_LABELS.square, at: 7000, kind: "other" },
      { stepId: "d", state: "done", label: PICTURE_STEP_LABELS.tall, at: 3000, kind: "other" },
      { stepId: "k", state: "running", label: PICTURE_STEP_LABELS.square, at: 9000 },
    ];
    expect(makingPictures(run).map((p) => [p.artifact.id, p.at])).toEqual([
      [makingId("r"), 7000],
      [makingId("d"), 3000],
    ]);
    expect(makingPictures(run, true).map((p) => p.artifact.id)).toEqual([makingId("r")]);
    expect(makesPicture(run)).toBe(true);
    expect(makesPicture([step("f", "failed", PICTURE_STEP_LABELS.wide), step("w", "running", "Reading example.com", "read")])).toBe(false);
  });
});
