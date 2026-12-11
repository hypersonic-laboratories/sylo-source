// What Remote keeps of the person's words: the 20 newest runs, but never a run that still holds queued or in-doubt words, and a sign-out empties them all.
import { describe, expect, it } from "vitest";

import { closeCache } from "@/core/cache/cache";
import type { Sent } from "./model";
import { queued } from "./send-row";
import { bounded, KEEP_RUNS, type RunWords, useWords } from "./words";

const row = (id: string, kind: "queued" | "unknown" | "delivered"): Sent => ({
  id,
  text: id,
  after: 0,
  to: { host: "h1" },
  state: kind === "queued" ? queued(`k${id}`, 1) : kind === "unknown" ? { kind: "unknown", key: `k${id}`, at: 1 } : { kind: "delivered" },
});
const run = (at: number, sent: readonly Sent[] = []): RunWords => ({ host: "h1", first: undefined, sent, markers: [], at });

describe("the runs Remote keeps words for", () => {
  it("keeps the newest twenty and drops the rest", () => {
    const runs = Object.fromEntries(Array.from({ length: KEEP_RUNS + 5 }, (_, i) => [`r${i}`, run(i)]));
    const kept = Object.keys(bounded(runs));
    expect(kept).toHaveLength(KEEP_RUNS);
    expect(kept).not.toContain("r0");
    expect(kept).toContain(`r${KEEP_RUNS + 4}`);
  });

  it("never drops an older run that holds queued or in-doubt words, but drops one whose words are all settled", () => {
    const runs: Record<string, RunWords> = {
      oldQueued: run(0, [row("a", "queued")]),
      oldDoubt: run(1, [row("b", "unknown")]),
      oldDone: run(2, [row("c", "delivered")]),
      ...Object.fromEntries(Array.from({ length: KEEP_RUNS }, (_, i) => [`n${i}`, run(100 + i)])),
    };
    const kept = Object.keys(bounded(runs));
    expect(kept).toContain("oldQueued");
    expect(kept).toContain("oldDoubt");
    expect(kept).not.toContain("oldDone");
  });

  it("is emptied with the cache at sign-out, queued words included", () => {
    useWords.getState().keep("run1", "h1", () => ({ sent: [row("a", "queued")] }));
    expect(useWords.getState().runs.run1?.sent).toHaveLength(1);
    closeCache({ wipe: true });
    expect(useWords.getState().runs).toEqual({});
  });
});
