/**
 * The wide shelf's columns, drawn: how many a row holds is `columnsIn` of the width the grid measured of ITSELF (its own `onLayout`), not a fixed number and not
 * the window's width (a wide window with the sidebar open leaves the page a third less: owner-hub-installed). The component is rendered by react-dom's server
 * renderer over stand-ins for the native views, with its one piece of state held outside so `onLayout` can be fired between two draws. Each of these fails on
 * `const per = 3`, on `columnsIn(useWindowDimensions().width - ...)`, and on a grid that never takes its `onLayout`; the first frame, before any measure, is hidden
 * so it never draws three columns and then drops to two.
 */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HubEntry } from "./catalogue";
import { WIDE_PAD } from "./columns";

type Layout = (event: { nativeEvent: { layout: { width: number } } }) => void;
const hook = vi.hoisted(() => ({ room: undefined as number | undefined, onLayout: undefined as unknown, window: 1400 }));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  // Columns' one piece of state: read from, and written to, the harness
  useState: (initial: number) => [hook.room ?? initial, (next: number) => void (hook.room = next)],
}));
vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const key = (style: unknown): string =>
    (Array.isArray(style) ? style : [style])
      .map((one) => (one as { __key?: string } | null)?.__key)
      .filter(Boolean)
      .join(" ");
  const box =
    (tag: string) =>
    ({
      children,
      style,
      onLayout,
      testID,
      ...rest
    }: Record<string, unknown> & { children?: ReactNode; style?: unknown; onLayout?: unknown; testID?: string }) => {
      if (onLayout !== undefined) hook.onLayout = onLayout;
      return h(tag, { "data-k": key(style), "data-testid": testID, "aria-hidden": rest["aria-hidden"] === true ? "true" : undefined }, children);
    };
  return {
    View: box("div"),
    ScrollView: box("section"),
    StyleSheet: { create: (sheet: Record<string, object>) => Object.fromEntries(Object.keys(sheet).map((name) => [name, { __key: name }])) },
    useWindowDimensions: () => ({ width: hook.window, height: 900 }),
  };
});
vi.mock("@/design/theme", () => ({ useTheme: () => ({ colors: { separator: "#ccc" } }) }));
vi.mock("./parts", async () => {
  const { createElement: h } = await import("react");
  return { EntryRow: () => h("div", { "data-k": "row" }) };
});

import { Columns } from "./shelf-columns";

const six = Array.from({ length: 6 }, (_, n) => ({ id: `app-${n}` }) as unknown as HubEntry);
const entries = [...six];
const draw = () => renderToStaticMarkup(createElement(Columns, { entries, actions: {} as never, open: () => {}, wide: true }));
/** Cells in the grid's first row. */
const perRow = (html: string): number => (html.split('data-k="gridRow"')[1] ?? "").split('data-k="gridRow"')[0]?.split('data-k="cell').length - 1;
/** The grid is measured as `width` wide, as the page's own box is laid out; then drawn again. */
const measured = (width: number): string => {
  draw();
  (hook.onLayout as Layout)({ nativeEvent: { layout: { width } } });
  return draw();
};

beforeEach(() => {
  hook.room = undefined;
  hook.onLayout = undefined;
  hook.window = 1400;
});

describe("the wide shelf's columns", () => {
  it("takes its count from the width the grid measured of itself", () => {
    expect(perRow(measured(1200))).toBe(3);
    expect(perRow(measured(700))).toBe(2);
    expect(perRow(measured(500))).toBe(1);
  });

  it("does not read the window: the same window, a narrower page, fewer columns", () => {
    hook.window = 1400;
    expect(perRow(measured(700))).toBe(2);
    hook.window = 600;
    expect(perRow(measured(1200))).toBe(3);
  });

  it("measures the grid's width less its own side padding, which the cells do not have", () => {
    // 3 columns need 3 * 270 + 2 * 28 = 866 points of room: a grid 866 + 2 * WIDE_PAD wide holds three, one point less holds two
    expect(perRow(measured(866 + 2 * WIDE_PAD))).toBe(3);
    expect(perRow(measured(865 + 2 * WIDE_PAD))).toBe(2);
  });

  it("fills every row: one entry takes the whole row, five draw as two rows of two", () => {
    entries.splice(1);
    expect(perRow(measured(1200))).toBe(1);
    entries.push(...Array.from({ length: 4 }, (_, n) => ({ id: `more-${n}` }) as unknown as HubEntry));
    const five = measured(1200);
    expect(perRow(five)).toBe(2);
    expect(five.split('data-k="row"').length - 1).toBe(4);
    entries.splice(0, entries.length, ...six);
  });

  it("draws nothing to see, and nothing to press, until it has been measured", () => {
    const first = draw();
    expect(first).toContain('data-k="grid unmeasured"');
    expect(first).toContain('aria-hidden="true"');
    const after = measured(700);
    expect(after).not.toContain("unmeasured");
    expect(after).not.toContain('aria-hidden="true"');
  });
});
