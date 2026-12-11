import { describe, expect, it } from "vitest";

import { blockN } from "./fixture";
import { blocksToRows } from "./rows";

describe("words your Sylo sent into a session", () => {
  it("draw without the sender tag, the caption says who sent them", () => {
    const rows = blocksToRows([
      blockN(0, { text: "[From Maxi] run the tests", by: "sylo" }),
      blockN(1, { text: "ok" }),
      blockN(2, { text: "[From Maxi] mine, not Sylo's" }),
    ]);
    expect(rows.map((row) => (row.kind === "user" ? row.text : ""))).toEqual(["run the tests", "", "[From Maxi] mine, not Sylo's"]);
    expect(rows[0]).toMatchObject({ bySylo: true });
  });
});
