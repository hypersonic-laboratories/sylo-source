/**
 * The delete card, drawn by react-native-web with the app's own parts: for a plan bought through Apple that renews, it says Apple keeps charging until
 * it is cancelled there, with the way to Apple's subscriptions, above the hold (and above Keep my account while a deletion waits); the hold stays, so
 * the deletion goes ahead. Nothing is said for a web plan, a cancelled Apple plan or no plan. In a real browser (headless Chrome, Inter from the app's
 * own files), at a phone's 390 pt and a desktop window's 1280 pt (the settings column, 560), light and dark, at 1x and 2x text, and at a narrow 320 pt:
 * nothing runs past its column and no word is cut. Set SHEET=<folder> to leave the contact sheets there.
 * Needs a Chrome (ui/headlessChrome.ts); a machine with none says so.
 */
import type { OpenBillingState, SubscriptionSummary } from "@sylo/protocol/api/billing";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import { chrome, measure, node, REQUIRE, shoot } from "../../ui/headlessChrome.ts";

const scaling = vi.hoisted(() => ({ scale: 1, dark: false, width: 390 }));
const now = vi.hoisted(() => ({
  billing: { kind: "closed" } as { kind: "closed" } | { kind: "open"; state: unknown },
  snapshot: { status: "none" } as Record<string, unknown>,
}));

