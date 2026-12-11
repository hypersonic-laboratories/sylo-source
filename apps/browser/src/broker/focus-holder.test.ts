// The word for what holds a sign-in field's focus: one case per word, and the edges between them.
import { FOCUS_HOLDERS, type FocusHolder } from "@sylo/protocol/box/fill-steps";
import { describe, expect, it } from "vitest";
import { type HolderRead, holderOf, type Stop } from "./focus-holder.ts";

const FIELD = "https://login.example.com";
const OTHER = "https://other.example.net";
const read = (stop: Stop, fieldOrigin = FIELD): HolderRead => ({ fieldOrigin, stop });

describe("what holds the focus", () => {
  it("says each word of the closed set for the read that stands for it", () => {
    const cases: [FocusHolder, Stop][] = [
      ["page", { at: "element", own: true, root: "none", origin: FIELD }],
      ["page", { at: "element", own: true, root: "open", origin: FIELD }],
      ["closed_shadow", { at: "element", own: true, root: "closed", origin: FIELD }],
      ["closed_shadow", { at: "element", own: true, root: "unreadable", origin: FIELD }],
      ["frame_same", { at: "frame", reachable: true, origin: FIELD }],
      ["frame_cross", { at: "frame", reachable: true, origin: OTHER }],
      ["frame_unreachable", { at: "frame", reachable: false, origin: undefined }],
      ["frame_unreachable", { at: "frame", reachable: false, origin: OTHER }],
      ["none", { at: "nothing" }],
      ["unreadable", { at: "frame", reachable: true, origin: undefined }],
      ["unreadable", { at: "element", own: false, root: "none", origin: undefined }],
      ["unreadable", { at: "field" }],
    ];
    for (const [word, stop] of cases) {
      expect(holderOf(read(stop)), `${word} ${JSON.stringify(stop)}`).toBe(word);
    }
    // `refused` and `script` are the box's own errors, never a read of the page.
    expect(FOCUS_HOLDERS.filter((word) => !cases.some(([each]) => each === word))).toEqual(["refused", "script"]);
  });

  it("is relative to the field's own document: an element of a document above its frame is by that document's origin", () => {
    expect(holderOf(read({ at: "element", own: false, root: "none", origin: FIELD }))).toBe("frame_same");
    expect(holderOf(read({ at: "element", own: false, root: "closed", origin: OTHER }))).toBe("frame_cross");
    expect(holderOf(read({ at: "element", own: false, root: "closed", origin: FIELD }))).toBe("frame_same");
  });

  it("never takes two opaque origins for one site", () => {
    for (const opaque of ["null", "", "://"]) {
      expect(holderOf(read({ at: "frame", reachable: true, origin: opaque }, opaque))).toBe("frame_cross");
    }
  });
});
