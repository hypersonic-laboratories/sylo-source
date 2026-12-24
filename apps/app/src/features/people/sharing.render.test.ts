/**
 * Settings › Privacy › Sharing, drawn by react-native-web with the app's own parts from its state alone:
 *
 * - **Every state:** the first read, a problem with Try again, nobody to share with, the list (your card with Edit, contacts with their badge,
 *   open invites with Cancel, Stop all sharing), no card yet, the confirm sheet with its counts (plural forms), the stop running, done,
 *   waiting for the person's Sylo, a part that didn't finish with Try again (and a stop an earlier visit left under way), a computer's page
 *   (no invites read, Stop all sharing kept) and a web device's read-only one.
 * - **VoiceOver and TalkBack:** the names and roles react-native-web writes: Edit your card, each contact with their label, Cancel with the
 *   invite's day, the sheet as a dialog with its question, the stop's button busy while it runs. In Korean and Spanish too.
 * - **Largest text, phone and desktop:** drawn in a real browser at a phone's 390 pt and the desktop's settings column (560), light and dark,
 *   at 1x and 2x text: no text is cut and nothing runs past the column. Set SHEET=<folder> to leave the contact sheets there.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import type { PeopleContact } from "../../core/people/contact-store.ts";
import type { PeopleView as PeopleRead } from "../../core/people/people.ts";
import { setLocale } from "../../i18n/index.ts";
import type { Locale } from "../../i18n/locales.ts";
import { chrome, measure, node, REQUIRE, shoot } from "../../ui/headlessChrome.ts";

const scaling = vi.hoisted(() => ({ scale: 1, dark: false, width: 390 }));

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
    // with the page's own gutter (layout.gutter.compact), so a card is as wide here as on a phone
    SettingsPage: ({ title, children }: { title: string; children?: unknown }) =>
      h(web.View, { style: { paddingHorizontal: 16 } }, h(web.Text, { role: "heading", "aria-level": 1 }, title), children as never),
  };
});

import { filePathOf } from "../../../test-support/file-path";
import { type SharingActs, SharingView, sharingPage } from "./SharingScreen.tsx";
import { stopQuestion } from "./sharing-words.ts";

const NOW = Date.UTC(2026, 11, 16, 18);
const DAY = 86_400_000;
const noop = () => {};

function contact(fields: Partial<PeopleContact> & { id: string }): PeopleContact {
  return {
    account: `acct-${fields.id}`,
    creature: "fox",
    label: "friends",
    asked: { accepted: true, family: false, page: false },
    made: NOW - DAY,
    ...fields,
  };
}

const JACK = contact({ id: "jack", name: "Jack", creature: "bear", label: "family" });
const KIM = contact({ id: "kim", name: "Kim", creature: "owl", label: "trusted" });
const NAMELESS = contact({ id: "nameless", creature: "penguin" });
const INVITES = [
  { id: "inv1", made: NOW - 2 * DAY, expires: NOW + 5 * DAY },
  { id: "inv2", made: NOW - DAY, expires: NOW + 6 * DAY },
];
const CARD = { account: "acct-me", name: "Hamed", creature: "hedgehog", rev: 2 };

function read(fields: Partial<PeopleRead & { state: "ready" }> = {}): PeopleRead {
  return {
    state: "ready",
    place: "phone",
    canLink: true,
    canChange: true,
    myCard: CARD,
    contacts: [JACK, KIM, NAMELESS],
    invites: INVITES,
    stopping: false,
    notices: [],
    ...fields,
  } as PeopleRead;
}

const RESTING: SharingActs = { busy: undefined, failed: undefined, stop: { phase: "idle" } };

type Case = { name: string; view: PeopleRead | undefined; acts?: SharingActs; keeps?: boolean };
const CASES: readonly Case[] = [
  { name: "loading", view: undefined },
  { name: "problem", view: { state: "problem", code: "network" } },
  { name: "nothing", view: read({ contacts: [], invites: [] }) },
  { name: "list", view: read() },
  { name: "no-card", view: read({ myCard: undefined }) },
  { name: "cancel-failed", view: read(), acts: { ...RESTING, failed: { id: "inv1", text: "Can’t reach Sylo. Check your connection and try again." } } },
  { name: "asking", view: read(), acts: { ...RESTING, stop: { phase: "asking" } } },
  { name: "asking-one", view: read({ contacts: [JACK], invites: [INVITES[0] as (typeof INVITES)[number]] }), acts: { ...RESTING, stop: { phase: "asking" } } },
  { name: "asking-kept", view: read(), acts: { ...RESTING, stop: { phase: "asking" } }, keeps: true },
  { name: "asking-invites-kept", view: read({ contacts: [] }), acts: { ...RESTING, stop: { phase: "asking" } }, keeps: true },
  { name: "running", view: read(), acts: { ...RESTING, stop: { phase: "running" } } },
  { name: "done", view: read({ contacts: [], invites: [] }), acts: { ...RESTING, stop: { phase: "done", cancelled: 2, removed: 3 } } },
  { name: "waiting", view: read({ contacts: [], invites: [], stopping: true }), acts: { ...RESTING, stop: { phase: "waiting" } } },
  {
    name: "unfinished",
    view: read({ contacts: [KIM], invites: [], stopping: true }),
    acts: { ...RESTING, stop: { phase: "unfinished", text: "Some of it didn’t finish." } },
  },
  { name: "left-under-way", view: read({ contacts: [], invites: [], stopping: true }) },
  { name: "desktop", view: read({ place: "desktop", canLink: false, invites: [] }) },
  { name: "desktop-asking", view: read({ place: "desktop", canLink: false, invites: [] }), acts: { ...RESTING, stop: { phase: "asking" } } },
  { name: "web", view: read({ place: "web", canLink: false, canChange: false, invites: [] }) },
];

function sharingOf(c: Case) {
  return createElement(SharingView, {
    page: sharingPage(c.view),
    acts: c.acts ?? RESTING,
    ...(c.keeps === undefined ? {} : { keeps: c.keeps }),
    onEditCard: noop,
    onCancelInvite: noop,
    onAsk: noop,
    onConfirm: noop,
    onAgain: noop,
  });
}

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
const sharing = (name: string, locale: Locale = "en") => drawn(sharingOf(CASES.find((c) => c.name === name) as Case), locale);
const named = (html: string, label: string) => html.includes(`aria-label="${label}"`);

describe("Settings › Privacy › Sharing, every state", () => {
  it("shows bones while the first read is out, and Try again on a problem", () => {
    expect(sharing("loading")).toContain('aria-label="Loading what you share"');
    const problem = words(sharing("problem"));
    expect(problem).toContain("Can’t reach Sylo. Check your connection and try again.");
    expect(problem).toContain("Try again");
  });

  it("lists your card with Edit, the contacts with their badge, the open invites with Cancel, then Stop all sharing, in that order", () => {
    const html = sharing("list");
    const page = words(html);
    const order = ["Your card", "Hamed", "What your contacts see", "Contacts", "Jack", "Kim", "Someone", "Open invites", "Made Dec 14", "Stop all sharing"].map(
      (w) => page.indexOf(w),
    );
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(page).toContain("Removes every contact and cancels your open invites. Nobody is told.");
    expect(page).not.toContain("You’re not sharing with anyone.");
    // no placeholder rows for what doesn't exist yet
    expect(page).not.toMatch(/coming soon|Soon/i);
  });

  it("names every control for a screen reader", () => {
    const html = sharing("list");
    expect(named(html, "Edit your card")).toBe(true);
    expect(named(html, "Jack, Family, only you see this")).toBe(true);
    expect(named(html, "Kim, Trusted, only you see this")).toBe(true);
    expect(named(html, "Cancel the invite made Dec 14")).toBe(true);
    expect(named(html, "Cancel the invite made Dec 15")).toBe(true);
    expect(html).toMatch(/aria-label="Stop all sharing"[^>]*role="button"|role="button"[^>]*aria-label="Stop all sharing"/);
    expect(html).toMatch(/role="heading"[^>]*>Sharing</);
  });

  it("offers to make a card when there's none, and says why a Cancel didn't go through", () => {
    expect(words(sharing("no-card"))).toContain("You haven’t made a card yet");
    expect(words(sharing("cancel-failed"))).toContain("Can’t reach Sylo. Check your connection and try again.");
  });

  it("says nobody is shared with, with no Stop all sharing", () => {
    const page = words(sharing("nothing"));
    expect(page).toContain("You’re not sharing with anyone.");
    expect(page).not.toContain("Stop all sharing");
    expect(page).toContain("Hamed");
  });

  it("asks once in a sheet, with the counts, what stays, and the two answers", () => {
    const html = sharing("asking");
    expect(named(html, "Stop all sharing?")).toBe(true);
    expect(html).toMatch(/role="dialog"/);
    const page = words(html);
    expect(page).toContain("Remove all 3 contacts and cancel 2 invites?");
    expect(page).toContain("Nobody is told. Your Mepedia pages stay. People can invite you again. They keep the card they last saw.");
    expect(page).toContain("Keep sharing");
    expect(words(sharing("asking-one"))).toContain("Remove your contact and cancel 1 invite?");
    // a computer reads no invites: the stop still cancels any there are
    expect(words(sharing("desktop-asking"))).toContain("Remove all 3 contacts and cancel your open invites?");
    expect(words(sharing("list"))).not.toContain("Keep sharing");
  });

  it("says that what contacts sent can still be reported, where they can send things and there are contacts to remove", () => {
    const kept = "You can still report what your contacts sent you for up to 30 days.";
    expect(words(sharing("asking-kept"))).toContain(`They keep the card they last saw. ${kept}`);
    expect(words(sharing("asking"))).not.toContain(kept);
    expect(words(sharing("asking-invites-kept"))).not.toContain(kept);
  });

  it("words the question for every count", () => {
    expect(stopQuestion(12, 2)).toBe("Remove all 12 contacts and cancel 2 invites?");
    expect(stopQuestion(1, 0)).toBe("Remove your contact?");
    expect(stopQuestion(1, 2)).toBe("Remove your contact and cancel 2 invites?");
    expect(stopQuestion(1, undefined)).toBe("Remove your contact and cancel your open invites?");
    expect(stopQuestion(2, undefined)).toBe("Remove all 2 contacts and cancel your open invites?");
    expect(stopQuestion(0, 1)).toBe("Cancel 1 invite?");
    expect(stopQuestion(0, 3)).toBe("Cancel 3 invites?");
    expect(stopQuestion(0, undefined)).toBe("Cancel your open invites?");
    expect(stopQuestion(0, 0)).toBe("Stop all sharing?");
  });

  it("shows the stop running: its button waits, Keep sharing is held, and it says so", () => {
    const html = sharing("running");
    expect(words(html)).toContain("Stopping all sharing");
    expect(html).toMatch(/aria-busy="true"/);
    expect(html).toMatch(/aria-disabled="true"[^>]*aria-label="Keep sharing"|aria-label="Keep sharing"[^>]*aria-disabled="true"/);
  });

  it("says it's done, that the rest waits for the person's Sylo, or that some of it didn't finish, with Try again", () => {
    const done = words(sharing("done"));
    expect(done).toContain("Sharing stopped. Nobody was told.");
    expect(done).toContain("You’re not sharing with anyone.");
    expect(done).not.toContain("Try again");
    const waiting = words(sharing("waiting"));
    expect(waiting).toContain("Some of it will finish when your Sylo is back.");
    expect(waiting).not.toContain("Try again");
    expect(sharing("unfinished")).toMatch(/role="alert"[^>]*>Some of it didn’t finish\.</);
    expect(words(sharing("unfinished"))).toContain("Try again");
    // a stop an earlier visit left under way reads the same, and Stop all sharing stays to finish it
    const left = words(sharing("left-under-way"));
    expect(left).toContain("Some of it didn’t finish.");
    expect(left).toContain("Try again");
    expect(left).toContain("Stop all sharing");
  });

  it("lets the desktop app stop all sharing; a web device only reads", () => {
    const desktop = words(sharing("desktop"));
    expect(desktop).toContain("Stop all sharing");
    expect(desktop).not.toContain("Open invites");
    expect(desktop).not.toContain("Edit");
    const web = words(sharing("web"));
    expect(web).toContain("Change this on your phone or computer.");
    expect(web).not.toContain("Stop all sharing");
    expect(web).not.toContain("Edit");
    expect(web).toContain("Jack");
  });

  it("speaks Korean and Spanish with no English left, plural forms included", () => {
    for (const locale of ["ko", "es"] as const) {
      const page = words(sharing("asking", locale));
      expect(page, locale).not.toMatch(/\b(?:Your card|Stop all sharing|Remove all|Nobody is told|Keep sharing|What your contacts see)\b/);
    }
    expect(words(sharing("asking", "es"))).toContain("3");
    expect(words(sharing("asking-one", "es"))).not.toContain("1 invitaciones");
    // one contact has its own words in every language: never "all 1 contacts"
    expect(words(sharing("asking-one", "ko"))).not.toMatch(/1명|모두/);
    expect(words(sharing("asking-one", "es"))).not.toMatch(/tus 1 contactos/);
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
const SHOWN = ["list", "asking-kept", "unfinished", "web"].map((name) => ({ name, element: () => sharingOf(CASES.find((c) => c.name === name) as Case) }));

function sheet(combo: (typeof COMBOS)[number]): string {
  const fragments = SHOWN.map((shown) => {
    scaling.scale = combo.scale;
    scaling.dark = combo.dark;
    scaling.width = combo.width;
    const key = `${shown.name}-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x`;
    AppRegistry.registerComponent(
      "sharing",
      () => () =>
        createElement(
          WebView,
          {
            key,
            dataSet: { case: key },
            style: { width: Math.min(combo.width, COLUMN), paddingVertical: 16, backgroundColor: combo.dark ? "#0b0b0c" : "#f4f4f6" },
          },
          shown.element(),
        ),
    );
    const { element, getStyleElement } = AppRegistry.getApplication("sharing", {});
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

describe("the Sharing page, drawn in a real browser", () => {
  it("keeps every word inside the column with nothing cut, at a phone's width and a desktop's, light and dark, at 1x and 2x text", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("sharing.render: no browser; the render was skipped");
      return;
    }
    const got: Probe[] = [];
    for (const combo of COMBOS) {
      const html = sheet(combo);
      const measured = measure(chrome, html, 1800, 2400) as Probe[] | null;
      if (measured === null) {
        expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
        console.warn("sharing.render: the browser did not draw the page; the render was skipped");
        return;
      }
      got.push(...measured);
      if (node.env.SHEET) {
        const at = `${node.env.SHEET}/sharing-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x.png`;
        console.warn("sheet", shoot(chrome, html, 1800, 2400, at) === null ? "failed" : at);
      }
    }
    expect(got).toHaveLength(SHOWN.length * COMBOS.length);
    expect(got.filter((g) => g.past.length > 0).map((g) => `${g.case}: ${g.past.join(" | ")}`)).toEqual([]);
    expect(got.filter((g) => g.cut.length > 0).map((g) => `${g.case}: ${g.cut.join(" | ")}`)).toEqual([]);
  }, 180_000);
});
