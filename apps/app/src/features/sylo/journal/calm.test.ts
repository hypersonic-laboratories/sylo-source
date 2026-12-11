// What the Journal says when a read comes to nothing: a line for every reason, in the first person, no code and no blame.
import { describe, expect, it } from "vitest";

import { listCalm, partCalm, runCalm } from "./calm";
import { stepsInOrder } from "./runView";
import type { JournalWhy } from "./types";

const WHYS: JournalWhy[] = ["offline", "locked", "busy", "unknown", "unavailable", "unsupported"];

describe("a calm line for every reason", () => {
  it("has words for the list, a part of it and a run, none of them a code or a plea", () => {
    for (const why of WHYS) {
      for (const calm of [listCalm(why), runCalm(why)]) {
        expect(calm.title.length, why).toBeGreaterThan(0);
        expect(calm.line.length, why).toBeGreaterThan(0);
        expect(`${calm.title} ${calm.line}`, why).not.toMatch(/error|failed|no_keys|unknown|unavailable|sorry|oops|agent|assistant|\bbot\b/i);
      }
      for (const part of ["day", "earlier"] as const) expect(partCalm(why, part), why).toMatch(/\.$/);
    }
  });

  it("offers another try for all but a Sylo older than the journal", () => {
    expect(WHYS.filter((why) => !listCalm(why).again)).toEqual(["unsupported"]);
    expect(WHYS.filter((why) => !runCalm(why).again)).toEqual(["unknown", "unsupported"]);
  });

  it("says a sealed Sylo is sealed and an offline phone offline", () => {
    expect(listCalm("locked").title).toBe("My journal is sealed");
    expect(listCalm("offline").title).toBe("You’re offline");
    expect(partCalm("busy", "earlier")).toBe("I’m busy for a moment. Try earlier days again soon.");
  });
});

describe("a run's steps", () => {
  it("come in the order they happened", () => {
    const steps = [
      { id: "b", state: "done", label: "Second", at: 9 },
      { id: "a", state: "done", label: "First", at: 2 },
    ] as const;
    expect(stepsInOrder(steps).map((step) => step.id)).toEqual(["a", "b"]);
  });
});
