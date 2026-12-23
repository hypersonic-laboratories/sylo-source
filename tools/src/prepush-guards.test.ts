import { describe, expect, it } from "vitest";
import { extraTests, GUARD_SET } from "./prepush-guards.ts";

const all = (): boolean => true;

describe("extraTests", () => {
  it("adds the guard set for a change under the loop's or the edge's sources", () => {
    expect(extraTests(["packages/loop/src/keep.ts"], false, all)).toEqual(expect.arrayContaining([...GUARD_SET]));
    expect(extraTests(["apps/edge/src/sylo.ts"], false, all)).toEqual(expect.arrayContaining([...GUARD_SET]));
  });

  it("adds it for any change once the fan-out cap is hit, and nothing for a small unrelated one", () => {
    expect(extraTests(["apps/home/src/a.ts"], true, all)).toEqual([...GUARD_SET]);
    expect(extraTests(["apps/home/src/a.ts"], false, all)).toEqual([]);
  });

  it("drops a name the checkout does not have", () => {
    expect(extraTests(["packages/loop/src/keep.ts"], false, (path) => path.endsWith("keep.test.ts"))).toEqual(["packages/loop/src/keep.test.ts"]);
  });
});
