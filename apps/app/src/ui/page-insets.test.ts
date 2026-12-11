/**
 * The page's side edges come from one place (ui/page-insets.tsx): under `<PageInsets>` every reader of the safe area sees the window's top and bottom and no side
 * inset, whatever the window reports (a Fold turned to landscape: 123 px of cutout on one side). Fails when the boundary stops zeroing a side, or when it takes
 * the top or bottom with them.
 */
import { createElement, useContext } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const screen = vi.hoisted(() => ({ width: 2176, height: 1812 }));
vi.mock("react-native", () => ({ useWindowDimensions: () => screen }));
vi.mock("react-native-safe-area-context", async () => {
  const { createContext } = await import("react");
  return { SafeAreaInsetsContext: createContext(null) };
});

import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { PageInsets, pageInsets } from "./page-insets";

type Insets = { top: number; bottom: number; left: number; right: number };

/** What a page under the boundary reads, with the window reporting `window` (or no provider at all). */
function read(window: Insets | null): Insets | null {
  let seen: Insets | null | undefined;
  const Reader = () => {
    seen = useContext(SafeAreaInsetsContext as never) as Insets | null;
    return null;
  };
  const tree = createElement(PageInsets, null, createElement(Reader));
  renderToStaticMarkup(window === null ? tree : createElement((SafeAreaInsetsContext as never as { Provider: never }).Provider, { value: window }, tree));
  return seen ?? null;
}

/** A window `width` by `height` dp. */
const at = (width: number, height: number) => Object.assign(screen, { width, height });

describe("the page's insets on a large screen (a tablet, an unfolded foldable)", () => {
  it("keep the window's top and bottom and have no side, at the window's rotated Fold inset", () => {
    at(829, 690); // the unfolded Fold turned to landscape, in dp
    expect(read({ top: 63, bottom: 73, left: 123, right: 0 })).toEqual({ top: 63, bottom: 73, left: 0, right: 0 });
    expect(read({ top: 63, bottom: 73, left: 0, right: 47 })).toEqual({ top: 63, bottom: 73, left: 0, right: 0 });
    expect(read({ top: 24, bottom: 0, left: 123, right: 81 })).toEqual({ top: 24, bottom: 0, left: 0, right: 0 });
    at(690, 829); // and held upright
    expect(read({ top: 63, bottom: 73, left: 123, right: 0 })).toEqual({ top: 63, bottom: 73, left: 0, right: 0 });
  });

  it("leave a window with no sides alone, and have nothing where there is no window insets", () => {
    at(829, 690);
    expect(read({ top: 63, bottom: 73, left: 0, right: 0 })).toEqual({ top: 63, bottom: 73, left: 0, right: 0 });
    expect(read(null)).toBeNull();
  });

  it("is the same for portrait and landscape: the side edge is the frame's gutter at either", () => {
    const portrait = pageInsets({ top: 63, bottom: 73, left: 0, right: 0 }, true);
    const landscape = pageInsets({ top: 24, bottom: 73, left: 123, right: 0 }, true);
    expect([portrait.left, portrait.right]).toEqual([landscape.left, landscape.right]);
  });
});

describe("the page's insets on a phone", () => {
  it("keep the sides: the browser's viewer turns a phone on its side and clears the notch and the system bar with them", () => {
    at(891, 411); // a phone on its side
    expect(read({ top: 0, bottom: 21, left: 59, right: 48 })).toEqual({ top: 0, bottom: 21, left: 59, right: 48 });
    at(344, 825); // the folded Fold, upright
    expect(read({ top: 63, bottom: 24, left: 0, right: 0 })).toEqual({ top: 63, bottom: 24, left: 0, right: 0 });
  });
});
