/**
 * The update card drawn by react-native-web in a real browser (headless Chrome, Inter loaded from the app's own files), at the phone's 390 pt width, in light and dark,
 * at 1x and 2x text (the largest the phones offer): every action's label shows whole. On a 1080 x 2400 Android phone at the default font the card that says "The update is
 * downloaded" drew its Install button as "Inst…" (bg-update-proof, the card of #1831), so each button here is held to: its label is not cut by an ellipsis or a clip, no
 * word of it is broken across lines, and the button sits inside the card.
 *
 * The text scale is applied the way a phone applies it (a Text's size and line height times the scale, up to its own cap), since react-native-web has no font scale.
 * Set SHEET=<path.png> to leave the contact sheet of every case there. Needs a Chrome (ui/headlessChrome.ts); a machine with none says so and stands down.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import type { UpdatePhase } from "../../core/self-update/updater-core.ts";
import { chrome, measure, node, REQUIRE, shoot } from "../../ui/headlessChrome.ts";

// the language hook pulls in expo-localization, which needs a native runtime this browser test has none of
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));

const scaling = vi.hoisted(() => ({ scale: 1, dark: false }));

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
  return { ...web, Text: scaled(web.Text), useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: scaling.scale }) };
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
import { UpdateCardView } from "./UpdateCard.tsx";

const font = (file: string) => filePathOf(new URL(`../../../assets/fonts/${file}`, import.meta.url));
const FACES = `
@font-face{font-family:"Inter-Regular";src:url("file://${font("inter-regular.ttf")}")}
@font-face{font-family:"Inter-Medium";src:url("file://${font("inter-medium.ttf")}")}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:600}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:500}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:400}`;

const WIDTH = 390;
const GAP = 12;
type Case = { name: string; phase: UpdatePhase; progress?: number; error?: string };
const CASES: Case[] = [
  { name: "New version ready", phase: "available" },
  { name: "The update is downloaded", phase: "ready" },
  { name: "Allow to install", phase: "permission" },
  { name: "It didn't work", phase: "error", error: "The update didn't work." },
];
const COMBOS = [
  { dark: false, scale: 1 },
  { dark: true, scale: 1 },
  { dark: false, scale: 2 },
  { dark: true, scale: 2 },
];

function card(c: Case, combo: (typeof COMBOS)[number]) {
  scaling.scale = combo.scale;
  scaling.dark = combo.dark;
  const key = `${c.phase}-${combo.dark ? "dark" : "light"}-${combo.scale}x`;
  return createElement(
    WebView,
    {
      key,
      dataSet: { case: key, label: `${c.phase} · ${combo.dark ? "dark" : "light"} · ${combo.scale}x text` },
      style: { width: WIDTH, paddingHorizontal: GAP, paddingVertical: 10, backgroundColor: combo.dark ? "#0b0b0e" : "#f4f3f8" },
    },
    createElement(
      WebView,
      { dataSet: { card: "" }, style: { width: "100%" } },
      createElement(UpdateCardView, {
        phase: c.phase,
        app: "Sylo Dev",
        progress: c.progress ?? 0,
        error: c.error,
        build: 5187,
        onLater: () => {},
        onAction: () => {},
      }),
    ),
  );
}

type Probe = {
  case: string;
  buttons: { id: string; text: string; cut: boolean; lines: number; words: number; inside: boolean; broken: boolean; w: number }[];
};

function page(): string {
  // one render per combination, each with its own scale (the mocks read it while rendering)
  const parts = COMBOS.flatMap((combo) => CASES.map((c) => ({ c, combo })));
  const fragments = parts.map(({ c, combo }) => {
    AppRegistry.registerComponent("card", () => () => card(c, combo));
    const { element, getStyleElement } = AppRegistry.getApplication("card", {});
    return { body: renderToStaticMarkup(element), style: renderToStaticMarkup(getStyleElement()) };
  });
  const style = fragments.map((f) => f.style).join("");
  return `<!doctype html><meta charset=utf-8><style>${FACES}html,body{margin:0;background:#888}.sheet{display:grid;grid-template-columns:repeat(4,${WIDTH}px);gap:6px}.sheet>div{position:relative}#out{display:none}.tag{position:absolute;left:4px;top:0;font:10px monospace;color:#888;z-index:5}</style>${style}
<div class="sheet">${fragments.map((f) => f.body).join("")}</div><pre id="out"></pre>
<script>
document.querySelectorAll("[data-label]").forEach((el) => { const t = document.createElement("div"); t.className = "tag"; t.textContent = el.dataset.label; el.parentElement.insertBefore(t, el); });
document.fonts.ready.then(() => {
  const out = [];
  for (const root of document.querySelectorAll("[data-case]")) {
    const cardBox = root.querySelector("[data-card]").getBoundingClientRect();
    const buttons = [];
    for (const id of ["update-later", "update-action"]) {
      const b = root.querySelector('[data-testid="' + id + '"]');
      if (!b) continue;
      const label = [...b.querySelectorAll("div,span")].find((e) => e.childNodes.length === 1 && e.firstChild.nodeType === 3);
      const text = label.textContent;
      const cs = getComputedStyle(label);
      const range = document.createRange(); range.selectNodeContents(label);
      const rects = [...range.getClientRects()];
      const lines = new Set(rects.map((r) => Math.round(r.top))).size;
      const r = b.getBoundingClientRect();
      buttons.push({
        id, text, w: Math.round(r.width),
        cut: label.scrollWidth > label.clientWidth + 1 || (cs.textOverflow === "ellipsis" && label.scrollWidth > label.clientWidth) || label.textContent !== text,
        lines, words: text.split(" ").length,
        // a word is broken when the text needs more lines than it has words
        broken: lines > text.split(" ").length,
        inside: r.left >= cardBox.left - 1 && r.right <= cardBox.right + 1,
      });
    }
    out.push({ case: root.dataset.case, buttons });
  }
  document.getElementById("out").textContent = JSON.stringify(out);
});
</script>`;
}

describe("the update card's buttons, drawn in a real browser", () => {
  it("shows every label whole, in light and dark, at 1x and 2x text, at 390 pt", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("update-card.render: no browser; the render was skipped");
      return;
    }
    const html = page();
    if (node.env.DUMP) (node.getBuiltinModule("node:fs") as { writeFileSync(p: string, d: string): void }).writeFileSync(node.env.DUMP, html);
    const got = measure(chrome, html, WIDTH * 4 + 18, 900) as Probe[] | null;
    if (got === null) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
      console.warn("update-card.render: the browser did not draw the page; the render was skipped");
      return;
    }
    expect(got).toHaveLength(COMBOS.length * CASES.length);
    const sheet = node.env.SHEET;
    if (sheet) console.warn("sheet", shoot(chrome, html, WIDTH * 4 + 18, 760, sheet) === null ? "failed" : sheet);
    const bad = got.flatMap((g) => g.buttons.filter((b) => b.cut || b.broken || !b.inside).map((b) => `${g.case}: "${b.text}" (${JSON.stringify(b)})`));
    expect(bad, "buttons whose label is cut, broken inside a word or outside the card").toEqual([]);
    // every case that has an action drew one (the probe is not blind)
    expect(got.filter((g) => g.buttons.some((b) => b.id === "update-action"))).toHaveLength(COMBOS.length * CASES.length);
  }, 120_000);
});

// ── source guard: what keeps a button's label whole on a phone (the web above cannot show it: the cut was Android's text, laid out before Inter was in)

const fsr = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("a button's label is never cut", () => {
  const button = code(fsr.readFileSync(new URL("../../ui/Button.tsx", import.meta.url), "utf8"));
  it("sets no line limit on the label, so nothing ends in an ellipsis", () => {
    const label = button.match(/<Animated\.Text[\s\S]*?>\s*\{label\}/)?.[0] ?? "";
    expect(label, "the label's element was found").toContain("style=");
    expect(label).not.toContain("numberOfLines");
  });
  it('measures the label again once Inter is in (a label that hugs its words, drawn on a launch\'s first frame, was cut to "Inst…")', () => {
    expect(button).toMatch(/useFontsReady\(\)/);
    expect(button).toMatch(/key=\{fontsReady/);
  });
  it("hears of the faces being in from the session's font loading", () => {
    const bridge = code(fsr.readFileSync(new URL("../../session/SessionBridge.tsx", import.meta.url), "utf8"));
    expect(bridge).toMatch(/markFontsReady\(\)/);
  });
});
