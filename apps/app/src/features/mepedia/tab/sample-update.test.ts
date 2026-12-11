import { describe, expect, it } from "vitest";

import { SAMPLE_HOLD, SAMPLE_PLAN, sampleJobAt } from "./sample-update";

const scope = { pages: 3, facts: 12 };
const RUN = SAMPLE_PLAN.reading + SAMPLE_PLAN.planning + SAMPLE_PLAN.writing;

describe("the sample world's update", () => {
  it("reads, plans and writes in turn, each step further than the last", () => {
    expect(sampleJobAt(0, scope).job?.phase).toBe("reading");
    expect(sampleJobAt(SAMPLE_PLAN.reading + 1, scope).job?.phase).toBe("planning");
    expect(sampleJobAt(SAMPLE_PLAN.reading + SAMPLE_PLAN.planning + 1, scope).job?.phase).toBe("writing");
    for (const t of [0, 700, 2000, 3000, 4000]) {
      const j = sampleJobAt(t, scope).job;
      expect(j?.progress).toBeGreaterThanOrEqual(0);
      expect(j?.progress).toBeLessThanOrEqual(1);
    }
  });
  it("writes what it was to only once it is done, then says what it did, then goes", () => {
    expect(sampleJobAt(RUN - 1, scope).written).toBe(false);
    const done = sampleJobAt(RUN, scope);
    expect(done.written).toBe(true);
    expect(done.job).toMatchObject({ phase: "done", detail: "Updated 3 pages from 12 facts" });
    expect(sampleJobAt(RUN + SAMPLE_HOLD, scope).job).toBeNull();
  });
  it("says one page and one fact in the singular", () => {
    expect(sampleJobAt(RUN, { pages: 1, facts: 1 }).job?.detail).toBe("Updated 1 page from 1 fact");
  });
});
