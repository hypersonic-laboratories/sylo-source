/**
 * "Remove and lock out" on a device's page (./LockOut.tsx), each step of it, with the app's own rows and groups (./parts), and the note
 * the device list keeps afterwards. As for the signed-out screen (features/signed-out/signed-out.render.test.ts) drawn by react-native-web in a real browser (headless Chrome, Inter from the app's own files), at a phone's
 * 390 pt and a desktop window's 1280 pt, in light and dark, at 1x and 2x text (the largest the phones offer, applied as a phone applies it): the title is a heading
 * that never runs out of its column, the button's label shows whole and the button sits inside the column, and on a wide window the column keeps its reading width.
 * Set SHEET=<path.png> to leave the contact sheet of every case there. Needs a Chrome (ui/headlessChrome.ts); a machine with none says so and stands down.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import { chrome, measure, node, REQUIRE, shoot } from "../../ui/headlessChrome.ts";

// the language hook pulls in expo-localization, which needs a native runtime this browser test has none of
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
// what the gate reads around the view, which this test does not draw
vi.mock("../../session/session", () => ({ useSession: () => undefined, signedOutRoute: () => "/sign-in" }));
vi.mock("expo-router", () => ({ router: { replace: () => undefined } }));
vi.mock("../../state/storage", () => ({ kv: { getString: () => undefined, set: () => undefined, remove: () => undefined } }));
vi.mock("../../state/onboarding", () => ({ useOnboardingOver: () => true }));
vi.mock("../../core/platform/storage", () => ({
  deviceStore: () => ({ get: async () => undefined, set: async () => undefined, delete: async () => undefined }),
}));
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

vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
// the barrel pulls in the picture registry, which only Metro resolves: the parts these rows use come from their own files
vi.mock("@/ui", async () => ({
  Text: (await import("../../ui/Text")).Text,
  Field: (await import("../../ui/Field")).Field,
  PressableScale: (await import("../../ui/PressableScale")).PressableScale,
  Switch: () => null,
  FINE_POINTER: false,
  lastWordsTogether: (words: string) => words,
}));
vi.mock("@/core/device/secure-screen", () => ({ useSecureScreen: () => undefined }));
vi.mock("react-native-keyboard-controller", async () => ({ KeyboardAwareScrollView: (await import("react-native-web")).ScrollView }));
vi.mock("@/dev/useDevScroll", () => ({ useDevScroll: () => undefined }));
vi.mock("@/nav/frame", () => ({ usePageColumn: () => ({}) }));
vi.mock("@/nav/PageTop", () => ({ pageTopInset: () => 0, popOr: () => undefined }));
vi.mock("@/nav/settings-links", () => ({ firstPageNeedsClose: () => false }));
vi.mock("@/nav/TabTitle", () => ({ ScrollEdge: () => null }));
vi.mock("@/nav/useScrollEdge", () => ({ useScrollEdge: () => ({}), withEdgeSizes: (x: unknown) => x }));
vi.mock("@/ui/list-place/PlaceList", () => ({ PlaceList: () => null }));
vi.mock("./SettingsHeader", () => ({ headerButton: {}, SettingsHeader: () => null }));
vi.mock("./shell/context", () => ({ closeSettings: () => undefined, useSettingsShell: () => ({ wide: false }) }));
vi.mock("./shell/tabs", () => ({ TAB_ROUTES: [] }));

import { filePathOf } from "../../../test-support/file-path";
import { LockOutPanel, LockOutRow, NewWords } from "./LockOut.tsx";
import { LockOutFlow, type LockOutSnapshot } from "./lock-out.ts";

const font = (file: string) => filePathOf(new URL(`../../../assets/fonts/${file}`, import.meta.url));
const FACES = `
@font-face{font-family:"Inter-Regular";src:url("file://${font("inter-regular.ttf")}")}
@font-face{font-family:"Inter-Medium";src:url("file://${font("inter-medium.ttf")}")}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:600}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:500}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:400}`;

const WORDS = Array.from({ length: 24 }, (_, index) => ["harvest", "ox", "extraordinary", "sun"][index % 4] ?? "sun");
const BIOMETRIC = { can: true, way: "biometric", words: "ask" } as const;
const base = { standing: BIOMETRIC, text: "", makesNew: false } as const;
const CASES: { name: string; snapshot: LockOutSnapshot; row?: true }[] = [
  { name: "row", snapshot: { ...base, step: "closed" }, row: true },
  { name: "row-blocked", snapshot: { ...base, step: "closed", standing: { can: false, why: "no_signer" } }, row: true },
  { name: "asking", snapshot: { ...base, step: "asking" } },
  {
    name: "confirm-typed",
    snapshot: { ...base, step: "confirming", text: WORDS.join(" "), problem: "Those aren't this account's recovery words. Check them and try again." },
  },
  { name: "confirm-new", snapshot: { ...base, step: "confirming", makesNew: true } },
  { name: "confirm-words", snapshot: { ...base, step: "confirming", standing: { can: true, way: "words" } } },
  { name: "working", snapshot: { ...base, step: "working" } },
  { name: "done-words", snapshot: { ...base, step: "done", result: { state: "done", words: WORDS } } },
  { name: "done-lost", snapshot: { ...base, step: "done", result: { state: "pending", wordsLost: true } } },
];
const COMBOS = [390, 1280].flatMap((width) =>
  [
    { dark: false, scale: 1 },
    { dark: true, scale: 1 },
    { dark: false, scale: 2 },
  ].map((combo) => ({ ...combo, width })),
);
/** The settings column on a wide window: the page's own reading width. */
const COLUMN = 560;

