/**
 * The People pages (Settings › People, a contact's page, My card), drawn by react-native-web with the app's own parts from their state alone:
 *
 * - **Every state:** the first read, a problem with Try again, nobody yet, a list with the people who just joined (Not them / OK), contacts with
 *   their label badge and open invites; a stop still finishing; the notices; a web device's read-only list and the desktop app's. A contact:
 *   moved keys, keys that don't match, gone, reading. My card: a phone's form, a computer's read-only one, a name to fix.
 * - **VoiceOver and TalkBack:** react-native-web writes the names and roles a phone's screen reader reads, so the markup shows what each control
 *   is called: the label chips ("Family, only you see this", checked), Not them / OK with the person's name, Cancel with
 *   the invite's day, and the safety code read one digit at a time. In Korean and Spanish too, with no English left.
 * - **Largest text, phone and desktop:** drawn in a real browser (headless Chrome, Inter from the app's own files) at a phone's 390 pt and the
 *   desktop's settings column (560), light and dark, at 1x and 2x text: no text is cut and nothing runs past the column. Set SHEET=<folder> to
 *   leave the contact sheets there. Needs a Chrome (ui/headlessChrome.ts); a machine with none says so and stands down.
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
vi.mock("expo-image", async () => {
  const { createElement: h } = await import("react");
  const { StyleSheet } = await import("react-native-web");
  return {
    Image: ({ source, style }: { source: { uri: string }; style: never }) =>
      h("img", { src: source.uri, alt: "", style: { ...(StyleSheet.flatten(style) as object), width: "100%", height: "100%", objectFit: "cover" } }),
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
    // with the page's own gutter (layout.gutter.compact), so a card is as wide here as on a phone
    SettingsPage: ({ title, children }: { title: string; children?: unknown }) =>
      h(web.View, { style: { paddingHorizontal: 16 } }, h(web.Text, { role: "heading", "aria-level": 1 }, title), children as never),
  };
});

import { filePathOf } from "../../../test-support/file-path";
import { EXAMPLES, type Example, ExampleChats } from "../../core/chats/example-chats.ts";
import { ContactMessage, ContactMute } from "../people-chats/ContactChat.tsx";
import { type ContactHandlers, type ContactState, ContactView } from "./ContactScreen.tsx";
import { type CardState, MyCardView } from "./MyCardScreen.tsx";
import { type PeopleActs, PeopleView } from "./PeopleScreen.tsx";
import { peoplePage } from "./people-model.ts";

const NOW = Date.UTC(2026, 11, 16, 18);
const DAY = 86_400_000;
const noop = () => {};

function contact(fields: Partial<PeopleContact> & { id: string }): PeopleContact {
  return {
    account: `acct-${fields.id}`,
    creature: "fox",
    label: "friends",
    asked: { accepted: false, family: false, page: false },
    made: NOW - DAY,
    ...fields,
  };
}

/** A picture that stands for a photo: a small drawing, as the test makes no JPEG. */
const PHOTO = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#6a8f7b"/><circle cx="4" cy="3" r="1.6" fill="#f3d9c4"/><circle cx="4" cy="8" r="3" fill="#33475b"/></svg>')}`;

const SAM = contact({ id: "sam", name: "Sam", creature: "fox", notThemUntil: NOW + 29 * DAY });
const JACK = contact({ id: "jack", name: "Jack", creature: "bear", label: "family", birthday: "03-14" });
const KIM = contact({
  id: "kim",
  name: "Kim",
  creature: "owl",
  label: "trusted",
  notThemUntil: NOW + DAY,
  asked: { accepted: true, family: true, page: false },
});
const NAMELESS = contact({ id: "nameless", creature: "penguin" });
const INVITE = { id: "inv", made: NOW - 2 * DAY, expires: NOW + 5 * DAY };
const CARD = { account: "acct-me", name: "Hamed", creature: "hedgehog", rev: 2 };

function read(fields: Partial<PeopleRead & { state: "ready" }> = {}): PeopleRead {
  return {
    state: "ready",
    place: "phone",
    canLink: true,
    canChange: true,
    myCard: CARD,
    contacts: [SAM, JACK, KIM, NAMELESS],
    invites: [INVITE],
    stopping: false,
    notices: [],
    ...fields,
  } as PeopleRead;
}

