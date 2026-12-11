import { describe, expect, it } from "vitest";
import { COMPOSIO_MINUTE_CAP, ComposioLimits } from "./limits.ts";

const NOW = Date.UTC(2026, 10, 11, 12);

describe("Connect Links", () => {
  it("have no day count: only the minute's cap that keeps the shared rate limit whole stands", () => {
    const each = new ComposioLimits(undefined, () => NOW);
    for (let made = 0; made < 150; made += 1) {
      each.count();
    }
    expect(each.setupRefusal(true)).toBe("minute");
    expect(new ComposioLimits(undefined, () => NOW).setupRefusal(true)).toBeUndefined();
    expect(COMPOSIO_MINUTE_CAP).toBeLessThan(150);
  });
});