vi.mock("@/core/billing/use-billing", () => ({
  useBilling: () => ({ billing: now.billing, unread: false, reread: async () => now.billing, show: () => undefined }),
}));
vi.mock("@/core/deletion/use-deletion", () => ({
  useDeletion: () => ({ snapshot: now.snapshot, ask: async () => ({ ok: true }), cancel: async () => ({ ok: true }) }),
}));
vi.mock("@/core/billing/apple/live", () => ({ appleDeps: () => ({}), appleInbox: {} }));
vi.mock("@/core/links/open-url", () => ({ openPage: async () => true, openSystem: async () => true }));
vi.mock("@/session/session", () => ({ useSession: () => undefined }));
vi.mock("@/features/chat/approval/HoldToConfirm", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return {
    HoldToConfirm: ({ label }: { label: string }) =>
      h(
        web.View,
        { style: { minHeight: 52, borderRadius: 26, backgroundColor: "#d9d9de", justifyContent: "center", alignItems: "center" } },
        h(web.Text, null, label),
      ),
  };
});
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("expo-router", () => ({ router: { push: () => undefined } }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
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
      return {
        scheme,
        isDark: scaling.dark,
        colors: colors[scheme],
        elevation: Object.fromEntries(Object.entries(elevation).map(([k, v]) => [k, v[scheme]])),
        light: { glow: { cta: "", picked: "" } },
        i: scaling.dark ? 1 : 0,
      };
    },
  };
});
vi.mock("@/ui", async () => ({
  Text: (await import("../../ui/Text")).Text,
  Field: (await import("../../ui/Field")).Field,
  Button: (await import("../../ui/Button")).Button,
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
// the page around the card is the router's: the card is drawn with the page's own groups and lines, in a column of its own
vi.mock("./parts", async (original) => ({ ...(await original<typeof import("./parts")>()), SettingsPage: ({ children }: { children?: unknown }) => children }));

import { filePathOf } from "../../../test-support/file-path";
import { DeleteAccountScreen } from "./DeleteAccountScreen.tsx";

const DUE = Date.UTC(2026, 11, 20, 18);
const sub = (fields: Partial<SubscriptionSummary> = {}): SubscriptionSummary => ({
  status: "active",
  periodEnd: DUE,
  cancelAtPeriodEnd: false,
  source: "apple",
  renewsAs: null,
  alsoLive: null,
  ...fields,
});
const open = (subscription: SubscriptionSummary | null): { kind: "open"; state: OpenBillingState } => ({
  kind: "open",
  state: { open: true, plan: subscription === null ? "free" : "plus", offers: { plus_month: null, pro_month: null }, subscription, code: null },
});

type Case = { name: string; billing: typeof now.billing; snapshot: Record<string, unknown> };
const CASES: Case[] = [
  { name: "apple", billing: open(sub()), snapshot: { status: "none" } },
  { name: "apple-waiting", billing: open(sub()), snapshot: { status: "pending", requested: DUE - 7 * 86_400_000, due: DUE, started: false } },
  { name: "twice", billing: open(sub({ source: "stripe", alsoLive: "apple" })), snapshot: { status: "none" } },
  { name: "apple-ending", billing: open(sub({ cancelAtPeriodEnd: true })), snapshot: { status: "none" } },
  { name: "web", billing: open(sub({ source: "stripe" })), snapshot: { status: "none" } },
  { name: "free", billing: open(null), snapshot: { status: "none" } },
  { name: "closed", billing: { kind: "closed" }, snapshot: { status: "none" } },
];

function drawn(c: Case): string {
  now.billing = c.billing;
  now.snapshot = c.snapshot;
  return renderToStaticMarkup(createElement(DeleteAccountScreen));
}
const words = (html: string): string =>
  html
    .replace(/<[^>]+>/gu, " ")
    .replace(/&#x27;|&#39;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/\s+/gu, " ");
const named = (name: string): Case => CASES.find((c) => c.name === name) as Case;
const LINE = "Your plan was bought through Apple, and deleting your account doesn’t cancel it. Apple keeps charging until you cancel it in your Apple account.";

describe("the delete card", () => {
  it("says Apple keeps charging for an Apple plan that renews, with the way to Apple's subscriptions, above a hold that stays", () => {
    const page = words(drawn(named("apple")));
    expect(page).toContain(LINE);
    expect(page).toContain("Manage in your Apple account");
    expect(page).toContain("Hold to delete your account");
    expect(page.indexOf(LINE)).toBeLessThan(page.indexOf("Hold to delete your account"));
    expect(page.indexOf(LINE)).toBeGreaterThan(page.indexOf("Permanently deletes everything"));
  });

  it("says it while a deletion waits, above Keep my account", () => {
    const page = words(drawn(named("apple-waiting")));
    expect(page).toContain(LINE);
    expect(page).toContain("Keep my account");
    // the button is the last "Keep my account": the line above it also names it
    expect(page.indexOf(LINE)).toBeLessThan(page.lastIndexOf("Keep my account"));
    expect(page.indexOf(LINE)).toBeGreaterThan(page.indexOf("Until then everything stays"));
  });

  it("says it for an Apple plan live beside a web plan", () => {
    expect(words(drawn(named("twice")))).toContain(LINE);
  });

  it("says nothing of Apple for a cancelled Apple plan, a web plan, no plan or billing closed", () => {
    for (const name of ["apple-ending", "web", "free", "closed"]) {
      const page = words(drawn(named(name)));
      expect(page, name).not.toContain("Apple");
      expect(page, name).toContain("Hold to delete your account");
    }
  });
});

const font = (file: string) => filePathOf(new URL(`../../../assets/fonts/${file}`, import.meta.url));
const FACES = `
@font-face{font-family:"Inter-Regular";src:url("file://${font("inter-regular.ttf")}")}
@font-face{font-family:"Inter-Medium";src:url("file://${font("inter-medium.ttf")}")}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:600}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:500}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:400}`;
const COMBOS = [390, 1280]
  .flatMap((width) =>
    [
      { dark: false, scale: 1 },
      { dark: true, scale: 1 },
      { dark: false, scale: 2 },
    ].map((combo) => ({ ...combo, width })),
  )
  .concat([{ dark: false, scale: 1, width: 320 }]);
const COLUMN = 560;
type Probe = { case: string; past: string[]; cut: string[] };

function page(combo: (typeof COMBOS)[number]): string {
  const fragments = CASES.slice(0, 3).map((c) => {
    scaling.scale = combo.scale;
    scaling.dark = combo.dark;
    scaling.width = combo.width;
    now.billing = c.billing;
    now.snapshot = c.snapshot;
    const key = `${c.name}-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x`;
    AppRegistry.registerComponent(
      "screen",
      () => () =>
        createElement(
          WebView,
          { key, dataSet: { case: key }, style: { width: Math.min(combo.width, COLUMN), padding: 16, backgroundColor: combo.dark ? "#0b0b0c" : "#f4f4f6" } },
          createElement(DeleteAccountScreen),
        ),
    );
    const { element, getStyleElement } = AppRegistry.getApplication("screen", {});
    return { body: renderToStaticMarkup(element), style: renderToStaticMarkup(getStyleElement()) };
  });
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
    out.push({ case: root.dataset.case, past, cut });
  }
  document.getElementById("out").textContent = JSON.stringify(out);
});
</script>`;
}

describe("the delete card, drawn in a real browser", () => {
  it("keeps Apple's line and its button inside the column with nothing cut, at a phone's width and a desktop's, light and dark, at 1x and 2x text", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("DeleteAccountScreen.render: no browser; the render was skipped");
      return;
    }
    const got: Probe[] = [];
    for (const combo of COMBOS) {
      const html = page(combo);
      const measured = measure(chrome, html, 1800, 1600) as Probe[] | null;
      if (measured === null) {
        expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
        console.warn("DeleteAccountScreen.render: the browser did not draw the page; the render was skipped");
        return;
      }
      got.push(...measured);
      if (node.env.SHEET) {
        const at = `${node.env.SHEET}/delete-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x.png`;
        console.warn("sheet", shoot(chrome, html, 1800, 1600, at) === null ? "failed" : at);
      }
    }
    expect(got).toHaveLength(3 * COMBOS.length);
    expect(got.filter((g) => g.past.length > 0).map((g) => `${g.case}: ${g.past.join(" | ")}`)).toEqual([]);
    expect(got.filter((g) => g.cut.length > 0).map((g) => `${g.case}: ${g.cut.join(" | ")}`)).toEqual([]);
  }, 120_000);
});
