/**
 * The Mepedia links (./PageLinkParts.tsx, ./PageContactChip.tsx), drawn by react-native-web with the app's own parts from their state alone:
 *
 * - **Every state:** the one-time offer in the Sylo's voice (and on People, above the contacts); a contact's Mepedia group with its page
 *   linked (open, Unlink), linked to a page this device doesn't have, nothing linked (Link a page), and a web device's (no Unlink, and no
 *   group at all with nothing linked); the picker with a page another contact has, and with no person pages; the chip on a person page, and
 *   a web device's chip with no Unlink.
 * - **VoiceOver and TalkBack:** Yes names the page, Unlink names the page or the contact, the picker's rows say which page they link, the
 *   chip is a link to the contact's page. In Korean and Spanish too, with no English left.
 * - **Largest text, phone and desktop:** drawn in a real browser at 390 pt and the desktop's 560 column, light and dark, at 1x and 2x text:
 *   no text is cut and nothing runs past the column. Set SHEET=<folder> to leave the contact sheets there.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import type { PeopleContact } from "../../core/people/contact-store.ts";
import { setLocale } from "../../i18n/index.ts";
import type { Locale } from "../../i18n/locales.ts";
import { chrome, measure, node, REQUIRE, shoot } from "../../ui/headlessChrome.ts";

const scaling = vi.hoisted(() => ({ scale: 1, dark: false, width: 390 }));

// the computer's name comes from the chat's device list, as the chat names it
vi.mock("@/features/chat/use-home-chat", () => ({ useComputerName: () => "your computer" }));
vi.mock("@/session/session", () => ({ useSession: () => undefined }));
vi.mock("@/state/onboarding", () => ({ useOnboarding: () => "hedgehog", usePersonName: () => undefined }));
vi.mock("@/features/settings/details/store", () => ({ useDetails: () => undefined }));
vi.mock("@/presence/rig/Avatar", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return { Avatar: ({ size }: { size: number }) => h(web.View, { style: { width: size, height: size, borderRadius: size / 2, backgroundColor: "#c9b8a6" } }) };
});
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("expo-router", () => ({ router: { push: () => undefined, back: () => undefined, canGoBack: () => false, replace: () => undefined } }));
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
import { type ContactState, ContactView } from "./ContactScreen.tsx";
import { PageChipView } from "./PageContactChip.tsx";
import { PageOfferView, PagePicker } from "./PageLinkParts.tsx";
import { type PeopleActs, PeopleView } from "./PeopleScreen.tsx";
import { type PersonPage, personPages } from "./page-link.ts";
import { peoplePage } from "./people-model.ts";

const NOW = Date.UTC(2026, 11, 16, 18);
const DAY = 86_400_000;
const noop = () => {};

function contact(fields: Partial<PeopleContact> & { id: string }): PeopleContact {
  return { account: `acct-${fields.id}`, creature: "fox", label: "friends", asked: { accepted: true, family: true, page: false }, made: NOW - DAY, ...fields };
}

const PAGES: PersonPage[] = personPages(
  [
    { id: "s-1", kind: "person", name: "Jack Smith", at: 3 },
    { id: "s-2", kind: "person", name: "Jackie Chen", at: 2 },
    { id: "s-3", kind: "person", name: "Maya Ortiz-Villanueva de la Fuente", at: 1 },
  ],
  "you",
);
const SMITH = PAGES.find((each) => each.id === "s-1") as PersonPage;
const CHEN = PAGES.find((each) => each.id === "s-2") as PersonPage;
const JACK = contact({ id: "jack", name: "Jack", creature: "bear", label: "family" });
const KIM = contact({ id: "kim", name: "Kim", creature: "owl", page: CHEN.ref });

const CONTACT_BASE: ContactState = {
  contact: { ...JACK, page: SMITH.ref },
  place: "phone",
  code: { ok: true, text: "12345 67890 13579 24680 11223 34455" },
  confirming: undefined,
  busy: undefined,
  error: undefined,
  pages: PAGES,
  contacts: [JACK, KIM],
  picking: false,
};
type ContactCase = { name: string; state: ContactState };
const CONTACT_CASES: readonly ContactCase[] = [
  { name: "linked", state: CONTACT_BASE },
  { name: "linked-gone", state: { ...CONTACT_BASE, contact: { ...JACK, page: "person:somebody else" } } },
  { name: "linked-reading", state: { ...CONTACT_BASE, contact: { ...JACK, page: "person:somebody else" }, pagesLoading: true } },
  { name: "unlinked", state: { ...CONTACT_BASE, contact: JACK } },
  { name: "picking", state: { ...CONTACT_BASE, contact: JACK, picking: true } },
  { name: "picking-none", state: { ...CONTACT_BASE, contact: JACK, picking: true, pages: [] } },
  { name: "web-linked", state: { ...CONTACT_BASE, place: "web", code: { ok: false, code: "use_phone" } } },
  { name: "web-unlinked", state: { ...CONTACT_BASE, contact: JACK, place: "web", code: { ok: false, code: "use_phone" } } },
];
const contactOf = (c: ContactCase) =>
  createElement(ContactView, { state: c.state, onLabel: noop, onAsk: noop, onConfirm: noop, onReport: noop, onBack: noop, onAgain: noop });

const offer = (busy = false, error?: string) =>
  createElement(PageOfferView, { name: "Jack", page: SMITH, busy, error, onYes: noop, onNotThis: noop, onSkip: noop });
const chip = (editable: boolean) => createElement(PageChipView, { contact: JACK, editable, busy: false, error: undefined, onOpen: noop, onUnlink: noop });
const picker = (pages: readonly PersonPage[]) =>
  createElement(PagePicker, { pages, contacts: [JACK, KIM], contactId: "jack", busy: false, onPick: noop, onClose: noop });

const RESTING: PeopleActs = { inviting: false, inviteError: undefined, inviteStep: undefined, busy: undefined, failed: undefined };
const peopleWithOffer = () =>
  createElement(PeopleView, {
    page: peoplePage(
      {
        state: "ready",
        place: "phone",
        canLink: true,
        canChange: true,
        myCard: { account: "acct-me", name: "Hamed", creature: "hedgehog", rev: 1 },
        contacts: [JACK],
        invites: [],
        stopping: false,
        notices: [],
      },
      NOW,
    ),
    acts: RESTING,
    onInvite: noop,
    onCancelInvite: noop,
    onNotThem: noop,
    onOk: noop,
    onAgain: noop,
    offer: offer(),
  });

function drawn(element: ReturnType<typeof createElement>, locale: Locale = "en"): string {
  setLocale(locale);
  try {
    return renderToStaticMarkup(element);
  } finally {
    setLocale("en");
  }
}
const words = (html: string): string =>
  html
    .replace(/<[^>]+>/gu, " ")
    .replace(/&#x27;|&#39;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/&quot;/gu, '"')
    .replace(/\s+/gu, " ");
const contactPage = (name: string, locale: Locale = "en") => drawn(contactOf(CONTACT_CASES.find((c) => c.name === name) as ContactCase), locale);
const named = (html: string, label: string) => html.includes(`aria-label="${label}"`);

describe("the one-time offer", () => {
  it("asks in the Sylo's voice, says only the person sees it, and names the page on Yes", () => {
    const html = drawn(offer());
    const page = words(html);
    expect(page).toContain("Is this the Jack on your Jack Smith page?");
    expect(page).toContain("Only you see this.");
    expect(named(html, "Yes, link the Jack Smith page")).toBe(true);
    for (const word of ["Not this one", "Skip"]) expect(page).toContain(word);
    expect(drawn(offer(true))).toMatch(/aria-busy="true"/);
    expect(drawn(offer(false, "That didn’t go through. Try again in a moment."))).toMatch(/role="alert"[^>]*>That didn’t go through/);
  });

  it("sits on People above the contacts", () => {
    const page = words(drawn(peopleWithOffer()));
    expect(page.indexOf("Is this the Jack on your Jack Smith page?")).toBeGreaterThan(page.indexOf("Invite someone"));
    expect(page.indexOf("Is this the Jack on your Jack Smith page?")).toBeLessThan(page.indexOf("Contacts"));
  });

  it("speaks Korean and Spanish", () => {
    expect(words(drawn(offer(), "ko"))).toContain("Jack Smith 페이지의 그 Jack님인가요?");
    expect(words(drawn(offer(), "es"))).toContain("¿Es Jack quien sale en tu página Jack Smith?");
  });
});

describe("a contact's Mepedia group", () => {
  it("opens the page linked, with Unlink under it, and says only the person sees it", () => {
    const html = contactPage("linked");
    const page = words(html);
    expect(page).toContain("Mepedia");
    expect(page).toContain("Jack Smith");
    expect(page).toContain("Only you see this. Jack isn’t told.");
    expect(named(html, "Unlink the Jack Smith page")).toBe(true);
    expect(page.indexOf("Mepedia")).toBeGreaterThan(page.indexOf("Only you see this"));
    expect(page.indexOf("Mepedia")).toBeLessThan(page.indexOf("Check it’s really Jack"));
  });

  it("says a linked page that isn't there anymore plainly, with Link a page; says nothing while Mepedia is still read", () => {
    const gone = words(contactPage("linked-gone"));
    expect(gone).toContain("This page isn’t in your Mepedia anymore");
    expect(gone).toContain("Link a page");
    expect(gone).toContain("Unlink");
    expect(gone).not.toMatch(/this device/);
    const reading = words(contactPage("linked-reading"));
    expect(reading).not.toContain("Mepedia");
    expect(reading).not.toContain("anymore");
    const unlinked = contactPage("unlinked");
    expect(words(unlinked)).toContain("Link a page");
    expect(words(unlinked)).not.toContain("Unlink");
  });

  it("picks from the person pages: another contact's page shown and not chosen, and says when there are none", () => {
    const html = contactPage("picking");
    expect(named(html, "Link a page")).toBe(true);
    expect(words(html)).toContain("Only you see this. Your contact isn’t told, and the page stays as it is.");
    expect(named(html, "Link the Jack Smith page")).toBe(true);
    expect(html).toMatch(/aria-disabled="true"[^>]*aria-label="Jackie Chen, Linked to Kim"|aria-label="Jackie Chen, Linked to Kim"[^>]*aria-disabled="true"/);
    expect(words(contactPage("picking-none"))).toContain("There are no person pages in your Mepedia yet.");
  });

  it("changes nothing on a web device: the page shown with no Unlink, and no group with nothing linked", () => {
    const linked = words(contactPage("web-linked"));
    expect(linked).toContain("Jack Smith");
    expect(linked).not.toContain("Unlink");
    const unlinked = words(contactPage("web-unlinked"));
    expect(unlinked).not.toContain("Mepedia");
    expect(unlinked).not.toContain("Link a page");
  });

  it("speaks Korean and Spanish with no English left", () => {
    for (const locale of ["ko", "es"] as const) {
      expect(words(contactPage("linked", locale)), locale).not.toMatch(/\b(?:Unlink|Only you see this|isn’t told)\b/);
      expect(words(contactPage("picking", locale)), locale).not.toMatch(/\b(?:Link a page|Linked to|stays as it is)\b/);
    }
  });
});

describe("the chip on a person page", () => {
  it("names the contact as a link to their page, with Unlink; a web device's has no Unlink", () => {
    const html = drawn(chip(true));
    expect(words(html)).toContain("Your contact · Jack");
    expect(html).toMatch(/aria-label="Your contact · Jack"[^>]*role="link"|role="link"[^>]*aria-label="Your contact · Jack"/);
    expect(named(html, "Unlink Jack from this page")).toBe(true);
    expect(words(drawn(chip(false)))).not.toContain("Unlink");
    expect(words(drawn(chip(true), "ko"))).toContain("내 연락처 · Jack");
    expect(words(drawn(chip(true), "es"))).toContain("Tu contacto · Jack");
  });

  it("puts a page another contact has in the picker with who has it", () => {
    expect(words(drawn(picker(PAGES)))).toContain("Linked to Kim");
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
type Probe = { case: string; past: string[]; cut: string[] };
const SHOWN: readonly { name: string; element: () => ReturnType<typeof createElement> }[] = [
  { name: "offer", element: () => offer() },
  { name: "linked", element: () => contactOf(CONTACT_CASES[0] as ContactCase) },
  { name: "picker", element: () => picker(PAGES) },
  { name: "chip", element: () => chip(true) },
];

function sheet(combo: (typeof COMBOS)[number]): string {
  const fragments = SHOWN.map((shown) => {
    scaling.scale = combo.scale;
    scaling.dark = combo.dark;
    scaling.width = combo.width;
    const key = `${shown.name}-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x`;
    AppRegistry.registerComponent(
      "links",
      () => () =>
        createElement(
          WebView,
          {
            key,
            dataSet: { case: key },
            style: { width: Math.min(combo.width, COLUMN), padding: 16, backgroundColor: combo.dark ? "#0b0b0c" : "#f4f4f6" },
          },
          shown.element(),
        ),
    );
    const { element, getStyleElement } = AppRegistry.getApplication("links", {});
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
      // words a box clips: a card's hidden edge, or a sideways scroll whose last chip runs past it
      if (leaf && r.width > 0) {
        for (let up = el.parentElement; up && up !== root; up = up.parentElement) {
          if (getComputedStyle(up).overflowX === "visible") continue;
          const clip = up.getBoundingClientRect();
          if (r.right > clip.right + 1 || r.left < clip.left - 1) { cut.push(el.textContent.slice(0, 30)); break; }
        }
      }
    }
    out.push({ case: root.dataset.case, past, cut });
  }
  document.getElementById("out").textContent = JSON.stringify(out);
});
</script>`;
}

describe("the Mepedia links, drawn in a real browser", () => {
  it("keep every word inside the column with nothing cut, at a phone's width and a desktop's, light and dark, at 1x and 2x text", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("page-link.render: no browser; the render was skipped");
      return;
    }
    const got: Probe[] = [];
    for (const combo of COMBOS) {
      const html = sheet(combo);
      const measured = measure(chrome, html, 1800, 2400) as Probe[] | null;
      if (measured === null) {
        expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
        console.warn("page-link.render: the browser did not draw the page; the render was skipped");
        return;
      }
      got.push(...measured);
      if (node.env.SHEET) {
        const at = `${node.env.SHEET}/links-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x.png`;
        console.warn("sheet", shoot(chrome, html, 1800, 2400, at) === null ? "failed" : at);
      }
    }
    expect(got).toHaveLength(SHOWN.length * COMBOS.length);
    expect(got.filter((g) => g.past.length > 0).map((g) => `${g.case}: ${g.past.join(" | ")}`)).toEqual([]);
    expect(got.filter((g) => g.cut.length > 0).map((g) => `${g.case}: ${g.cut.join(" | ")}`)).toEqual([]);
  }, 180_000);
});
