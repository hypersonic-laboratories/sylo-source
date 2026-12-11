import type { View } from "react-native";
import { describe, expect, it } from "vitest";
import { readListViewport } from "./useListViewport";

const box = (parts: { rect?: { width: number; height: number }; offsetWidth?: number; offsetHeight?: number }) =>
  ({
    getBoundingClientRect: parts.rect ? () => parts.rect : undefined,
    offsetWidth: parts.offsetWidth,
    offsetHeight: parts.offsetHeight,
  }) as unknown as View;

describe("the room a list is read to fill", () => {
  it("is the committed layout's own size, to the fraction (the list's layout event reports the same)", () => {
    expect(readListViewport(box({ rect: { width: 362.6666564941406, height: 539.8095703125 }, offsetWidth: 363, offsetHeight: 540 }))).toEqual({
      width: 362.6666564941406,
      height: 539.8095703125,
    });
  });

  it("is the whole-number layout size when a transform above the box (a sheet scaling in) makes the bounding rect something else", () => {
    expect(readListViewport(box({ rect: { width: 300, height: 450 }, offsetWidth: 363, offsetHeight: 540 }))).toEqual({ width: 363, height: 540 });
  });

  it("is nothing for a box that has no size yet, no element, or no layout API: the list then finds its room the way it always did", () => {
    expect(readListViewport(box({ rect: { width: 0, height: 0 }, offsetWidth: 0, offsetHeight: 0 }))).toBeUndefined();
    expect(readListViewport(box({ rect: { width: 363, height: 0 }, offsetWidth: 363, offsetHeight: 0 }))).toBeUndefined();
    expect(readListViewport(null)).toBeUndefined();
    expect(readListViewport({} as unknown as View)).toBeUndefined();
  });
});
