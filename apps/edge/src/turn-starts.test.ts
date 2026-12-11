import { describe, expect, it } from "vitest";
import { TurnStarts } from "./turn-starts.ts";

describe("which tasks a turn started and steered", () => {
  it("keeps the ids of the tasks a turn started and steered, for the start door", () => {
    const starts = new TurnStarts();
    starts.started("t1", "a");
    starts.steered("t1", "b");
    expect([...starts.startedBy("t1")]).toEqual(["a"]);
    expect([...starts.steeredBy("t1")]).toEqual(["b"]);
    expect(starts.steeredBy("t2").size).toBe(0);
  });

  it("forgets the oldest turns past a bound", () => {
    const starts = new TurnStarts();
    for (let turn = 0; turn < 100; turn += 1) {
      starts.started(`t${turn}`, "a");
    }
    expect(starts.startedBy("t0").size).toBe(0);
    expect(starts.startedBy("t99").size).toBe(1);
  });
});
