/**
 * A list's side margins on the web (the Logins page of Settings ran to the screen edge).
 *
 * Legend List's web build spreads `style` and `contentContainerStyle` onto plain DOM elements. React Native's padding shorthands are not CSS there and a DOM
 * element drops them, so `paddingHorizontal: 16` laid the page out with no margin (and the page's own title, search field and cards touched the edge). The
 * PlaceList is the one door every Legend List of the app but Chat's transcript goes through: it writes the shorthands as the four sides on the web, and leaves a
 * device's styles as they were. Here the list is a stand-in that puts the styles on `div`s as Legend List does, rendered to markup with react-native-web's
 * StyleSheet, so what is read is the CSS a browser would be given.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ OS: "web" }));

vi.mock("react-native", async () => {
  const web = await import("react-native-web");
  return { ...web, Platform: world };
});
// Legend List's web build: its two styles, flattened, on a scroll element and the content element inside it
vi.mock("@legendapp/list/react-native", async () => {
  const { createElement: h } = await import("react");
  const { StyleSheet } = await import("react-native-web");
  return {
    LegendList: ({ style, contentContainerStyle }: { style?: unknown; contentContainerStyle?: unknown }) =>
      h(
        "div",
        { id: "scroller", style: StyleSheet.flatten(style as never) },
        h("div", { id: "content", style: StyleSheet.flatten(contentContainerStyle as never) }),
      ),
  };
});
vi.mock("./usePlaceKeeper", () => ({ usePlaceKeeper: () => undefined }));
vi.mock("./useWebContentSize", () => ({ useWebContentSize: () => undefined }));

import { domPadding } from "./domPadding";
import { PlaceList } from "./PlaceList";

const draw = (os: string, props: Record<string, unknown>) => {
  world.OS = os;
  return renderToStaticMarkup(createElement(PlaceList as never, { data: [], renderItem: () => null, ...props }));
};
const content = (html: string) => html.match(/<div id="content"[^>]*style="([^"]*)"/)?.[1] ?? "";
const scroller = (html: string) => html.match(/<div id="scroller"[^>]*style="([^"]*)"/)?.[1] ?? "";

describe("a PlaceList on the web keeps the page's side padding", () => {
  it("lays N in from each side for a contentContainerStyle paddingHorizontal N (Settings' page: the gutter, a top and a bottom)", () => {
    const css = content(
      draw("web", {
        contentContainerStyle: [
          { paddingHorizontal: 16, paddingTop: 8 },
          { paddingTop: 12, paddingBottom: 32 },
        ],
      }),
    );
    expect(css).toContain("padding-left:16px");
    expect(css).toContain("padding-right:16px");
    expect(css).toContain("padding-top:12px");
    expect(css).toContain("padding-bottom:32px");
    // the shorthand a DOM element drops is gone, not left beside the sides
    expect(css).not.toContain("padding-horizontal");
  });

  it("gives the pane's wider gutter the same way", () => {
    const css = content(draw("web", { contentContainerStyle: { paddingHorizontal: 24, paddingTop: 0, paddingBottom: 32 } }));
    expect(css).toContain("padding-left:24px");
    expect(css).toContain("padding-right:24px");
  });

  it("writes padding and paddingVertical as sides too, a side beating its axis and the axis beating padding", () => {
    const css = content(draw("web", { contentContainerStyle: { padding: 4, paddingVertical: 6, paddingHorizontal: 10, paddingLeft: 12 } }));
    expect(css).toContain("padding-left:12px");
    expect(css).toContain("padding-right:10px");
    expect(css).toContain("padding-top:6px");
    expect(css).toContain("padding-bottom:6px");
    expect(css).not.toMatch(/padding(?:-vertical|-horizontal)?:/);
  });

  it("does the same for the list's own style", () => {
    expect(scroller(draw("web", { style: { flex: 1, paddingHorizontal: 20 } }))).toContain("padding-left:20px");
  });

  it("leaves a device's styles exactly as they were (the shorthands are theirs)", () => {
    for (const os of ["ios", "android"]) {
      expect(content(draw(os, { contentContainerStyle: { paddingHorizontal: 16, paddingTop: 8 } }))).toContain("padding-horizontal:16px");
    }
  });

  it("leaves a style with no shorthand as the same object, so a list that was right is not redrawn", () => {
    const sides = { paddingTop: 8, paddingLeft: 16, paddingRight: 16 };
    expect(domPadding(sides)).toBe(sides);
    expect(domPadding(undefined)).toBeUndefined();
    const lengths = { paddingBottom: "env(safe-area-inset-bottom)" };
    expect(domPadding(lengths)).toBe(lengths);
  });

  it("keeps every other key of the style, and a percentage or other value as it was", () => {
    expect(domPadding({ flex: 1, backgroundColor: "#fff", paddingHorizontal: "5%" })).toEqual({
      flex: 1,
      backgroundColor: "#fff",
      paddingLeft: "5%",
      paddingRight: "5%",
    });
  });

  it("writes start and end as the CSS logical sides", () => {
    expect(domPadding({ paddingStart: 3, paddingEnd: 5 })).toEqual({ paddingInlineStart: 3, paddingInlineEnd: 5 });
  });
});