const RESTING: PeopleActs = { inviting: false, inviteError: undefined, inviteStep: undefined, busy: undefined, failed: undefined };

type PeopleCase = { name: string; view: PeopleRead | undefined; acts?: PeopleActs };
const PEOPLE_CASES: readonly PeopleCase[] = [
  { name: "loading", view: undefined },
  { name: "problem", view: { state: "problem", code: "network" } },
  { name: "unavailable", view: { state: "problem", code: "no_device" } },
  { name: "empty", view: read({ myCard: undefined, contacts: [], invites: [] }) },
  { name: "list", view: read() },
  { name: "stopping", view: read({ stopping: true, notices: [{ kind: "not_connected", name: "Lee", at: NOW }] }) },
  { name: "sylo-too-old", view: read({ syloTooOld: true }) },
  { name: "invite-error", view: read(), acts: { ...RESTING, inviteError: "You’ve made a lot of invites today. Try again tomorrow." } },
  { name: "invite-card", view: read({ myCard: undefined }), acts: { ...RESTING, inviteStep: "card" } },
  { name: "invite-terms", view: read(), acts: { ...RESTING, inviteStep: "terms" } },
  { name: "web", view: read({ place: "web", canLink: false, canChange: false, invites: [] }) },
  { name: "web-empty", view: read({ place: "web", canLink: false, canChange: false, contacts: [], invites: [] }) },
  { name: "desktop", view: read({ place: "desktop", canLink: false, invites: [] }) },
];

function peopleOf(c: PeopleCase) {
  return createElement(PeopleView, {
    page: peoplePage(c.view, NOW),
    acts: c.acts ?? RESTING,
    onInvite: noop,
    onCancelInvite: noop,
    onNotThem: noop,
    onOk: noop,
    onAgain: noop,
  });
}

type ContactCase = { name: string; state: ContactState };
const CONTACT_BASE: ContactState = {
  contact: JACK,
  place: "phone",
  code: { ok: true, text: "12345 67890 13579 24680 11223 34455" },
  confirming: undefined,
  busy: undefined,
  error: undefined,
};
const CONTACT_CASES: readonly ContactCase[] = [
  { name: "contact", state: CONTACT_BASE },
  { name: "contact-moved", state: { ...CONTACT_BASE, contact: { ...SAM, keys: "moved" }, code: { ok: false, code: "no_pin" } } },
  { name: "contact-changed", state: { ...CONTACT_BASE, contact: { ...JACK, keys: "changed" } } },
  // the person's own pin gone stale after they locked a device out: the contact is fine, the code just isn't ready
  { name: "contact-own-stale", state: { ...CONTACT_BASE, contact: { ...JACK, keys: "ok" }, code: { ok: false, code: "no_pin" } } },
  { name: "contact-confirm-block", state: { ...CONTACT_BASE, confirming: "block", error: "That didn’t go through. Try again in a moment." } },
  { name: "contact-web", state: { ...CONTACT_BASE, place: "web", code: { ok: false, code: "use_phone" } } },
  { name: "contact-confirm-remove", state: { ...CONTACT_BASE, confirming: "remove", keeps: true } },
  { name: "contact-photo", state: { ...CONTACT_BASE, contact: { ...JACK, photo: PHOTO } } },
  { name: "contact-photo-hidden", state: { ...CONTACT_BASE, contact: { ...JACK, photoHidden: true } } },
  { name: "contact-photo-web", state: { ...CONTACT_BASE, place: "web", contact: { ...JACK, photo: PHOTO } } },
  { name: "contact-gone", state: { ...CONTACT_BASE, contact: "gone" } },
  { name: "contact-loading", state: { ...CONTACT_BASE, contact: "loading" } },
  { name: "contact-problem", state: { ...CONTACT_BASE, contact: { problem: "offline" } } },
];

function contactOf(c: ContactCase, chat?: ContactHandlers["chat"]) {
  return createElement(ContactView, { state: c.state, onLabel: noop, onAsk: noop, onConfirm: noop, onReport: noop, onBack: noop, onAgain: noop, chat });
}

