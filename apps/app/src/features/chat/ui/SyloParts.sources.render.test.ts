/**
 * A message with words, a card and a closing Sources paragraph draws ONE pill, after the bubble and after the card, never inside the bubble: the real SyloParts is drawn in a real browser
 * (headless Chrome) with the card and the pill stood in as boxes, and the pill's top is at or below the card's bottom. Needs a Chrome (ui/headlessChrome.ts); a machine with none checks the
 * order in the markup only.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import { chrome, measure, REQUIRE } from "../../../ui/headlessChrome.ts";

vi.mock("react-native", async () => await import("react-native-web"));
// the Brief card draws with react-native-svg, whose source is not plain Node: nothing here measures it
vi.mock("react-native-svg", () => {
  const part = () => null;
  return {
    default: part,
    Circle: part,
    Defs: part,
    Ellipse: part,
    G: part,
    Line: part,
    LinearGradient: part,
    Path: part,
    RadialGradient: part,
    Rect: part,
    Stop: part,
  };
});
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View, Text: web.Text },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    makeMutable: (value: number) => ({ get: () => value, set: () => {} }),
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
// SyloParts is drawn with the parts of its graph that do not matter here stood in: the theme and motion, the words' text, the open-message mark, the live words and the block
// itself (a stand-in as wide as the real stack is: `alignSelf: "stretch"`, ./ui/UiBlock), so what is measured is where SyloParts puts them
vi.mock("@/design", async () => {
  const { colors, radius } = await import("../../../design/tokens");
  const { cssEase, distance, duration } = await import("../../../design/motion");
  return {
    ms: (n: number) => n,
    ease: { out: {} },
    cssEase,
    distance,
    duration,
    radius,
    useReducedMotion: () => true,
    useTheme: () => ({ colors: colors.light, isDark: false, scheme: "light" }),
  };
});
vi.mock("@/fx", async () => {
  const web = await import("react-native-web");
  const { createElement } = await import("react");
  return {
    StreamingText: ({ text, pill }: { text: string; pill?: boolean }) => createElement(web.Text, { dataSet: { pill: String(pill) } }, text),
    SourcesFooter: () => createElement(web.View, { dataSet: { pill: "1" }, style: { height: 30 } }, createElement(web.Text, null, "PILL")),
  };
});
vi.mock("@/features/chat/SidewaysScroll", async () => ({ SidewaysScroll: (await import("react-native-web")).ScrollView }));
vi.mock("@/ui", async () => {
  const web = await import("react-native-web");
  return { FINE_POINTER: false, Text: web.Text };
});
vi.mock("../OpenMessageMark", () => ({ MarkOverlay: () => null }));
vi.mock("../use-turn-row", () => ({ useWords: () => null }));
vi.mock("./UiBlock", async () => {
  const web = await import("react-native-web");
  const { createElement } = await import("react");
  return { UiBlock: () => createElement(web.View, { dataSet: { card: "1" }, style: { height: 120 } }, createElement(web.Text, null, "CARD")) };
});

import { colors as tokens } from "../../../design/tokens.ts";
import { SyloParts } from "../SyloParts.tsx";
import { wordsKind } from "../words-kind.ts";

const BODY = 'Here is the plan.\n\n```sylo-ui\nTable("x")\n```\n\n[A](https://a.example.com/x), [B](https://b.example.com/y)';
const COLUMN = 390;

function page(body: string): string {
  const { literal, held, laidOut } = wordsKind(body, true, true);
  AppRegistry.registerComponent(
    "sheet",
    () => () =>
      createElement(
        WebView,
        { style: { width: COLUMN, backgroundColor: tokens.light.bg.canvas } },
        createElement(SyloParts, {
          body,
          literal,
          held,
          laidOut,
          streaming: false,
          updatedAt: 0,
          tail: true,
          keepLastWords: false,
          messageKey: "m1",
          markId: "m1",
        }),
      ),
  );
  const { element, getStyleElement } = AppRegistry.getApplication("sheet", {});
  const markup = renderToStaticMarkup(element);
  return `<!doctype html><meta charset=utf-8><style>html,body{margin:0}</style>${renderToStaticMarkup(getStyleElement())}${markup}<pre id="out"></pre>
<script>
document.fonts.ready.then(() => {
  const box = (s) => { const e = document.querySelector(s); const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; };
  document.getElementById("out").textContent = JSON.stringify({ card: box("[data-card]"), pill: box("[data-pill='1']"), pills: document.querySelectorAll("[data-pill='1']").length });
});
</script>`;
}

describe("a message with a card and a sources paragraph", () => {
  it("draws one pill, after the card, and none inside the bubble", () => {
    const html = page(BODY);
    expect(html.match(/PILL/g)).toHaveLength(1);
    expect(html.indexOf("CARD")).toBeGreaterThan(-1);
    expect(html.indexOf("PILL")).toBeGreaterThan(html.indexOf("CARD"));
    // the words in the bubble do not draw a pill of their own, and the trailer's own part is not drawn as words
    expect(html).toContain('data-pill="false"');
    expect(html).not.toContain("Sources:");
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      return;
    }
    const got = measure(chrome, html, COLUMN, 600) as { card: { bottom: number }; pill: { top: number }; pills: number } | null;
    if (got === null) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
      return;
    }
    expect(got.pills).toBe(1);
    expect(got.pill.top).toBeGreaterThanOrEqual(got.card.bottom);
  });
  it("draws no pill from a link in the words", () => {
    const html = page('See [the guide](https://example.com/g).\n\n```sylo-ui\nTable("x")\n```');
    expect(html).not.toContain("PILL");
  });
});
