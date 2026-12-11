import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";
import { placeAnchor } from "./place-anchor";

describe("what the list holds in place for the reader", () => {
  it("holds sizes whenever the reader is away from the end, and the rows of a landing page too while it lands", () => {
    expect(placeAnchor({ away: true, keepPlace: false })).toEqual({ size: true });
    expect(placeAnchor({ away: true, keepPlace: true })).toEqual({ data: true, size: true });
  });

  it("holds nothing but a landing page while the list follows its end: only the end follower moves it", () => {
    expect(placeAnchor({ away: false, keepPlace: false })).toBeUndefined();
    expect(placeAnchor({ away: false, keepPlace: true })).toEqual({ data: true, size: true });
  });

  it("is one object per state, so a render does not hand the list a new prop", () => {
    expect(placeAnchor({ away: true, keepPlace: false })).toBe(placeAnchor({ away: true, keepPlace: false }));
    expect(placeAnchor({ away: true, keepPlace: true })).toBe(placeAnchor({ away: false, keepPlace: true }));
  });
});

// Both twins give the list `placeAnchor(...)` of the pin as they show it: a twin that goes back to `keepPlace ? ... : undefined` lets a row drawn at its guess above the reader
// move everything under it when it is measured (the rig's S9: 23 jumps of up to 341 px scrolling up through pictures and tables).
describe.each(["Transcript.tsx", "Transcript.web.tsx"])("%s", (file) => {
  const src = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");

  it("passes maintainVisibleContentPosition from the pin, not from the landing page alone", () => {
    expect(src).toMatch(/maintainVisibleContentPosition=\{placeAnchor\(\{ away: awayShown, keepPlace \}\)\}/);
    expect(src).not.toMatch(/maintainVisibleContentPosition=\{keepPlace/);
  });
});
