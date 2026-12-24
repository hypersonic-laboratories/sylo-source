/**
 * An invite opened (InviteOpenScreen.tsx's view, what `/i` opens in a build with people), drawn by react-native-web from its state alone:
 *
 * - **Every state:** paste, a pasted link that isn't one, nothing to paste, checking, each reason a link shows no one (no longer valid, your own,
 *   couldn't check, try later, offline, open it on your phone, can't accept now, too many today, Stop all sharing, signed out, an older or a
 *   newer link), who invited you (Join / Not now), already connected (their page), joining, each reason Join didn't go through (try later,
 *   couldn't check with the name, your card first, can't accept now), the Terms first, joined with the family question, and joined after it.
 * - **VoiceOver and TalkBack:** the names and roles react-native-web writes: the headings, Join, the label answers ("Family, only you see
 *   this"), the question's group, the field, and the lines that change read as they change; in Korean and Spanish with no English left.
 * - **Largest text, phone and desktop:** drawn in a real browser at a phone's 390 pt and a desktop window's column (560), light and dark, at 1x
 *   and 2x text: no text is cut and nothing runs past the column. SHEET=<folder> leaves the contact sheets. Needs a Chrome (ui/headlessChrome.ts).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import { setLocale } from "../../i18n/index.ts";
import type { Locale } from "../../i18n/locales.ts";
import { chrome, measure, node, REQUIRE, shoot } from "../../ui/headlessChrome.ts";

const scaling = vi.hoisted(() => ({ scale: 1, dark: false, width: 390 }));

vi.mock("@/session/session", () => ({ useSession: () => undefined }));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("expo-clipboard", () => ({ getStringAsync: async () => "" }));
vi.mock("@/features/pairing/PairShell", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  // a phone's page: the words in the middle and the answers at the bottom, as the real shell places them
  return {
    PairShell: ({ children, footer, centered }: { children?: unknown; footer?: unknown; centered?: boolean }) =>
      h(
        web.View,
        { style: { paddingHorizontal: 16, minHeight: 700 } },
        h(web.View, { style: { flex: 1, justifyContent: centered ? "center" : "flex-start" } }, children as never),
        footer as never,
      ),
  };
});
vi.mock("@/state/onboarding", () => ({ useOnboarding: () => "hedgehog", usePersonName: () => undefined }));
vi.mock("@/features/settings/details/store", () => ({ useDetails: () => undefined }));
// a creature, wherever one were drawn: no question about a person shows one
vi.mock("@/presence/rig/Avatar", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return { Avatar: () => h(web.View, { testID: "creature" }) };
});
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("expo-router", () => ({
  router: { push: () => undefined, back: () => undefined, canGoBack: () => false, replace: () => undefined },
  useIsFocused: () => true,
}));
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
  // an entering or exiting builder: every step gives the builder again
  const builder: object = new Proxy({}, { get: () => () => builder });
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
    FadeIn: builder,
    FadeOut: builder,
  };
});
vi.mock("react-native-svg", () => ({}));
vi.mock("expo-linear-gradient", async () => {
  const { createElement: h } = await import("react");
  const { View } = await import("react-native-web");
  // painted, so a sheet shows the discs as a phone does
  return {
    LinearGradient: ({ colors, start: _start, end: _end, style, ...rest }: { colors: readonly string[]; start?: unknown; end?: unknown; style?: unknown }) =>
      h(View, { ...rest, style: [style, { backgroundImage: `linear-gradient(145deg, ${colors.join(", ")})` }] }),
  };
});
vi.mock("expo-symbols", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return { SymbolView: () => h(web.View, { style: { width: 22, height: 22, borderRadius: 11, backgroundColor: "#8a8a99" } }) };
});
vi.mock("../../../modules/sylo-clamp", () => ({ SyloClampText: null }));
vi.mock("../../design/haptics", () => ({ haptic: () => {} }));
vi.mock("../../design/useReducedMotion", () => ({
  useReducedMotion: () => true,
  useReduceTransparency: () => false,
  useAmbientMotion: () => false,
  announce: () => {},
}));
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
vi.mock("@/ui", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  const ButtonModule = await import("../../ui/Button");
  const typeset = await import("../../ui/typeset");
  const options = await import("../../ui/optionLayout");
  return {
    Text: (await import("../../ui/Text")).Text,
    Field: (await import("../../ui/Field")).Field,
    Button: (await import("../../ui/Button")).Button,
    PressableScale: (await import("../../ui/PressableScale")).PressableScale,
    EvenOptions: (await import("../../ui/EvenOptions")).EvenOptions,
    // the bones' light runs on the frame clock, which this test has none of: drawn as the named box a screen reader hears
    Skeleton: ({ label }: { label: string }) => h(web.View, { accessibilityLabel: label, accessibilityRole: "progressbar", style: { height: 60 } }),
    SkeletonText: () => null,
    labelWidth: options.labelWidth,
    narrowestWidth: options.narrowestWidth,
    lastWordsTogether: typeset.lastWordsTogether,
    Switch: () => null,
    FINE_POINTER: false,
    DeclineButton: (props: object) => h((ButtonModule as { Button: React.ElementType }).Button, { ...props, variant: "ghost", block: false }),
    // a sheet is the system's own layer: drawn here in place, as a dialog with its name
    DetailSheet: ({ label, children }: { label: string; children?: unknown }) => h(web.View, { role: "dialog", "aria-label": label }, children as never),
  };
});
vi.mock("@/ui/escape", () => ({ useEscape: () => undefined }));
// the person's Mepedia pages (the links' picker and offer): Mepedia's own source, read by the screens, not by their views
vi.mock("./use-person-pages", () => ({ usePersonPages: () => ({ pages: [], loading: false }) }));
vi.mock("./TermsSheet", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return { agreeToTerms: async () => true, TermsSheet: () => h(web.View, { role: "dialog", "aria-label": "We’ve updated our terms" }) };
});
vi.mock("@/features/settings/shell/dialog", () => ({ useWellFill: () => "#e9e9ee" }));
vi.mock("@/core/device/secure-screen", () => ({ useSecureScreen: () => undefined }));
vi.mock("react-native-keyboard-controller", async () => ({ KeyboardAwareScrollView: (await import("react-native-web")).ScrollView }));
vi.mock("@/dev/useDevScroll", () => ({ useDevScroll: () => undefined }));
vi.mock("@/nav/frame", () => ({ usePageColumn: () => ({}) }));
vi.mock("@/nav/PageTop", () => ({ pageTopInset: () => 0, popOr: () => undefined }));
vi.mock("@/nav/settings-links", () => ({ firstPageNeedsClose: () => false }));
vi.mock("@/nav/TabTitle", () => ({ ScrollEdge: () => null }));
vi.mock("@/nav/useScrollEdge", () => ({ useScrollEdge: () => ({}), withEdgeSizes: (x: unknown) => x }));
vi.mock("@/ui/list-place/PlaceList", () => ({ PlaceList: () => null }));
vi.mock("@/features/settings/SettingsHeader", () => ({ headerButton: {}, SettingsHeader: () => null }));
vi.mock("@/features/settings/shell/context", () => ({ closeSettings: () => undefined, useSettingsShell: () => ({ wide: false }) }));
vi.mock("@/features/settings/shell/tabs", () => ({ TAB_ROUTES: [] }));
// the page around the content is the router's: drawn here as a heading over the content, in a column of its own
vi.mock("@/features/settings/parts", async (original) => {
  const parts = await original<typeof import("../settings/parts")>();
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return {
    ...parts,
    SettingsPage: ({ title, children }: { title: string; children?: unknown }) =>
      h(web.View, null, h(web.Text, { role: "heading", "aria-level": 1 }, title), children as never),
  };
});

import { filePathOf } from "../../../test-support/file-path";
import { type InviteOpenProps, InviteOpenView } from "./InviteOpenScreen.tsx";
import type { InvitePhase, Inviter } from "./invite-stores.ts";
import { PageOfferView } from "./PageLinkParts.tsx";

const noop = () => {};
const SAM: Inviter = { account: "acct-sam", name: "Sam", creature: "fox", already: false, look: {} as Inviter["look"] };
const CONTACT = {
  id: "sam",
  account: "acct-sam",
  name: "Sam",
  creature: "fox" as const,
  label: "friends" as const,
  asked: { accepted: false, family: false, page: false },
  made: 0,
};

const ME = { account: "acct-me", name: "Hana Ito" };

type Case = { readonly name: string; readonly phase: InvitePhase; readonly more?: Partial<InviteOpenProps> };
const REFUSED = [
  "no_longer_valid",
  "own_invite",
  "unchecked",
  "try_later",
  "offline",
  "use_phone",
  "restricted",
  "rate_limited",
  "stopping",
  "signed_out",
  "invite_too_old",
  "unknown_invite_version",
] as const;
const CASES: readonly Case[] = [
  { name: "paste", phase: { kind: "empty" } },
  { name: "paste-old", phase: { kind: "empty" }, more: { typed: "https://x/i#1.a", typedReading: "invite_too_old" } },
  { name: "paste-nothing", phase: { kind: "empty" }, more: { nothingToPaste: true } },
  { name: "reading", phase: { kind: "reading" } },
  ...REFUSED.map((state) => ({ name: `refused-${state}`, phase: { kind: "refused", state } as InvitePhase })),
  { name: "ready", phase: { kind: "ready", inviter: SAM } },
  { name: "already", phase: { kind: "ready", inviter: { ...SAM, already: true, contactId: "sam" } } },
  { name: "joining", phase: { kind: "joining", inviter: SAM } },
  ...(["try_later", "unchecked", "no_card", "restricted"] as const).map((state) => ({
    name: `not-joined-${state}`,
    phase: { kind: "not_joined", inviter: SAM, state } as InvitePhase,
  })),
  { name: "terms", phase: { kind: "terms", inviter: SAM } },
  { name: "terms-look", phase: { kind: "terms" } },
  { name: "not-joined-terms_failed", phase: { kind: "not_joined", inviter: SAM, state: "terms_failed" } },
  { name: "joined-asking", phase: { kind: "joined", inviter: SAM, contact: CONTACT, asking: true }, more: { mine: ME } },
  { name: "joined-settling", phase: { kind: "joined", inviter: SAM, contact: { ...CONTACT, label: "family" }, asking: false }, more: { settling: true } },
  { name: "joined-no-card-yet", phase: { kind: "joined", inviter: SAM, contact: CONTACT, asking: true } },
  { name: "joined", phase: { kind: "joined", inviter: SAM, contact: { ...CONTACT, label: "family" }, asking: false } },
  // the one-time Mepedia offer, in the slot under the answered question (./PageLinkParts.tsx)
  {
    name: "joined-offer",
    phase: { kind: "joined", inviter: SAM, contact: { ...CONTACT, label: "family" }, asking: false },
    more: {
      next: createElement(PageOfferView, {
        centred: true,
        name: "Sam",
        page: { id: "s-1", name: "Sam Lee", ref: "person:SAM LEE", at: 1 },
        busy: false,
        error: undefined,
        onYes: noop,
        onNotThis: noop,
        onSkip: noop,
      }),
    },
  },
];

function view(c: Case) {
  return createElement(InviteOpenView, {
    phase: c.phase,
    answering: false,
    typed: "",
    typedReading: undefined,
    nothingToPaste: false,
    onType: noop,
    onPaste: noop,
    onJoin: noop,
    onAgain: noop,
    onLeave: noop,
    onTermsContinue: noop,
    onTermsLater: noop,
    onFamily: noop,
    onOpenPage: noop,
    onMakeCard: noop,
    ...c.more,
  });
}

function drawn(name: string, locale: Locale = "en"): string {
  const c = CASES.find((each) => each.name === name);
  if (c === undefined) throw new Error(name);
  setLocale(locale);
  try {
    return renderToStaticMarkup(view(c));
  } finally {
    setLocale("en");
  }
}
const words = (html: string): string =>
  html
    .replace(/<[^>]+>/gu, " ")
    .replace(/&#x27;|&#39;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/\s+/gu, " ");
const named = (html: string, label: string) => html.includes(`aria-label="${label}"`);
const heading = (html: string, text: string) => new RegExp(`role="heading"[^>]*>${text}<`).test(html);

describe("an invite opened, every state", () => {
  it("offers a paste, and says what a pasted link that isn't an invite is", () => {
    const html = drawn("paste");
    expect(heading(html, "Open an invite")).toBe(true);
    expect(named(html, "Invite link")).toBe(true);
    expect(words(html)).toContain("Paste an invite link");
    expect(drawn("paste-old")).toMatch(/aria-live="polite"[^>]*>This link is from an older Sylo\. Ask for a new link\.</);
    expect(words(drawn("paste-nothing"))).toContain("Nothing to paste. Copy the invite link first.");
  });

  it("says it's checking, and names no one until every check passed", () => {
    const html = drawn("reading");
    expect(named(html, "Checking the invite")).toBe(true);
    for (const state of REFUSED) {
      expect(words(drawn(`refused-${state}`)), state).not.toContain("Sam");
    }
  });

  it("says why each link shows no one, in one plain line, with Try again only where it may pass soon", () => {
    const line = (state: string) => words(drawn(`refused-${state}`));
    expect(line("no_longer_valid")).toContain("This invite is no longer valid. Ask for a new link.");
    expect(line("own_invite")).toContain("This is your own invite. Send it to someone you know.");
    expect(line("unchecked")).toContain("Ask the person who sent it for a new link.");
    expect(line("use_phone")).toContain("Open this link there.");
    expect(line("restricted")).toContain("You can’t accept invites right now.");
    expect(line("invite_too_old")).toContain("Ask for a new link.");
    expect(line("unknown_invite_version")).toContain("Update the app");
    expect(line("stopping")).toContain("Stop all sharing is still finishing.");
    expect(line("signed_out")).toContain("Sign in to Sylo first");
    for (const state of ["try_later", "offline", "stopping"]) expect(line(state), state).toContain("Try again");
    for (const state of ["no_longer_valid", "own_invite", "unchecked", "use_phone", "restricted"]) expect(line(state), state).not.toContain("Try again");
  });

  it("shows who invited you, with Join and Not now and the line to only join someone you know", () => {
    const html = drawn("ready");
    expect(heading(html, "Sam invited you")).toBe(true);
    expect(words(html)).toContain("Only join if you know Sam.");
    expect(named(html, "Join")).toBe(true);
    expect(named(html, "Not now")).toBe(true);
    expect(drawn("joining")).toMatch(/aria-busy="true"/);
  });

  it("says you're already connected, with their page", () => {
    const html = drawn("already");
    expect(heading(html, "You’re already connected to Sam")).toBe(true);
    expect(named(html, "Open their page")).toBe(true);
    expect(named(html, "Join")).toBe(false);
  });

  it("says why Join didn't go through: Try again, the name for a check that failed, the card first, or no Join at all", () => {
    expect(words(drawn("not-joined-try_later"))).toContain("Try again");
    // rule 51.1: a check that failed shows no name, even after a look that showed one
    expect(drawn("not-joined-unchecked")).toMatch(/role="alert"[^>]*>This invite couldn’t be checked\. Ask the person who sent it for a new link\.</);
    expect(named(drawn("not-joined-no_card"), "Make your card")).toBe(true);
    expect(drawn("not-joined-restricted")).toMatch(/aria-disabled="true"[^>]*aria-label="Join"|aria-label="Join"[^>]*aria-disabled="true"/);
  });

  it("puts the Terms sheet up over the invite, and over a look the Terms held back (no name yet)", () => {
    expect(named(drawn("terms"), "We’ve updated our terms")).toBe(true);
    const look = drawn("terms-look");
    expect(named(look, "We’ve updated our terms")).toBe(true);
    expect(words(look)).toContain("Agree to the updated Terms to join.");
    expect(words(look)).not.toContain("Sam");
    expect(words(drawn("not-joined-terms_failed"))).toContain("Your agreement to the Terms couldn’t be saved. Try again.");
  });

  it("says you're connected, with both people's discs, then asks once how you know them", () => {
    const html = drawn("joined-asking");
    expect(heading(html, "You’re connected")).toBe(true);
    expect(words(html)).toContain("You and Sam can now see each other’s cards.");
    expect(words(html)).toMatch(/\bHI\b.*\bS\b/);
    expect(words(drawn("joined-no-card-yet"))).not.toMatch(/\bHI\b/);
    expect(heading(html, "How do you know Sam\\?")).toBe(true);
    expect(words(html)).toContain("Only you see this.");
    expect(html).toMatch(/role="radiogroup"[^>]*aria-label="How you know Sam"|aria-label="How you know Sam"[^>]*role="radiogroup"/);
    for (const label of ["Friends", "Family", "Trusted"]) expect(named(html, `${label}, only you see this`), label).toBe(true);
    expect(named(html, "Skip")).toBe(true);
    const after = drawn("joined");
    expect(words(after)).not.toContain("How do you know Sam?");
    expect(named(after, "Done")).toBe(true);
  });

  it("keeps the three answers the same width in every language, on every phone's width and up to twice the text", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      return;
    }
    const cells: string[] = [];
    for (const locale of ["en", "es", "ko"] as const) {
      for (const width of [320, 375, 390, 402, 440]) {
        for (const scale of [1, 1.2, 1.4, 2]) {
          Object.assign(scaling, { width, scale });
          cells.push(`<div data-at="${locale} ${width} ${scale}x" style="width:${width}px">${drawn("joined-asking", locale)}</div>`);
        }
      }
    }
    Object.assign(scaling, { width: 390, scale: 1 });
    AppRegistry.registerComponent("answers", () => () => view(CASES[0] as Case));
    const style = renderToStaticMarkup(AppRegistry.getApplication("answers", {}).getStyleElement());
    const html = `<!doctype html><meta charset=utf-8><style>${FACES}html,body{margin:0}#out{display:none}</style>${style}${cells.join("")}<pre id="out"></pre>
<script>document.fonts.ready.then(() => {
  document.getElementById("out").textContent = JSON.stringify([...document.querySelectorAll("[data-at]")].map((at) => ({
    at: at.dataset.at,
    widths: [...at.querySelectorAll("[data-testid^=invite-label-]")].map((each) => Math.round(each.getBoundingClientRect().width)),
  })));
});</script>`;
    const got = measure(chrome, html, 500, 2000) as { at: string; widths: number[] }[] | null;
    if (got === null) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
      return;
    }
    expect(got).toHaveLength(60);
    expect(got.filter((each) => each.widths.length !== 3 || Math.max(...each.widths) - Math.min(...each.widths) > 1)).toEqual([]);
  }, 60_000);

  it("draws no creature in any state: beside a person's name it reads as their picture", () => {
    for (const each of CASES) expect(drawn(each.name), each.name).not.toContain("creature");
  });

  it("offers the Mepedia page once the question is answered, and Done only after the offer", () => {
    const html = drawn("joined-offer");
    const page = words(html);
    expect(page).toContain("Is this the Sam on your Sam Lee page?");
    expect(named(html, "Done")).toBe(false);
    // while the contacts are read, neither: Done never turns into the offer under a thumb
    expect(named(drawn("joined-settling"), "Done")).toBe(false);
    expect(named(html, "Yes, link the Sam Lee page")).toBe(true);
    expect(words(drawn("joined"))).not.toContain("Sam Lee page");
  });

  it("speaks Korean and Spanish with no English left", () => {
    for (const locale of ["ko", "es"] as const) {
      for (const name of ["ready", "joined-asking", "refused-no_longer_valid", "paste"]) {
        expect(words(drawn(name, locale)), `${name} ${locale}`).not.toMatch(
          /\b(?:invited you|Join|Not now|connected|How do you know|each other|no longer valid|Paste|invite link)\b/,
        );
      }
    }
    expect(named(drawn("joined-asking", "ko"), "가족, 나만 볼 수 있어요")).toBe(true);
  });
});

// ── phone and desktop widths, light and dark, 1x and 2x text, drawn in a browser

const font = (file: string) => filePathOf(new URL(`../../../assets/fonts/${file}`, import.meta.url));
const FACES = `
@font-face{font-family:"Inter-Regular";src:url("file://${font("inter-regular.ttf")}")}
@font-face{font-family:"Inter-Medium";src:url("file://${font("inter-medium.ttf")}")}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:600}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:500}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:400}`;
const COLUMN = 560;
const COMBOS = [390, 1280].flatMap((width) =>
  [
    { dark: false, scale: 1 },
    { dark: true, scale: 1 },
    { dark: false, scale: 2 },
  ].map((combo) => ({ ...combo, width })),
);
const SHOWN = ["paste", "refused-unchecked", "ready", "already", "not-joined-unchecked", "joined-asking", "joined-offer"];
type Probe = { case: string; past: string[]; cut: string[] };

function sheet(combo: (typeof COMBOS)[number]): string {
  const fragments = SHOWN.map((name) => {
    scaling.scale = combo.scale;
    scaling.dark = combo.dark;
    scaling.width = combo.width;
    const key = `${name}-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x`;
    const c = CASES.find((each) => each.name === name) as Case;
    AppRegistry.registerComponent(
      "invite",
      () => () =>
        createElement(
          WebView,
          {
            key,
            dataSet: { case: key },
            style: { width: Math.min(combo.width, COLUMN), paddingVertical: 16, backgroundColor: combo.dark ? "#0b0b0c" : "#f4f4f6" },
          },
          view(c),
        ),
    );
    const { element, getStyleElement } = AppRegistry.getApplication("invite", {});
    return { body: renderToStaticMarkup(element), style: renderToStaticMarkup(getStyleElement()) };
  });
  scaling.scale = 1;
  scaling.dark = false;
  scaling.width = 390;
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

describe("an invite opened, drawn in a real browser", () => {
  it("keeps every word inside the column with nothing cut, at a phone's width and a desktop's, light and dark, at 1x and 2x text", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("invite-open.render: no browser; the render was skipped");
      return;
    }
    const got: Probe[] = [];
    for (const combo of COMBOS) {
      const html = sheet(combo);
      const measured = measure(chrome, html, 1800, 2400) as Probe[] | null;
      if (measured === null) {
        expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
        console.warn("invite-open.render: the browser did not draw the page; the render was skipped");
        return;
      }
      got.push(...measured);
      if (node.env.SHEET) {
        const at = `${node.env.SHEET}/invite-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x.png`;
        console.warn("sheet", shoot(chrome, html, 1800, 2400, at) === null ? "failed" : at);
      }
    }
    expect(got).toHaveLength(SHOWN.length * COMBOS.length);
    expect(got.filter((g) => g.past.length > 0).map((g) => `${g.case}: ${g.past.join(" | ")}`)).toEqual([]);
    expect(got.filter((g) => g.cut.length > 0).map((g) => `${g.case}: ${g.cut.join(" | ")}`)).toEqual([]);
  }, 180_000);
});
