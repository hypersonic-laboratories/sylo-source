import { describe, expect, test } from "vitest";

import { framesAt, STATUS_TX_MS } from "./status-tx";

describe("the change of the word under a message", () => {
  test("starts on the old word and ends on the new one", () => {
    expect(framesAt(0)).toEqual({ into: { opacity: 0 }, out: { opacity: 1 } });
    expect(framesAt(1)).toEqual({ into: { opacity: 1 }, out: { opacity: 0 } });
  });

  test("the two words are never both strong, and the old is gone by about 70 ms", () => {
    for (let t = 0; t <= 1; t += 0.05) {
      const { into, out } = framesAt(t);
      expect(Math.min(into.opacity, out.opacity)).toBeLessThanOrEqual(0.5);
    }
    expect(framesAt(72 / STATUS_TX_MS).out.opacity).toBe(0);
  });
});
