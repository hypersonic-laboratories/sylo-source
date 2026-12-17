/**
 * The invite links' screen (InviteLinkScreen.tsx's view, what `/i` and `/g` open): what a screen reader is told, and how it draws at the largest text.
 *
 * - **VoiceOver and TalkBack:** react-native-web writes the names and roles a phone's screen reader reads (accessibilityLabel as aria-label, the
 *   heading's role, the live region of the line that says what a link read as), so the markup shows what each control is called, in English,
 *   Korean and Spanish.
 * - **Largest text:** drawn by react-native-web in a real browser (headless Chrome, Inter from the app's own files) at a phone's 390 pt width,
 *   at 1x and at 2x text (the largest the app's type scale follows), in each language and in light and dark: no text is cut or runs out of the
 *   screen, no word of a button's label or a line is broken across lines, and every control sits inside the screen. The text scale is applied
 *   the way a phone applies it (each Text's size and line height times the scale, up to its own cap), since react-native-web has no font scale.
 *   Set SHEET=<path.png> to leave the contact sheet of every case there. Needs a Chrome (ui/headlessChrome.ts); a machine with none says so
 *   and stands down.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import { setLocale } from "../../i18n/index.ts";
import type { Locale } from "../../i18n/locales.ts";
import { chrome, measure, node, REQUIRE, shoot } from "../../ui/headlessChrome.ts";
import type { InviteReading } from "./invite-link.ts";

// the language hook pulls in expo-localization, which needs a native runtime this test has none of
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
  const curve = () => () => 0;
  return {
    default: { View: web.View, Text: rn.Text },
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

// the screen's wiring around the view: the clipboard, the router and the pairing pages' shell, none of which this view reaches
vi.mock("expo-clipboard", () => ({ getStringAsync: async () => "" }));
vi.mock("expo-router", () => ({ router: { back: () => {}, canGoBack: () => false, replace: () => {} } }));
vi.mock("@/features/pairing/PairShell", () => ({ PairShell: ({ children }: { children?: unknown }) => children }));
// a build with people opens the real flow (./InviteOpenScreen.tsx, its own render test): this is the "coming" view of a build without
vi.mock("./InviteOpenScreen", () => ({ InviteOpenScreen: () => null }));
vi.mock("@/release", () => ({ RELEASE: { people: false } }));

import { filePathOf } from "../../../test-support/file-path";
import { type InviteKind, InviteLinkView } from "./InviteLinkScreen.tsx";

type Case = { readonly kind: InviteKind; readonly reading?: InviteReading; readonly nothingToPaste?: boolean };
const CASES: readonly Case[] = [
  { kind: "person" },
  { kind: "person", reading: "invite" },
  { kind: "person", reading: "unknown_invite_version" },
  { kind: "person", nothingToPaste: true },
  { kind: "group", reading: "groups_not_yet" },
];
const LOCALES: readonly Locale[] = ["en", "es", "ko"];
const noop = () => {};

function view(c: Case) {
  return createElement(InviteLinkView, {
    kind: c.kind,
    reading: c.reading,
    typed: "",
    nothingToPaste: c.nothingToPaste === true,
    onType: noop,
    onPaste: noop,
    onLeave: noop,
  });
}

function markup(c: Case, locale: Locale): string {
  setLocale(locale);
  try {
    return renderToStaticMarkup(view(c));
  } finally {
    setLocale("en");
  }
}

describe("what a screen reader is told", () => {
  it("names the field, the two buttons and the heading, and reads the line about the link as it changes", () => {
    const html = markup({ kind: "person", reading: "invite" }, "en");
    expect(html).toMatch(/role="heading"[^>]*>Invites are coming</);
    expect(html).toMatch(/<textarea[^>]*aria-label="Invite link"/);
    expect(html).toMatch(/role="button"[^>]*aria-label="Paste an invite link"|aria-label="Paste an invite link"[^>]*role="button"/);
    expect(html).toMatch(/role="button"[^>]*aria-label="Not now"|aria-label="Not now"[^>]*role="button"/);
    expect(html).toMatch(/aria-live="polite"[^>]*>This is an invite link\. It opens once invites are here, so keep it until then\.</);
  });

  it("says groups are coming on a group's link", () => {
    const html = markup({ kind: "group", reading: "groups_not_yet" }, "en");
    expect(html).toMatch(/role="heading"[^>]*>Groups are coming</);
    expect(html).toContain("That&#x27;s a group invite. Groups are coming.");
  });

  it("asks for a new link when the link is of the old form, in each language", () => {
    expect(markup({ kind: "person", reading: "invite_too_old" }, "en")).toContain(
      "This invite link is from an older Sylo. Ask the person who sent it for a new one.",
    );
    for (const locale of ["ko", "es"] as const) {
      expect(markup({ kind: "person", reading: "invite_too_old" }, locale).replace(/<[^>]*>/g, " ")).not.toMatch(/older Sylo|Ask the person/);
    }
  });

  it("says nothing about a link before there is one", () => {
    expect(markup({ kind: "person" }, "en")).not.toContain("aria-live");
  });

  it("speaks Korean and Spanish, names and all, with no English left", () => {
    const ko = markup({ kind: "person", reading: "malformed_invite" }, "ko");
    expect(ko).toContain('aria-label="초대 링크"');
    expect(ko).toContain('aria-label="초대 링크 붙여넣기"');
    expect(ko).toContain('aria-label="나중에"');
    expect(ko).toContain("초대 기능이 곧 나와요");
    const es = markup({ kind: "group", reading: "groups_not_yet" }, "es");
    expect(es).toContain('aria-label="Enlace de invitación"');
    expect(es).toContain("Los grupos llegan pronto");
    for (const html of [ko, es]) {
      expect(html.replace(/<[^>]*>/g, " ")).not.toMatch(/\b(?:Invite|invite|Paste|Not now|coming|link)\b/);
    }
  });
});

// ── the largest text, drawn in a browser

const font = (file: string) => filePathOf(new URL(`../../../assets/fonts/${file}`, import.meta.url));
const FACES = `
@font-face{font-family:"Inter-Regular";src:url("file://${font("inter-regular.ttf")}")}
@font-face{font-family:"Inter-Medium";src:url("file://${font("inter-medium.ttf")}")}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:600}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:500}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:400}`;

const WIDTH = 390;
const GUTTER = 12;
const COMBOS = [
  { dark: false, scale: 1 },
  { dark: true, scale: 2 },
];

function card(c: Case, locale: Locale, combo: (typeof COMBOS)[number]) {
  scaling.scale = combo.scale;
  scaling.dark = combo.dark;
  const key = `${c.kind}-${c.reading ?? (c.nothingToPaste ? "nothing" : "none")}-${locale}-${combo.dark ? "dark" : "light"}-${combo.scale}x`;
  return createElement(
    WebView,
    {
      key,
      dataSet: { case: key, label: key },
      style: { width: WIDTH, paddingHorizontal: GUTTER, paddingVertical: 16, backgroundColor: combo.dark ? "#0b0b0e" : "#f4f3f8" },
    },
    createElement(WebView, { dataSet: { screen: "" }, style: { width: "100%" } }, view(c)),
  );
}

type Probe = { case: string; bad: string[]; buttons: number; texts: number };

function page(): string {
  const parts = COMBOS.flatMap((combo) => LOCALES.flatMap((locale) => CASES.map((c) => ({ c, locale, combo }))));
  const fragments = parts.map(({ c, locale, combo }) => {
    setLocale(locale);
    try {
      AppRegistry.registerComponent("invite", () => () => card(c, locale, combo));
      const { element, getStyleElement } = AppRegistry.getApplication("invite", {});
      return { body: renderToStaticMarkup(element), style: renderToStaticMarkup(getStyleElement()) };
    } finally {
      setLocale("en");
    }
  });
  const style = fragments.map((f) => f.style).join("");
  return `<!doctype html><meta charset=utf-8><style>${FACES}html,body{margin:0;background:#888}.sheet{display:grid;grid-template-columns:repeat(5,${WIDTH}px);gap:6px;align-items:start}.sheet>div{position:relative}#out{display:none}.tag{position:absolute;left:4px;top:0;font:10px monospace;color:#888;z-index:5}</style>${style}
<div class="sheet">${fragments.map((f) => f.body).join("")}</div><pre id="out"></pre>
<script>
document.querySelectorAll("[data-label]").forEach((el) => { const t = document.createElement("div"); t.className = "tag"; t.textContent = el.dataset.label; el.parentElement.insertBefore(t, el); });
const HANGUL = /[\\u1100-\\u11ff\\u3130-\\u318f\\uac00-\\ud7af]/;
document.fonts.ready.then(() => {
  const out = [];
  for (const root of document.querySelectorAll("[data-case]")) {
    const screen = root.querySelector("[data-screen]").getBoundingClientRect();
    const bad = [];
    const inside = (r) => r.left >= screen.left - 1 && r.right <= screen.right + 1;
    const leaves = [...root.querySelectorAll("div,span")].filter((e) => e.childNodes.length === 1 && e.firstChild.nodeType === 3 && e.textContent.trim() !== "");
    for (const label of leaves) {
      const text = label.textContent;
      if (label.scrollWidth > label.clientWidth + 1) bad.push("cut: " + text);
      if (!inside(label.getBoundingClientRect())) bad.push("outside: " + text);
      // a word broken across two lines draws as two boxes (Hangul breaks between syllables on the web, as it may on a phone, so it is left out)
      const re = /\\S+/g; let m;
      while ((m = re.exec(text))) {
        if (HANGUL.test(m[0])) continue;
        const range = document.createRange(); range.setStart(label.firstChild, m.index); range.setEnd(label.firstChild, m.index + m[0].length);
        if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) bad.push("broken word: " + m[0]);
      }
    }
    const buttons = [...root.querySelectorAll('[data-testid="invite-link-paste"],[data-testid="invite-link-leave"],[data-testid="invite-link-field"]')];
    for (const b of buttons) if (!inside(b.getBoundingClientRect())) bad.push("control outside: " + b.dataset.testid);
    out.push({ case: root.dataset.case, bad, buttons: buttons.length, texts: leaves.length });
  }
  document.getElementById("out").textContent = JSON.stringify(out);
});
</script>`;
}

describe("the invite screen at the largest text, drawn in a real browser", () => {
  it("cuts no text, breaks no word and keeps every control inside a 390 pt screen, at 1x and 2x, in each language", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("invite-link.render: no browser; the render was skipped");
      return;
    }
    const html = page();
    const got = measure(chrome, html, WIDTH * 5 + 30, 1400) as Probe[] | null;
    if (got === null) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
      console.warn("invite-link.render: the browser did not draw the page; the render was skipped");
      return;
    }
    const sheet = node.env.SHEET;
    if (sheet) console.warn("sheet", shoot(chrome, html, WIDTH * 5 + 30, 4000, sheet) === null ? "failed" : sheet);
    expect(got).toHaveLength(COMBOS.length * LOCALES.length * CASES.length);
    expect(got.flatMap((g) => g.bad.map((problem) => `${g.case}: ${problem}`))).toEqual([]);
    // every case drew its field and both buttons, and its words (the probe is not blind)
    expect(got.filter((g) => !(g.buttons === 3 && g.texts >= 3))).toEqual([]);
  }, 120_000);
});
