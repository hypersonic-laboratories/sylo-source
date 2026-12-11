/**
 * The card over the composer of a session another program runs (./LiveCard.tsx), drawn by react-native-web in a real browser (headless Chrome, Inter from the
 * app's own files) from a 260 pt phone to a desktop column: its words keep a readable measure at every width, and its act sits beside them while there is room
 * and under them when there isn't, whole and inside the card. At 280 the act took the row's width from the words, which read a word or two a line.
 * Needs a Chrome (ui/headlessChrome.ts); a machine with none says so and stands down.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import { chrome, measure, REQUIRE } from "@/ui/headlessChrome";

// the language hook pulls in expo-localization, which needs a native runtime this browser test has none of
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined, useActiveLocale: () => "en" }));
vi.mock("react-native", async () => {
  const web = await import("react-native-web");
  return { ...web, useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }) };
});
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View, Text: web.Text },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    withDelay: (_ms: number, value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
    FadeIn: { duration: () => ({}) },
    FadeOut: { duration: () => ({}) },
  };
});
vi.mock("react-native-svg", () => ({}));
vi.mock("expo-linear-gradient", async () => ({ LinearGradient: (await import("react-native-web")).View }));
vi.mock("@/../modules/sylo-clamp", () => ({ SyloClampText: null }));
vi.mock("@/design/haptics", () => ({ haptic: () => {} }));
vi.mock("@/design/useReducedMotion", () => ({ useReducedMotion: () => true, useReduceTransparency: () => false }));
vi.mock("@/design/theme", async () => {
  const { colors, elevation } = await import("@/design/tokens");
  return {
    useTheme: () => ({
      scheme: "light",
      isDark: false,
      colors: colors.light,
      elevation: Object.fromEntries(Object.entries(elevation).map(([k, v]) => [k, v.light])),
      light: { glow: { cta: "", picked: "" } },
      i: 0,
    }),
  };
});
// the card's own two imports, from their modules (the barrels pull in the whole app)
vi.mock("@/design", async () => ({ radius: (await import("@/design/tokens")).radius, useTheme: (await import("@/design/theme")).useTheme }));
vi.mock("@/ui", async () => ({ Button: (await import("@/ui/Button")).Button, Text: (await import("@/ui/Text")).Text }));

import { filePathOf } from "../../../test-support/file-path";
import { LiveCard } from "./LiveCard";

const font = (file: string) => filePathOf(new URL(`../../../assets/fonts/${file}`, import.meta.url));
const FACES = `
@font-face{font-family:"Inter-Regular";src:url("file://${font("inter-regular.ttf")}")}
@font-face{font-family:"Inter-Medium";src:url("file://${font("inter-medium.ttf")}")}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:600}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:500}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:400}`;

/** The words the composer gives it (./readiness.ts `liveElsewhereWords`): a session Sylo runs on another computer, which moves here. */
const WORDS = { title: "Running in Sylo RS on Bison", line: "Move it here to carry on in this app. It stops there.", action: "Move here" };
/** The width the card's column has: a phone's window, and a desktop's composer column. */
const WIDTHS = [260, 280, 320, 360, 390, 720];
/** The narrowest the words may get beside the act: the card's own measure (./LiveCard.tsx `cardWords`). */
const MEASURE = 180;

type Probe = { case: string; width: number; card: number; words: number; act: { beside: boolean; under: boolean; inside: boolean; cut: boolean } | null };

function page(): string {
  const cases = WIDTHS.flatMap((width) => [
    { key: `act-${width}`, width, action: WORDS.action },
    { key: `ended-${width}`, width, action: undefined },
  ]);
  const fragments = cases.map((c) => {
    AppRegistry.registerComponent(
      "card",
      () => () =>
        createElement(
          WebView,
          { dataSet: { case: c.key, width: String(c.width) }, style: { width: c.width } },
          createElement(LiveCard, { title: WORDS.title, line: WORDS.line, action: c.action, onAction: () => {} }),
        ),
    );
    const { element, getStyleElement } = AppRegistry.getApplication("card", {});
    return { body: renderToStaticMarkup(element), style: renderToStaticMarkup(getStyleElement()) };
  });
  return `<!doctype html><meta charset=utf-8><style>${FACES}html,body{margin:0;background:#eee}#out{display:none}</style>${fragments.map((f) => f.style).join("")}
${fragments.map((f) => f.body).join("")}<pre id="out"></pre>
<script>
document.fonts.ready.then(() => {
  const out = [];
  for (const root of document.querySelectorAll("[data-case]")) {
    const card = root.querySelector('[data-testid="live-elsewhere"]');
    const c = card.getBoundingClientRect();
    const words = card.firstElementChild.getBoundingClientRect();
    const b = card.querySelector('[role="button"], button');
    let act = null;
    if (b) {
      const r = b.getBoundingClientRect();
      const label = [...b.querySelectorAll("div,span")].find((e) => e.childNodes.length === 1 && e.firstChild.nodeType === 3);
      act = {
        beside: r.left >= words.right - 1,
        under: r.top >= words.bottom - 1,
        inside: r.left >= c.left - 1 && r.right <= c.right + 1,
        cut: label.scrollWidth > label.clientWidth + 1,
      };
    }
    out.push({ case: root.dataset.case, width: Number(root.dataset.width), card: Math.round(c.width), words: Math.round(words.width), act });
  }
  document.getElementById("out").textContent = JSON.stringify(out);
});
</script>`;
}

describe("the card over a session another program runs, drawn in a real browser", () => {
  it("keeps its words a readable measure from 260 pt to a desktop column, with the act beside them or under them, whole and inside the card", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("LiveCard.render: no browser; the render was skipped");
      return;
    }
    const got = measure(chrome, page(), 800, 2400) as Probe[] | null;
    if (got === null) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
      console.warn("LiveCard.render: the browser did not draw the page; the render was skipped");
      return;
    }
    expect(got).toHaveLength(WIDTHS.length * 2);
    // the card's padding is 14 a side: what is left is the words' row
    const narrow = got.filter((g) => g.words < Math.min(MEASURE, g.card - 28) - 1);
    expect(
      narrow.map((g) => `${g.case}: ${g.words} of ${g.card}`),
      "words squeezed under their measure",
    ).toEqual([]);
    const acts = got.filter((g) => g.case.startsWith("act-"));
    expect(
      acts.filter((g) => g.act === null || g.act.cut || !g.act.inside || !(g.act.beside || g.act.under)).map((g) => `${g.case}: ${JSON.stringify(g.act)}`),
      "an act cut, outside the card, or over the words",
    ).toEqual([]);
    // the act goes under the words only when the row has no room for both: a desktop column keeps it beside them, a 280 window puts it under
    expect(acts.find((g) => g.width === 720)?.act?.beside).toBe(true);
    expect(acts.find((g) => g.width === 280)?.act?.under).toBe(true);
    // with nothing to tap, the words take the card's whole row
    for (const g of got.filter((g) => g.case.startsWith("ended-"))) expect(g.words).toBeGreaterThanOrEqual(g.card - 28 - 1);
  }, 120_000);
});
