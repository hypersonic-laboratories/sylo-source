import type { Run } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import { runCard, TAIL_CHARS } from "./run-card.ts";

const step = (n: number, over: object = {}) => ({ stepId: `s${n}`, state: "done", label: `Step ${n}`, at: n, ...over });
const run = (steps: object[]): Run => ({ runId: "r1", title: "T", steps }) as unknown as Run;

describe("the card of a going task", () => {
  it("says what it is doing now, what it touches, and leaves out the person's own words", () => {
    const card = runCard(
      run([
        step(1, { site: "example.com" }),
        step(2, { kind: "steer", label: "the person's own words" }),
        step(3, { site: "docs.example.com" }),
        step(4, { label: "Writing day two" }),
      ]),
      "Lisbon plan",
      "PAGEID",
      false,
    );
    expect(card.progress).toBe("Writing day two");
    expect(card.touches).toEqual(["PAGEID", "example.com", "docs.example.com"]);
    expect(card.page).toBe("Lisbon plan");
    expect(card).not.toHaveProperty("tail");
  });

  it("gives the tail only when asked, the newest steps, bounded", () => {
    const steps = Array.from({ length: 40 }, (_, at) => step(at, { label: "x".repeat(900), detail: "d" }));
    const tail = runCard(run(steps), undefined, undefined, true).tail ?? "";
    expect(tail.length).toBeLessThanOrEqual(TAIL_CHARS);
    expect(tail).toContain("x");
    expect(runCard(run([]), undefined, undefined, true)).toEqual({});
  });
});
