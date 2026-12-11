/**
 * The update-required screen (./UpdateRequired.tsx) drawn by react-native-web in a real browser (headless Chrome, Inter from the app's own files), at a phone's
 * 390 pt and a desktop window's 1280 pt, in light and dark, at 1x and 2x text (the largest the phones offer, applied as a phone applies it): the title is a heading
 * that never runs out of its column, the button's label shows whole and the button sits inside the column, and on a wide window the column keeps its reading width.
 * Set SHEET=<path.png> to leave the contact sheet of every case there. Needs a Chrome (ui/headlessChrome.ts); a machine with none says so and stands down.
 */
import { STAGING_DOWNLOAD_PAGE, STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import { chrome, measure, node, REQUIRE, shoot } from "../../ui/headlessChrome.ts";

// the language hook pulls in expo-localization, which needs a native runtime this browser test has none of
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
// what the gate reads around the view, which this test does not draw
vi.mock("../../session/session", () => ({ useSession: () => undefined }));
vi.mock("../../core/links/open-url.ts", () => ({ openSystem: async () => true }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

const scaling = vi.hoisted(() => ({ scale: 1, dark: false, width: 390 }));

vi.mock("react-native", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  const scaled = (Base: React.ElementType) =>
    function Scaled({ style, maxFontSizeMultiplier, ...rest }: { style?: unknown; maxFontSizeMultiplier?: number }) {
      const sheet = (web as unknown as { StyleSheet: { flatten(style: unknown): object | undefined } }).StyleSheet;
      const flat = (sheet.flatten(style) ?? {}) as { fontSize?: number; lineHeight?: number };
      const k = maxFontSizeMultiplier ? Math.min(scaling.scale, maxFontSizeMultiplier) : scaling.scale;
      const next = { ...flat, fontSize: (flat.fontSize ?? 14) * k, ...(flat.lineHeight ? { lineHeight: flat.lineHeight * k } : {}) };
      return h(Base, { ...rest, style: next });
    };
  return { ...web, Text: scaled(web.Text), useWindowDimensions: () => ({ width: scaling.width, height: 844, scale: 1, fontScale: scaling.scale }) };
});
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const rn = await import("react-native");
  const text = rn.Text;
  const curve = () => () => 0;
  return {
    default: { View: web.View, Text: text },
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
vi.mock("expo-symbols", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return { SymbolView: () => h(web.View, { style: { width: 22, height: 22, borderRadius: 11, backgroundColor: "#8a8a99" } }) };
});
vi.mock("../../../modules/sylo-clamp", () => ({ SyloClampText: null }));
vi.mock("../../design/haptics", () => ({ haptic: () => {} }));
vi.mock("../../design/useReducedMotion", () => ({ useReducedMotion: () => true, useReduceTransparency: () => false }));
vi.mock("../../design/theme", async () => {
  const { colors, elevation } = await import("../../design/tokens");
  return {
    useTheme: () => {
      const scheme = scaling.dark ? "dark" : "light";
      const i = scaling.dark ? 1 : 0;
      return {
        scheme,
        isDark: scaling.dark,
        colors: colors[scheme],
        elevation: Object.fromEntries(Object.entries(elevation).map(([k, v]) => [k, v[scheme]])),
        light: { glow: { cta: "", picked: "" } },
        i,
      };
    },
  };
});

import { filePathOf } from "../../../test-support/file-path";
import { UpdateRequiredView } from "./UpdateRequired.tsx";
import type { UpdateRequiredAction } from "./update-required-action.ts";

const font = (file: string) => filePathOf(new URL(`../../../assets/fonts/${file}`, import.meta.url));
const FACES = `
@font-face{font-family:"Inter-Regular";src:url("file://${font("inter-regular.ttf")}")}
@font-face{font-family:"Inter-Medium";src:url("file://${font("inter-medium.ttf")}")}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:600}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:500}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:400}`;

const HEIGHT = 760;
const ACTIONS: { name: string; action: UpdateRequiredAction | undefined }[] = [
  { name: "app-store", action: { kind: "store", url: `https://${STAGING_LINK_HOST}/p`, store: "app_store" } },
  { name: "google-play", action: { kind: "store", url: `https://${STAGING_LINK_HOST}/p`, store: "google_play" } },
  { name: "download", action: { kind: "download", url: STAGING_DOWNLOAD_PAGE } },
  { name: "reload", action: { kind: "reload" } },
];
const COMBOS = [390, 1280].flatMap((width) =>
  [
    { dark: false, scale: 1 },
    { dark: true, scale: 1 },
    { dark: false, scale: 2 },
    { dark: true, scale: 2 },
  ].map((combo) => ({ ...combo, width })),
);
// a phone shows its store's button and a desktop window its download or reload: each width draws the cases it can meet
const casesAt = (width: number) => ACTIONS.filter((a) => (width < 600 ? a.action?.kind === "store" : a.action?.kind !== "store"));

function screen(a: (typeof ACTIONS)[number], combo: (typeof COMBOS)[number]) {
  scaling.scale = combo.scale;
  scaling.dark = combo.dark;
  scaling.width = combo.width;
  const key = `${a.name}-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x`;
  return createElement(
    WebView,
    { key, dataSet: { case: key, width: String(combo.width) }, style: { width: combo.width, height: HEIGHT, overflow: "hidden" } },
    createElement(UpdateRequiredView, { action: a.action, onAction: () => {} }),
  );
}

type Probe = {
  case: string;
  width: number;
  heading: boolean;
  titleInside: boolean;
  titleOverflows: boolean;
  column: number;
  button: { text: string; cut: boolean; broken: boolean; inside: boolean; role: string | null } | null;
};

function page(parts: { a: (typeof ACTIONS)[number]; combo: (typeof COMBOS)[number] }[]): string {
  const fragments = parts.map(({ a, combo }) => {
    AppRegistry.registerComponent("screen", () => () => screen(a, combo));
    const { element, getStyleElement } = AppRegistry.getApplication("screen", {});
    return { body: renderToStaticMarkup(element), style: renderToStaticMarkup(getStyleElement()) };
  });
  const style = fragments.map((f) => f.style).join("");
  return `<!doctype html><meta charset=utf-8><style>${FACES}html,body{margin:0;background:#888}.sheet{display:flex;flex-wrap:wrap;gap:6px;align-items:flex-start}.sheet>div{flex:0 0 auto}#out{display:none}</style>${style}
<div class="sheet">${fragments.map((f) => f.body).join("")}</div><pre id="out"></pre>
<script>
document.fonts.ready.then(() => {
  const out = [];
  for (const root of document.querySelectorAll("[data-case]")) {
    const box = root.getBoundingClientRect();
    const column = root.querySelector('[data-testid="update-required"]').getBoundingClientRect();
    const title = root.querySelector('[data-testid="update-required-title"]');
    const t = title.getBoundingClientRect();
    const heading = title.getAttribute("role") === "heading" || title.closest('[role="heading"]') !== null;
    let button = null;
    const b = root.querySelector('[data-testid="update-required-action"]');
    if (b) {
      const label = [...b.querySelectorAll("div,span")].find((e) => e.childNodes.length === 1 && e.firstChild.nodeType === 3);
      const text = label.textContent;
      const cs = getComputedStyle(label);
      const range = document.createRange(); range.selectNodeContents(label);
      const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
      const r = b.getBoundingClientRect();
      button = {
        text,
        cut: label.scrollWidth > label.clientWidth + 1 || (cs.textOverflow === "ellipsis" && label.scrollWidth > label.clientWidth),
        broken: lines > text.split(" ").length,
        inside: r.left >= column.left - 1 && r.right <= column.right + 1 && r.right <= box.right,
        role: b.getAttribute("role"),
      };
    }
    out.push({
      case: root.dataset.case,
      width: Number(root.dataset.width),
      heading,
      titleInside: t.left >= column.left - 1 && t.right <= column.right + 1 && column.left >= box.left - 1 && column.right <= box.right + 1,
      titleOverflows: title.scrollWidth > title.clientWidth + 1,
      column: Math.round(column.width),
      button,
    });
  }
  document.getElementById("out").textContent = JSON.stringify(out);
});
</script>`;
}

describe("the update-required screen, drawn in a real browser", () => {
  it("keeps its heading in its column and its button's label whole, at phone and desktop width, light and dark, 1x and 2x text", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("update-required.render: no browser; the render was skipped");
      return;
    }
    const parts = COMBOS.flatMap((combo) => casesAt(combo.width).map((a) => ({ a, combo })));
    const html = page(parts);
    if (node.env.DUMP) (node.getBuiltinModule("node:fs") as { writeFileSync(p: string, d: string): void }).writeFileSync(node.env.DUMP, html);
    const got = measure(chrome, html, 1400, 4200) as Probe[] | null;
    if (got === null) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
      console.warn("update-required.render: the browser did not draw the page; the render was skipped");
      return;
    }
    expect(got).toHaveLength(parts.length);
    const sheet = node.env.SHEET;
    if (sheet) console.warn("sheet", shoot(chrome, html, 1400, 4200, sheet) === null ? "failed" : sheet);
    expect(
      got.filter((g) => !g.heading).map((g) => g.case),
      "a title a screen reader doesn't hear as a heading",
    ).toEqual([]);
    expect(
      got.filter((g) => !g.titleInside || g.titleOverflows).map((g) => g.case),
      "a title out of its column",
    ).toEqual([]);
    expect(
      got.filter((g) => g.button === null).map((g) => g.case),
      "a case with an action drew its button",
    ).toEqual([]);
    const bad = got.filter((g) => g.button !== null && (g.button.cut || g.button.broken || !g.button.inside || g.button.role !== "button"));
    expect(
      bad.map((g) => `${g.case}: ${JSON.stringify(g.button)}`),
      "buttons cut, broken inside a word, outside the column or not a button",
    ).toEqual([]);
    // a wide window keeps a reading column; a phone uses its width less the margins
    expect(got.filter((g) => g.width === 1280).every((g) => g.column <= 480)).toBe(true);
    expect(got.filter((g) => g.width === 390).every((g) => g.column >= 390 - 2 * 28 - 1 && g.column <= 390)).toBe(true);
  }, 120_000);
});