/** A contact's page where this device has chats: the chat with them is one of the examples, under Jack's page. */
function chatPage(example: Example) {
  const chats = new ExampleChats({ of: [example] });
  const face = { id: JACK.id, account: example.account, name: JACK.name };
  return contactOf(CONTACT_CASES[0] as ContactCase, {
    message: createElement(ContactMessage, { chats, contact: face }),
    mute: createElement(ContactMute, { chats, contact: face }),
  });
}

type CardCase = { name: string; state: CardState };
const CARD_BASE: CardState = {
  account: "acct-me",
  place: "phone",
  form: { name: "Hamed", creature: "fox", shareBirthday: true },
  birthday: "1990-03-14",
  nameError: undefined,
  error: undefined,
  saving: false,
  code: { ok: true, text: "12345 67890 13579 24680 11223 34455" },
};
const CARD_CASES: readonly CardCase[] = [
  { name: "card", state: CARD_BASE },
  {
    name: "card-no-birthday",
    state: { ...CARD_BASE, birthday: undefined, form: { ...CARD_BASE.form, name: "", shareBirthday: false }, nameError: "Add your name." },
  },
  { name: "card-add-photo", state: { ...CARD_BASE, photo: { canChange: true } } },
  { name: "card-photo", state: { ...CARD_BASE, photo: { canChange: true, photo: PHOTO } } },
  { name: "card-photo-error", state: { ...CARD_BASE, photo: { canChange: true }, photoError: "That picture can’t be used. Choose another." } },
  { name: "card-photo-desktop", state: { ...CARD_BASE, place: "desktop", photo: { canChange: false, photo: PHOTO } } },
  { name: "card-desktop", state: { ...CARD_BASE, place: "desktop", code: { ok: false, code: "use_phone" } } },
];

