// The pairing routes' limits (docs/specs/backend-api/v1.md, rules 127 and 130) on their own, without a backend: what a refusal tells a joiner to
// wait, and that waiting it is enough (rule 133: a joiner waits out a `rate_limited` and asks again).
import { describe, expect, test } from "vitest";
import { PairingCounts } from "./limits.ts";

const SOURCE = "203.0.113.7";

describe("a joiner's limit", () => {
  test("a refusal's Retry-After is long enough: the request after waiting it is taken, the refused ones counted too", () => {
    const counts = new PairingCounts({ joinerPerMinute: 150, failedLookupsPerMinute: 10 });
    expect(counts.joiner(SOURCE, 0)).toBeUndefined();
    let wait: number | undefined;
    for (let request = 0; request < 150; request++) {
      wait = counts.joiner(SOURCE, 30_000);
    }
    expect(wait).toBeDefined();
    expect(counts.joiner(SOURCE, 30_000 + (wait ?? 0) * 1000)).toBeUndefined();
  });

  test("a lookup that found nothing counts 5, and the wait covers it", () => {
    const counts = new PairingCounts({ joinerPerMinute: 10, failedLookupsPerMinute: 10 });
    expect(counts.joiner(SOURCE, 0)).toBeUndefined();
    expect(counts.joiner(SOURCE, 20_000)).toBeUndefined();
    counts.joinerMissed(SOURCE, 20_000);
    for (let request = 0; request < 4; request++) {
      expect(counts.joiner(SOURCE, 30_000)).toBeUndefined();
    }
    const wait = counts.joiner(SOURCE, 30_000) ?? 0;
    expect(wait).toBeGreaterThan(0);
    expect(counts.joiner(SOURCE, 30_000 + wait * 1000)).toBeUndefined();
  });
});
