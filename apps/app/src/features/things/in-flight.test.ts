import { describe, expect, test } from "vitest";

import { countBadge, inFlight } from "./in-flight";
import type { RunBook } from "./runs";

const going = (runId: string, parent?: string) => ({ runId, ...(parent === undefined ? null : { parent }) }) as RunBook["going"][number];

describe("tasks in flight", () => {
  test("counts the top-level runs still going, not a helper inside one", () => {
    expect(inFlight([])).toBe(0);
    expect(inFlight([going("a"), going("b"), going("c", "a")])).toBe(2);
  });

  test("the badge is hidden at none and says 9+ over nine", () => {
    expect(countBadge(0)).toBeNull();
    expect(countBadge(1)).toBe("1");
    expect(countBadge(9)).toBe("9");
    expect(countBadge(10)).toBe("9+");
  });
});