function cardOf(c: CardCase) {
  return createElement(MyCardView, { state: c.state, onChange: noop, onSave: noop });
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
    .replace(/\s+/gu, " ");
const people = (name: string, locale: Locale = "en") => drawn(peopleOf(PEOPLE_CASES.find((c) => c.name === name) as PeopleCase), locale);
const contactPage = (name: string, locale: Locale = "en") => drawn(contactOf(CONTACT_CASES.find((c) => c.name === name) as ContactCase), locale);
const cardPage = (name: string, locale: Locale = "en") => drawn(cardOf(CARD_CASES.find((c) => c.name === name) as CardCase), locale);
const named = (html: string, label: string) => html.includes(`aria-label="${label}"`);

describe("Settings › People, every state", () => {
  it("shows bones while the first read is out, and Try again on a problem", () => {
    expect(people("loading")).toContain('aria-label="Loading your people"');
    expect(words(people("problem"))).toContain("Can’t reach Sylo. Check your connection and try again.");
    expect(words(people("problem"))).toContain("Try again");
    expect(words(people("unavailable"))).toContain("Your people can’t be shown right now.");
  });

  it("says nobody is here yet, with Make your card and Invite someone", () => {
    const page = words(people("empty"));
    expect(page).toContain("No one yet.");
    expect(page).toContain("Invite someone you know.");
    expect(page).toContain("Make your card");
    expect(page).toContain("Invite someone");
    expect(page).not.toContain("Contacts");
  });

  it("lists the card, Invite someone, who just joined, the contacts with their badge, and open invites, in that order", () => {
    const html = people("list");
    const page = words(html);
    const order = ["Hamed", "Invite someone", "Just joined", "Sam accepted", "Contacts", "Jack", "Kim", "Someone", "Open invites"].map((w) => page.indexOf(w));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Kim was answered: a contact, not someone to review; Sam isn't in the contacts too
    expect(page.indexOf("Kim")).toBeGreaterThan(page.indexOf("Contacts"));
    expect(page.split("Sam").length - 1).toBe(1);
    expect(page).toContain("Labels are only for you. Nobody else sees them.");
    expect(page).toContain("Made Dec 14 · Runs out Dec 21");
    expect(page).not.toContain("No one yet");
  });

  it("names every control for a screen reader", () => {
    const html = people("list");
    expect(named(html, "Not them: Sam isn’t who you invited")).toBe(true);
    // the person who just joined opens their page, where Remove, Block, Report and the safety code are
    expect(html).toMatch(/aria-label="Sam accepted, Is this who you invited\?[^"]*" role="link"/);
    expect(named(html, "OK: Sam is who you invited")).toBe(true);
    expect(named(html, "Jack, Family, only you see this")).toBe(true);
    expect(named(html, "Kim, Trusted, only you see this")).toBe(true);
    expect(named(html, "Cancel the invite made Dec 14")).toBe(true);
    expect(html).toMatch(/role="heading"[^>]*>People</);
  });

  it("says a stop is still finishing and holds Invite someone back; tells the notices", () => {
    const page = words(people("stopping"));
    expect(page).toContain("Stop all sharing is still finishing.");
    expect(page).toContain("You’re not connected to Lee any more.");
    expect(people("stopping")).toMatch(/aria-disabled="true"[^>]*>|aria-label="Invite someone"[^>]*aria-disabled="true"/);
  });

  it("says to update Sylo on the computer while a link waits on one too old to finish it, and nothing of it otherwise", () => {
    expect(words(people("sylo-too-old"))).toContain("Update Sylo on your computer first.");
    expect(words(people("list"))).not.toContain("Update Sylo");
  });

  it("asks for the card first with a sheet that leads to My card, and puts the Terms sheet up for an invite that needs them", () => {
    const card = people("invite-card");
    expect(named(card, "Make your card first")).toBe(true);
    expect(words(card)).toContain("The person you invite sees your name before they join");
    expect(named(card, "Make your card")).toBe(true);
    expect(named(people("invite-terms"), "We’ve updated our terms")).toBe(true);
    expect(named(people("list"), "Make your card first")).toBe(false);
  });

  it("offers a way to open an invite link someone sent, on a phone", () => {
    expect(named(people("list"), "Open an invite link")).toBe(true);
    expect(named(people("web"), "Open an invite link")).toBe(false);
  });

  it("says why an invite wasn't made, as an alert", () => {
    expect(people("invite-error")).toMatch(/role="alert"[^>]*>You’ve made a lot of invites today\. Try again tomorrow\.</);
  });

  it("reads only on a web device: no invite, no Not them, and says to accept invites on the phone", () => {
    const page = words(people("web"));
    expect(page).toContain("Accept invites on your phone.");
    expect(page).not.toContain("Invite someone");
    expect(page).not.toContain("Not them");
    expect(page).toContain("Sam");
    expect(words(people("web-empty"))).toContain("No one yet. Invite someone from the Sylo app on your phone.");
  });

  it("lets the desktop app label, remove and block, but not invite", () => {
    const page = words(people("desktop"));
    expect(page).toContain("Make invites on your phone. Here you can label, remove or block people.");
    expect(page).not.toContain("Invite someone");
  });

  it("speaks Korean and Spanish with no English left", () => {
    for (const locale of ["ko", "es"] as const) {
      const page = words(people("list", locale));
      expect(page, locale).not.toMatch(/\b(?:Invite someone|Just joined|Contacts|Open invites|Not them|Labels are only)\b/);
    }
    expect(people("list", "ko")).toContain('aria-label="Jack, 가족, 나만 볼 수 있어요"');
    expect(people("list", "es")).toContain('aria-label="Jack, Familia, solo tú lo ves"');
  });
});

describe("photos", () => {
  it("draws a contact's photo over their initials with Hide photo, and Show photo once hidden", () => {
    const shown = contactPage("contact-photo");
    expect(shown).toContain("<img");
    expect(words(shown)).toContain("Hide photo");
    const hidden = contactPage("contact-photo-hidden");
    expect(hidden).not.toContain("<img");
    expect(words(hidden)).toContain("Show photo");
    expect(words(contactPage("contact"))).not.toMatch(/(?:Hide|Show) photo/);
    expect(words(contactPage("contact-photo-web"))).not.toContain("Hide photo");
  });

  it("adds, changes and removes the person's own on a phone that can, and says who sees it", () => {
    const add = words(cardPage("card-add-photo"));
    expect(add).toContain("Add a photo");
    expect(add).toContain("Someone you remove keeps the last one they saw.");
    expect(add).not.toContain("Remove photo");
    const has = cardPage("card-photo");
    expect(has).toContain("<img");
    expect(words(has)).toContain("Change photo");
    expect(words(has)).toContain("Remove photo");
    expect(cardPage("card-photo-error")).toMatch(/role="alert"[^>]*>That picture can’t be used/);
    expect(words(cardPage("card"))).not.toContain("photo");
    expect(cardPage("card-photo-desktop")).toContain("<img");
    expect(words(cardPage("card-photo-desktop"))).not.toMatch(/(?:Add|Change|Remove) (?:a )?photo/);
  });

  it("says all of it in Korean and Spanish", () => {
    for (const locale of ["ko", "es"] as const) {
      const page = words(cardPage("card-photo", locale)) + words(cardPage("card-add-photo", locale)) + words(contactPage("contact-photo", locale));
      expect(page, locale).not.toMatch(/photo/);
    }
  });
});

describe("a contact's page, every state", () => {
  it("shows their initials, birthday, the label chips only the person sees, the safety code row, and Remove, Block, Report", () => {
    const html = contactPage("contact");
    const page = words(html);
    expect(html).toMatch(/role="heading"[^>]*>Jack</);
    expect(page).toContain("Birthday · March 14");
    expect(page).toContain("Only you see this");
    expect(named(html, "Family, only you see this")).toBe(true);
    expect(html).toMatch(/aria-checked="true"[^>]*aria-label="Family, only you see this"|aria-label="Family, only you see this"[^>]*aria-checked="true"/);
    expect(named(html, "Friends, only you see this")).toBe(true);
    expect(named(html, "Trusted, only you see this")).toBe(true);
    expect(html).toMatch(/role="radiogroup"[^>]*aria-label="Label"|aria-label="Label"[^>]*role="radiogroup"/);
    expect(page).toContain("Check it’s really Jack");
    // tucked away: the code isn't drawn until asked for
    expect(page).not.toContain("12345");
    for (const act of ["Remove", "Block", "Report"]) expect(page).toContain(act);
  });

  it("has Message under the photo and Mute once there is a chat, or says they can't get messages yet, where this device has chats", () => {
    const html = (element: ReturnType<typeof createElement>) => (setLocale("en"), renderToStaticMarkup(element));
    const talking = html(chatPage(EXAMPLES.talking));
    expect(talking).toContain(">Message<");
    expect(talking).toContain("Mute");
    const notYet = html(chatPage(EXAMPLES.notYet));
    expect(notYet).toContain("Jack can’t get messages yet");
    expect(notYet).not.toContain(">Message<");
    expect(notYet).not.toContain("Mute");
    // without chats the page is the one it was
    expect(html(contactOf(CONTACT_CASES[0] as ContactCase))).not.toMatch(/>Message<|Mute|get messages yet/u);
  });

  it("says the keys moved, or don't match, as the Sylo's list says them; and says nothing alarming for the person's own stale pin", () => {
    expect(words(contactPage("contact-moved"))).toContain("Waiting for Sam’s new keys.");
    expect(contactPage("contact-changed")).toMatch(/role="alert"[^>]*>Jack’s keys don’t match\. Remove them and connect again\.</);
    expect(words(contactPage("contact-own-stale"))).not.toMatch(/keys|don’t match|Waiting/);
    // a code read alone never says moved: only the list does
    expect(words(contactPage("contact"))).not.toMatch(/Waiting for|don’t match/);
  });

  it("asks once under Block before it blocks, and says what didn't go through", () => {
    const page = words(contactPage("contact-confirm-block"));
    expect(page).toContain("Blocks Jack. They can’t reach you, and aren’t told.");
    expect(page).toContain("Cancel");
    expect(page).toContain("That didn’t go through.");
    expect(page).not.toContain("30 days");
  });

  it("says under either act how long what they sent can be reported, where contacts can send this person things", () => {
    const kept = "You can still report what they sent you for up to 30 days.";
    expect(words(contactPage("contact-confirm-remove"))).toContain(`Removes Jack from your contacts. They aren’t told. ${kept}`);
    expect(words(contactPage("contact"))).not.toContain(kept);
  });

  it("changes nothing on a web device: no Remove or Block, the chips shown but not chosen", () => {
    const html = contactPage("contact-web");
    const page = words(html);
    expect(page).toContain("Change this on your phone or computer.");
    expect(page).not.toMatch(/\bRemove\b|\bBlock\b/);
    expect(html).toMatch(/aria-disabled="true"[^>]*aria-label="Family, only you see this"|aria-label="Family, only you see this"[^>]*aria-disabled="true"/);
  });

  it("says a contact that went away is gone, in neutral words, with the way back", () => {
    const page = words(contactPage("contact-gone"));
    expect(page).toContain("You’re not connected to this person any more.");
    expect(page).toContain("Back to People");
    expect(page).not.toMatch(/left Sylo|deleted/);
    expect(contactPage("contact-loading")).toContain('aria-label="Loading your people"');
    expect(words(contactPage("contact-problem"))).toContain("Try again");
  });

  it("speaks Korean and Spanish", () => {
    expect(contactPage("contact", "ko")).toContain('aria-label="가족, 나만 볼 수 있어요"');
    expect(words(contactPage("contact", "es"))).toContain("Comprobar que es Jack");
  });
});

describe("My card, every state", () => {
  it("has their initials, the name field, the birthday from personal info, Save and the safety code row", () => {
    const html = cardPage("card");
    const page = words(html);
    expect(page).toContain("Your contacts see this.");
    expect(html).toMatch(/aria-label="Name"/);
    // people are initials here, never a creature to pick
    expect(page).toMatch(/\bH\b/);
    expect(html).not.toMatch(/Creature|role="radiogroup"/);
    expect(page).toContain("Share my birthday");
    expect(page).toContain("March 14, 1990, from your personal info");
    expect(page).toContain("Save");
    expect(page).toContain("Your safety code");
  });

  it("asks for a name, and says where to add a birthday", () => {
    const page = words(cardPage("card-no-birthday"));
    expect(page).toContain("Add your name.");
    expect(page).toContain("Add your birthday in Personal info first.");
  });

  it("is read-only on a computer: no Save, and says to change it on the phone", () => {
    const page = words(cardPage("card-desktop"));
    expect(page).toContain("Change your card on your phone.");
    expect(page).not.toMatch(/\bSave\b/);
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
  ...["list", "empty", "web"].map((name) => ({ name, element: () => peopleOf(PEOPLE_CASES.find((c) => c.name === name) as PeopleCase) })),
  ...["contact", "contact-confirm-block", "contact-photo"].map((name) => ({
    name,
    element: () => contactOf(CONTACT_CASES.find((c) => c.name === name) as ContactCase),
  })),
  ...["card", "card-photo", "card-photo-error"].map((name) => ({ name, element: () => cardOf(CARD_CASES.find((c) => c.name === name) as CardCase) })),
  { name: "contact-chat", element: () => chatPage(EXAMPLES.talking) },
  { name: "contact-not-yet", element: () => chatPage(EXAMPLES.notYet) },
];

function sheet(combo: (typeof COMBOS)[number]): string {
  const fragments = SHOWN.map((shown) => {
    scaling.scale = combo.scale;
    scaling.dark = combo.dark;
    scaling.width = combo.width;
    const key = `${shown.name}-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x`;
    AppRegistry.registerComponent(
      "people",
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
    const { element, getStyleElement } = AppRegistry.getApplication("people", {});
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
      // words a box clips: a card's hidden edge, or a sideways scroll whose last chip runs past it ("Truste")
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

describe("the People pages, drawn in a real browser", () => {
  it("keep every word inside the column with nothing cut, at a phone's width and a desktop's, light and dark, at 1x and 2x text", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("people-screens.render: no browser; the render was skipped");
      return;
    }
    const got: Probe[] = [];
    for (const combo of COMBOS) {
      const html = sheet(combo);
      const measured = measure(chrome, html, 1800, 2400) as Probe[] | null;
      if (measured === null) {
        expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
        console.warn("people-screens.render: the browser did not draw the page; the render was skipped");
        return;
      }
      got.push(...measured);
      if (node.env.SHEET) {
        const at = `${node.env.SHEET}/people-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x.png`;
        console.warn("sheet", shoot(chrome, html, 1800, 2400, at) === null ? "failed" : at);
      }
    }
    expect(got).toHaveLength(SHOWN.length * COMBOS.length);
    expect(got.filter((g) => g.past.length > 0).map((g) => `${g.case}: ${g.past.join(" | ")}`)).toEqual([]);
    expect(got.filter((g) => g.cut.length > 0).map((g) => `${g.case}: ${g.cut.join(" | ")}`)).toEqual([]);
  }, 180_000);
});
