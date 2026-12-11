// The rest every receipt's actions take after any receipt grew taller (./grown): the capsules of a later reply slid down with it.
import { expect, test } from "vitest";

import { REST_MS } from "../cards/rest";
import { receiptGrew, restedSinceGrowth } from "./grown";

test("a press counts until a receipt grows, then not for a rest, then again", () => {
  const at = 1_791_885_000_000;
  // nothing has grown: nothing slid
  expect(restedSinceGrowth(at)).toBe(true);
  receiptGrew(at);
  expect(restedSinceGrowth(at)).toBe(false);
  expect(restedSinceGrowth(at + REST_MS - 1)).toBe(false);
  expect(restedSinceGrowth(at + REST_MS)).toBe(true);
  // another grows: the rest starts again from there
  receiptGrew(at + REST_MS + 100);
  expect(restedSinceGrowth(at + REST_MS + 200)).toBe(false);
  expect(restedSinceGrowth(at + 2 * REST_MS + 100)).toBe(true);
  // a clock that ran backwards takes no press
  expect(restedSinceGrowth(at)).toBe(false);
});
