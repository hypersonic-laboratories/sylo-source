/**
 * About Sylo, drawn by react-native-web with the app's own rows and groups, its open-source list open: the notice a phone's build owes the MPL-2.0 files in
 * it, on phones alone, and every library's row. In a real browser (headless Chrome, Inter from the app's own files), at a phone's 390 and a desktop window's
 * settings column (560), light and dark, at 1x and 2x text, and at a narrow 320: nothing runs past its column and no word is cut. Set SHEET=<folder> to leave
 * a picture of each there. Needs a Chrome (ui/headlessChrome.ts); a machine with none says so.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";
import { chrome, measure, node, REQUIRE, shoot } from "../../ui/headlessChrome.ts";

const drawing = vi.hoisted(() => ({ scale: 1, dark: false, width: 390, os: "ios" }));

vi.mock("@/api/config", () => ({ MOCK: false }));
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/features/update/UpdatesGroup", () => ({ UpdatesGroup: () => null }));
vi.mock("./UpdateRow", () => ({ DesktopUpdatesGroup: () => null }));
vi.mock("./words", () => ({ VERSION: "1.0.0" }));
vi.mock("./links", () => ({ openSite: () => undefined }));
vi.mock("@/presence/clips", () => ({ clipAssets: { idle: { still: 0 } } }));
vi.mock("expo-image", () => ({ Image: () => null }));
// the list is behind a press, which no static page has: drawn open
vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  return { ...real, useState: (first: unknown) => real.useState(first === false ? true : first) };
});
vi.mock("react-native", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  const Text = ({ style, maxFontSizeMultiplier, ...rest }: { style?: unknown; maxFontSizeMultiplier?: number }) => {
    const sheet = (web as unknown as { StyleSheet: { flatten(style: unknown): object | undefined } }).StyleSheet;
    const flat = (sheet.flatten(style) ?? {}) as { fontSize?: number; lineHeight?: number };
    const k = maxFontSizeMultiplier ? Math.min(drawing.scale, maxFontSizeMultiplier) : drawing.scale;
    const next = { ...flat, fontSize: (flat.fontSize ?? 14) * k, ...(flat.lineHeight ? { lineHeight: flat.lineHeight * k } : {}) };
    return h(web.Text as React.ElementType, { ...rest, style: next });
  };
  const Platform = {
    get OS() {
      return drawing.os;
    },
    select: (choices: Record<string, unknown>) => choices.web ?? choices.default,
  };
  return { ...web, Text, Platform, useWindowDimensions: () => ({ width: drawing.width, height: 844, scale: 1, fontScale: drawing.scale }) };
});
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const rn = await import("react-native");
  const curve = () => () => 0;
  return {
    default: { View: web.View, Text: rn.Text },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {}, value }),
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
      const scheme = drawing.dark ? "dark" : "light";
      return {
        scheme,
        isDark: drawing.dark,
        colors: colors[scheme],
        elevation: Object.fromEntries(Object.entries(elevation).map(([k, v]) => [k, v[scheme]])),
        light: { glow: { cta: "", picked: "" }, signature: { colors: ["#000", "#fff"], locations: [0, 1] } },
        i: drawing.dark ? 1 : 0,
      };
    },
  };
});
// the barrel pulls in the picture registry, which only Metro resolves: the parts these rows use come from their own files
vi.mock("@/ui", async () => ({
  Text: (await import("../../ui/Text")).Text,
  PressableScale: (await import("../../ui/PressableScale")).PressableScale,
  Switch: () => null,
  FINE_POINTER: false,
  lastWordsTogether: (words: string) => words,
}));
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

vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("expo-router", () => ({ router: { push: () => undefined }, useLocalSearchParams: () => ({}), useNavigation: () => ({}), useRoute: () => ({}) }));
// the page around the groups is its header and its scrolling, neither of which is drawn here
vi.mock("./parts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./parts")>()),
  SettingsPage: (await import("react-native-web")).View,
}));

import { filePathOf } from "../../../test-support/file-path";
import { AboutScreen } from "./AboutScreen.tsx";
import { OPEN_SOURCE } from "./open-source.ts";

const words = (html: string): string =>
  html
    .replace(/<[^>]+>/gu, " ")
    .replace(/&#x27;|&#39;/gu, "'")
    .replace(/\s+/gu, " ");
const drawnOn = (os: string): string => {
  drawing.os = os;
  return words(renderToStaticMarkup(createElement(AboutScreen)));
};
const MPL = "Mozilla Public License, Version 2.0";

describe("About Sylo's notices and open-source list", () => {
  it("tells whoever has a phone's build of the MPL-2.0 files in it and where their source is, and no one else", () => {
    for (const os of ["ios", "android"]) {
      const page = drawnOn(os);
      expect(page).toContain(MPL);
      expect(page).toContain("To get their source code, open each one in the open-source licences below.");
    }
    expect(drawnOn("web")).not.toContain(MPL);
    // the iPhone's names nothing of the other's
    expect(drawnOn("ios")).not.toContain("Android glass");
  });

  it("has a row for every library, with its licence and version", () => {
    const page = drawnOn("ios");
    expect(OPEN_SOURCE.filter((each) => !page.includes(`${each.name} ${each.license} · ${each.version}`)).map((each) => each.name)).toEqual([]);
  });
});

const font = (file: string) => filePathOf(new URL(`../../../assets/fonts/${file}`, import.meta.url));
const FACES = ["Regular", "Medium", "SemiBold"]
  .map((face) => `@font-face{font-family:"Inter-${face}";src:url("file://${font(`inter-${face.toLowerCase()}.ttf`)}")}`)
  .join("");
const LOOKS = [
  { width: 390, dark: false, scale: 1 },
  { width: 390, dark: true, scale: 1 },
  { width: 390, dark: false, scale: 2 },
  { width: 320, dark: false, scale: 1 },
  { width: 560, dark: false, scale: 1 },
  { width: 560, dark: true, scale: 1 },
];

/** The page at one look, and a script that leaves in #out the words past its column and the words cut. */
function page(look: (typeof LOOKS)[number]): string {
  Object.assign(drawing, look, { os: "android" });
  const style = { width: look.width, padding: 16, backgroundColor: look.dark ? "#0b0b0c" : "#f4f4f6" };
  AppRegistry.registerComponent("about", () => () => createElement(WebView, { nativeID: "page", style }, createElement(AboutScreen)));
  const { element, getStyleElement } = AppRegistry.getApplication("about", {});
  return `<!doctype html><meta charset=utf-8><style>${FACES}html,body{margin:0}#out{display:none}</style>${renderToStaticMarkup(getStyleElement())}${renderToStaticMarkup(element)}<pre id="out"></pre>
<script>
document.fonts.ready.then(() => {
  const root = document.getElementById("page"), box = root.getBoundingClientRect(), past = [], cut = [];
  for (const el of root.querySelectorAll("*")) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1)) past.push(el.textContent.slice(0, 40));
    if (el.childNodes.length === 1 && el.firstChild.nodeType === 3 && el.scrollWidth > el.clientWidth + 1) cut.push(el.textContent.slice(0, 40));
  }
  document.getElementById("out").textContent = JSON.stringify({ past, cut });
});
</script>`;
}

describe("About Sylo, drawn in a real browser", () => {
  it("keeps every notice and row inside its column with nothing cut", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("AboutScreen.render: no browser; the render was skipped");
      return;
    }
    for (const look of LOOKS) {
      const html = page(look);
      const name = `${look.width}-${look.dark ? "dark" : "light"}-${look.scale}x`;
      const measured = measure(chrome, html, look.width, 1200);
      if (measured === null) {
        expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
        console.warn("AboutScreen.render: the browser did not draw the page; the render was skipped");
        return;
      }
      if (node.env.SHEET) {
        shoot(chrome, html, look.width, 1200, `${node.env.SHEET}/about-${name}.png`);
      }
      expect([name, measured]).toEqual([name, { past: [], cut: [] }]);
    }
  }, 120_000);
});
