// Settings' phone header as its page scrolls (./header-collapse, drawn by ./SettingsHeader `SettingsBar`): the numbers, and that the page wires them.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { SCROLL_RAMP } from "../../nav/tab-edge";
import { MAX_HOLD_SHARE } from "../../ui/edgeFadeCurve";
import { barGeometry, COLLAPSE_AT, COLLAPSE_PROGRESS, LARGE_GONE, largeOpacity, SMALL_FROM, SWITCH_MS, smallOpacity, TITLE_AIR } from "./header-collapse";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (f: string) => fs.readFileSync(filePathOf(new URL(f, import.meta.url)), "utf8");

describe("the switch between the page's own title and the bar's", () => {
  it("happens once the title has mostly scrolled off, inside the scroll edge's own range", () => {
    // the large title stands TITLE_AIR under the row: it has gone up under the row by more than half its line, and the first card has not yet climbed
    // half the row
    expect(COLLAPSE_AT).toBeGreaterThanOrEqual(TITLE_AIR + 16);
    expect(COLLAPSE_AT).toBeLessThanOrEqual(TITLE_AIR + 30);
    expect(COLLAPSE_PROGRESS).toBe(COLLAPSE_AT / SCROLL_RAMP);
    expect(COLLAPSE_PROGRESS).toBeLessThan(1);
  });

  it("is whole at each end: the large title alone at rest, the small one alone once switched", () => {
    expect(largeOpacity(0)).toBe(1);
    expect(smallOpacity(0)).toBe(0);
    expect(largeOpacity(1)).toBe(0);
    expect(smallOpacity(1)).toBe(1);
  });

  it("never shows both titles readable at once on the way", () => {
    expect(SMALL_FROM).toBeLessThan(LARGE_GONE);
    for (let shown = 0; shown <= 1.0001; shown += 0.05) {
      expect(Math.min(largeOpacity(shown), smallOpacity(shown)), `at ${shown.toFixed(2)}`).toBeLessThan(0.25);
    }
  });

  it("is a soft fade on a clock, the same both ways, started from the scroll on the UI thread", () => {
    expect(SWITCH_MS).toBeGreaterThanOrEqual(200);
    expect(SWITCH_MS).toBeLessThanOrEqual(300);
    const header = read("./SettingsHeader.tsx");
    expect(header).toContain("() => progress.get() >= COLLAPSE_PROGRESS,");
    expect(header).toContain("if (bar !== was) shown.set(withTiming(bar ? 1 : 0, { duration: ms(SWITCH_MS), easing: ease.out }));");
    // nothing here re-renders the page as it scrolls
    const hook = header.slice(header.indexOf("export function useHeaderSwitch"), header.indexOf("export function SettingsBar"));
    expect(hook).not.toMatch(/useState|scheduleOnRN|runOnJS/);
  });
});

describe("the bar's box", () => {
  it("starts the button's row at the page's own top inset and holds the page's colour whole to under the row", () => {
    const bar = barGeometry(8, 44, MAX_HOLD_SHARE);
    expect(bar.top).toBe(8);
    expect(bar.solid).toBe(8 + 44 + 8);
  });

  it("is tall enough that the fade's hold covers the whole row, at any safe-area top", () => {
    for (const top of [0, 8, 28, 55, 67]) {
      const bar = barGeometry(top, 44, MAX_HOLD_SHARE);
      expect(bar.solid / bar.fade, `top ${top}`).toBeLessThanOrEqual(MAX_HOLD_SHARE);
      expect(bar.fade - bar.solid, `top ${top}`).toBeGreaterThanOrEqual(28);
    }
  });
});

describe("the page", () => {
  const parts = read("./parts.tsx");

  it("keeps the large title in the page (it scrolls away) with the button's place beside it, and fades it by the switch", () => {
    expect(parts).toContain("const bar = useHeaderSwitch(edge.progress);");
    expect(parts).toContain("const largeTitle = useLargeTitleFade(bar);");
    expect(parts).toMatch(/<Animated\.View style=\{largeTitle\}>\s*<SettingsHeader bare /);
  });

  it("draws the bar after the scroller on a phone, on the page's ground and column, and never in the web's two-pane modal", () => {
    expect(parts).toMatch(/\{wide \? null : \(\s*<SettingsBar/);
    for (const prop of ["shown={bar}", "ground={opened ? edge.progress : bar}", "color={colors.bg.grouped}", "column={pageColumn}", "action={action}"]) {
      expect(parts, prop).toContain(prop);
    }
    expect(parts.indexOf("<SettingsBar")).toBeGreaterThan(parts.indexOf("{pinned}"));
  });
});
