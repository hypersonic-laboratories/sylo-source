/**
 * A reader up the thread is shown the list as it was when they left it, with older history read in beyond it. Without it a working session's growing newest rows
 * reach the native list as height changes, each answered by a scroll-offset correction, and the scroll indicator moves under a page that does not.
 */
import { describe, expect, it } from "vitest";

import { holdNewest } from "./scrollAnchor";

type Item = { id: string; text: string };
const id = (x: Item) => x.id;
// newest first, as the list's data is
const rows = (from: number, to: number, text = ""): Item[] => Array.from({ length: to - from + 1 }, (_, i) => ({ id: `r${to - i}`, text }));

describe("holdNewest", () => {
  it("keeps the same rows, by identity, while the newest one grows and new ones arrive below", () => {
    const frozen = rows(1, 10);
    const live = [...rows(11, 12, "new"), { id: "r10", text: "grown" }, ...rows(1, 9)];
    const shown = holdNewest(frozen, live, id);
    expect(shown).toBe(frozen);
  });

  it("adds older history read in beyond the oldest row that was drawn, and nothing newer", () => {
    const frozen = rows(5, 10);
    const live = [...rows(11, 11), ...rows(1, 10)];
    const shown = holdNewest(frozen, live, id);
    expect(shown.map(id)).toEqual(["r10", "r9", "r8", "r7", "r6", "r5", "r4", "r3", "r2", "r1"]);
    expect(shown.slice(0, 6)).toEqual(frozen);
  });

  it("keeps holding when the live list has dropped its oldest rows to make room, and takes older history read in again beyond what is common", () => {
    const frozen = rows(1, 10);
    const slid = [...rows(11, 12), ...rows(3, 10)];
    expect(holdNewest(frozen, slid, id).map(id)).toEqual(["r10", "r9", "r8", "r7", "r6", "r5", "r4", "r3", "r2", "r1"]);
    expect(holdNewest(frozen, slid, id)).toEqual(frozen);
    // an older page is read in beyond the window: it follows the common rows once, never twice
    const paged = [...rows(11, 12), ...rows(0, 10)];
    expect(holdNewest(frozen, paged, id).map(id)).toEqual(["r10", "r9", "r8", "r7", "r6", "r5", "r4", "r3", "r2", "r1", "r0"]);
  });

  it("lets the live list stand with nothing held, or when the oldest drawn row is gone", () => {
    const live = rows(1, 5);
    expect(holdNewest(null, live, id)).toBe(live);
    expect(holdNewest([], live, id)).toBe(live);
    expect(holdNewest(rows(20, 25), live, id)).toBe(live);
  });
});