function screen(c: (typeof CASES)[number], combo: (typeof COMBOS)[number]) {
  scaling.scale = combo.scale;
  scaling.dark = combo.dark;
  scaling.width = combo.width;
  const key = `${c.name}-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x`;
  const flow = new LockOutFlow(() => ({ standing: async () => BIOMETRIC, lockOut: async () => ({ ok: false, code: "unused" }), seenWords: () => undefined }));
  const inner =
    c.name === "done-words"
      ? [
          createElement(LockOutPanel, { key: "panel", flow, snapshot: c.snapshot }),
          createElement(NewWords, { key: "card", words: WORDS, note: "Write them down and keep them somewhere safe." }),
        ]
      : [createElement(c.row ? LockOutRow : LockOutPanel, { key: "panel", flow, snapshot: c.snapshot })];
  return createElement(
    WebView,
    { key, dataSet: { case: key }, style: { width: Math.min(combo.width, COLUMN), padding: 16, backgroundColor: combo.dark ? "#0b0b0c" : "#f4f4f6" } },
    inner,
  );
}

type Probe = { case: string; past: string[]; headingInset: number | null; cells: number; cellWidths: number[]; cut: string[] };

function page(parts: { c: (typeof CASES)[number]; combo: (typeof COMBOS)[number] }[]): string {
  const fragments = parts.map(({ c, combo }) => {
    AppRegistry.registerComponent("screen", () => () => screen(c, combo));
    const { element, getStyleElement } = AppRegistry.getApplication("screen", {});
    return { body: renderToStaticMarkup(element), style: renderToStaticMarkup(getStyleElement()) };
  });
  // the sheet react-native-web hands back grows with every screen drawn, so the last one holds every rule: one copy keeps the page small
  // enough for the browser's answer to come back whole
  const style = fragments.at(-1)?.style ?? "";
  return `<!doctype html><meta charset=utf-8><style>${FACES}html,body{margin:0;background:#888}.sheet{display:flex;flex-wrap:wrap;gap:6px;align-items:flex-start}.sheet>div{flex:0 0 auto}#out{display:none}</style>${style}
<div class="sheet">${fragments.map((f) => f.body).join("")}</div><pre id="out"></pre>
<script>
document.fonts.ready.then(() => {
  const out = [];
  for (const root of document.querySelectorAll("[data-case]")) {
    const box = root.getBoundingClientRect();
    const past = [], cut = [];
    for (const el of root.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1)) past.push(el.textContent.slice(0, 30));
      const leaf = el.childNodes.length === 1 && el.firstChild.nodeType === 3;
      if (leaf && el.scrollWidth > el.clientWidth + 1) cut.push(el.textContent.slice(0, 30));
    }
    const heading = root.querySelector('[role="heading"]');
    const cells = [...root.querySelectorAll("div")].filter((e) => /^\\d+$/.test(e.firstChild && e.firstChild.textContent) && e.children.length === 2);
    out.push({
      case: root.dataset.case,
      past, cut,
      headingInset: heading ? Math.round(heading.getBoundingClientRect().left - box.left) : null,
      cells: cells.length,
      cellWidths: [...new Set(cells.map((e) => Math.round(e.getBoundingClientRect().width)))],
    });
  }
  document.getElementById("out").textContent = JSON.stringify(out);
});
</script>`;
}

describe("Remove and lock out, drawn in a real browser", () => {
  it("keeps every step inside its column with nothing cut, its headings inset as its rows are, and the 24 words in an even grid", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("lock-out.render: no browser; the render was skipped");
      return;
    }
    const parts = COMBOS.flatMap((combo) => CASES.map((c) => ({ c, combo })));
    const html = page(parts);
    if (node.env.DUMP) (node.getBuiltinModule("node:fs") as { writeFileSync(p: string, d: string): void }).writeFileSync(node.env.DUMP, html);
    const got = measure(chrome, html, 1400, 4200) as Probe[] | null;
    if (got === null) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
      console.warn("lock-out.render: the browser did not draw the page; the render was skipped");
      return;
    }
    expect(got).toHaveLength(parts.length);
    const sheet = node.env.SHEET;
    if (sheet) console.warn("sheet", shoot(chrome, html, 1400, 4200, sheet) === null ? "failed" : sheet);
    expect(
      got.filter((g) => g.past.length > 0).map((g) => `${g.case}: ${g.past.join(" | ")}`),
      "something runs past its column",
    ).toEqual([]);
    expect(
      got.filter((g) => g.cut.length > 0).map((g) => `${g.case}: ${g.cut.join(" | ")}`),
      "words cut",
    ).toEqual([]);
    // a step's heading starts where its rows' words do: the page's 16 and the group's own 16
    const steps = got.filter((g) => g.headingInset !== null);
    expect(steps.length).toBeGreaterThan(0);
    expect(
      steps.filter((g) => (g.headingInset ?? 0) < 32).map((g) => `${g.case}: ${g.headingInset}`),
      "a heading flush to its card's edge",
    ).toEqual([]);
    // the new words: 24 cells (48 where the panel and the list's card both show them), every cell one width, so the grid's last row is full
    const grids = got.filter((g) => g.cells > 0);
    expect(grids.length).toBe(COMBOS.length);
    expect(
      grids.filter((g) => g.cells % 24 !== 0 || g.cellWidths.length > 2).map((g) => `${g.case}: ${g.cells} cells, widths ${g.cellWidths}`),
      "an uneven grid",
    ).toEqual([]);
  }, 120_000);
});
