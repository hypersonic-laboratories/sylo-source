/**
 * The request and question cards (the people spec, rules 69 and 70), drawn by react-native-web with the app's own parts from their state alone:
 *
 * - **Every state, both ways:** a request and a question that wait, a reply being typed and one refused, the times of a reminder, what the person answered with how
 *   far that got, expired, withdrawn, closed; and the person's own, sending, sent, answered, expired, withdrawn, not sent. Someone who isn't a contact any more.
 * - **What no card says:** that something arrived, was opened or was read before its answer says so, or that someone blocked, muted or removed anyone.
 * - **VoiceOver and TalkBack:** each control by its name, with what a press tells the other person; no creature beside a person; English, Spanish and Korean.
 * - **A real browser:** at a phone's width and a desktop's, light and dark, 1x and 2x text, no word is cut and nothing runs past its column. Set SHEET=<folder> to
 *   leave the contact sheets there. Needs a Chrome (ui/headlessChrome.ts); a machine with none says so and stands down.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import type { RequestCard as HeldCard } from "../../../core/people/request-cards.ts";
import type { ActProblem } from "../../../core/people/requests-client.ts";
import { cardOf } from "../../../core/people/test-requests.ts";
import { setLocale } from "../../../i18n/index.ts";
import type { Locale } from "../../../i18n/locales.ts";
import { chrome, measure, node, REQUIRE, shoot } from "../../../ui/headlessChrome.ts";

const scaling = vi.hoisted(() => ({ scale: 1, dark: false, width: 390 }));

vi.mock("@/session/session", () => ({ useSession: () => undefined }));
vi.mock("@/state/onboarding", () => ({ useOnboarding: () => "hedgehog", usePersonName: () => undefined }));
vi.mock("@/presence/rig/Avatar", () => ({ Avatar: () => null }));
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
  return {
    ...web,
    Text: scaled(web.Text),
    TextInput: scaled((web as unknown as { TextInput: React.ElementType }).TextInput),
    useWindowDimensions: () => ({ width: scaling.width, height: 844, scale: 1, fontScale: scaling.scale }),
  };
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
// the marks these cards draw, as line glyphs of the symbol's own size, so a sheet reads as a phone does; any other is a dot
vi.mock("expo-symbols", async () => {
  const { createElement: h } = await import("react");
  const paths: Record<string, string> = {
    ellipsis: "M5 12h.01M12 12h.01M19 12h.01",
    checkmark: "M4 13l5 5L20 6",
    minus: "M5 12h14",
    clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2",
    "arrow.up": "M12 20V4M5 11l7-7 7 7",
    "arrow.uturn.backward": "M9 5L4 10l5 5M4 10h10a5 5 0 0 1 0 10h-3",
    exclamationmark: "M12 4v10M12 19h.01",
    "bell.slash": "M6 17h12l-2-3V9a4 4 0 0 0-8 0v5zM4 4l16 16",
    bell: "M6 17h12l-2-3V9a4 4 0 0 0-8 0v5z",
    flag: "M6 21V4h11l-2 4 2 4H6",
    nosign: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M6 6l12 12",
    "person.fill": "M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8M4 21a8 8 0 0 1 16 0",
  };
  return {
    SymbolView: ({ name, size = 20, tintColor }: { name: string | { ios?: string }; size?: number; tintColor?: string }) => {
      const ios = typeof name === "string" ? name : (name.ios ?? "");
      const line = {
        d: paths[ios] ?? "M12 12h.01",
        stroke: tintColor ?? "currentColor",
        strokeWidth: ios === "ellipsis" ? 3 : 2.4,
        fill: "none",
        strokeLinecap: "round" as const,
      };
      return h("svg", { width: size, height: size, viewBox: "0 0 24 24", "aria-hidden": true, style: { flexShrink: 0 } }, h("path", line));
    },
  };
});
vi.mock("../../../../modules/sylo-clamp", () => ({ SyloClampText: null }));
vi.mock("../../../design/haptics", () => ({ haptic: () => {} }));
vi.mock("../../../design/useReducedMotion", () => ({
  useReducedMotion: () => true,
  useReduceTransparency: () => false,
  useAmbientMotion: () => false,
  announce: () => {},
}));
vi.mock("../../../design/theme", async () => {
  const { colors, elevation } = await import("../../../design/tokens");
  return {
    useFloatColors: () => colors[scaling.dark ? "dark" : "light"],
    useTheme: () => {
      const scheme = scaling.dark ? "dark" : "light";
      return {
        scheme,
        isDark: scaling.dark,
        colors: colors[scheme],
        elevation: Object.fromEntries(Object.entries(elevation).map(([k, v]) => [k, v[scheme]])),
        light: { glow: { cta: "", picked: "" } },
        i: scaling.dark ? 1 : 0,
        background: "none",
      };
    },
  };
});
vi.mock("@/ui", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  const ButtonModule = await import("../../../ui/Button");
  const typeset = await import("../../../ui/typeset");
  const options = await import("../../../ui/optionLayout");
  return {
    Text: (await import("../../../ui/Text")).Text,
    Field: (await import("../../../ui/Field")).Field,
    Button: (await import("../../../ui/Button")).Button,
    PressableScale: (await import("../../../ui/PressableScale")).PressableScale,
    EvenOptions: (await import("../../../ui/EvenOptions")).EvenOptions,
    // the bones' light runs on the frame clock, which this test has none of: drawn as the named box a screen reader hears
    Skeleton: ({ label }: { label: string }) => h(web.View, { accessibilityLabel: label, accessibilityRole: "progressbar", style: { height: 60 } }),
    SkeletonText: () => null,
    labelWidth: options.labelWidth,
    narrowestWidth: options.narrowestWidth,
    lastWordsTogether: typeset.lastWordsTogether,
    headLine: typeset.headLine,
    useFirstLine: (await import("../../../ui/useFirstLine")).useFirstLine,
    BalancedText: (await import("../../../ui/BalancedText")).BalancedText,
    LetterDisc: () => null,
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
  const parts = await original<typeof import("../../settings/parts")>();
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return {
    ...parts,
    // with the page's own gutter (layout.gutter.compact), so a card is as wide here as on a phone
    SettingsPage: ({ title, children }: { title: string; children?: unknown }) =>
      h(web.View, { style: { paddingHorizontal: 16 } }, h(web.Text, { role: "heading", "aria-level": 1 }, title), children as never),
  };
});

import { filePathOf } from "../../../../test-support/file-path";
import { cardHold } from "../../chat/card-hold.ts";
import { RequestCard } from "./RequestCard.tsx";
import { RequestMenu, type RequestMenuState } from "./RequestMenu.tsx";
import { type CardDoing, RESTING } from "./request-acts.ts";
import { requestView } from "./request-view.ts";

const NOW = new Date(2026, 11, 23, 14, 20).getTime();
const DAY = 86_400_000;
const AT = NOW - 6 * 60_000;
const noop = () => {};

/** A picture that stands for a photo: a small drawing, as the test makes no JPEG. */
const PHOTO = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#6a8f7b"/><circle cx="4" cy="3" r="1.6" fill="#f3d9c4"/><circle cx="4" cy="8" r="3" fill="#33475b"/></svg>')}`;
const SAM = { name: "Sam Lee" };
const LONG =
  "Hi! We’re away from the 3rd to the 12th and I wondered if you could look in on the house while we’re gone. The plants in the kitchen need water every other day, the ones on the balcony only if it hasn’t rained, and the post should come in so the box doesn’t fill up. The key is with Marta on the second floor, and there’s a list on the fridge with everything else, the alarm code aside, which I’ll tell you on the phone.";

type Fields = Parameters<typeof cardOf>[1] & { answerText?: string };
interface Case {
  readonly name: string;
  readonly card: Fields;
  readonly contact?: { readonly name?: string; readonly photo?: string } | undefined;
  readonly doing?: Partial<CardDoing>;
}
const refused = (problem: ActProblem, rest: Partial<CardDoing> = {}): Partial<CardDoing> => ({ ...rest, problem });
const REPLY = "I can on Friday, not before.";

const ANSWERED_ELSEWHERE: Fields = { state: "answered", linked: "todo", answer: { did: "on_it", at: NOW, state: "sent" } };

const CASES: readonly Case[] = [
  { name: "in-request", card: {} },
  { name: "in-ask", card: { kind: "ask", text: "Are you coming on Saturday?" }, contact: { ...SAM, photo: PHOTO } },
  { name: "in-adding", card: {}, doing: { busy: "todo" } },
  { name: "in-remind", card: {}, doing: { step: "remind" } },
  { name: "in-reply", card: { kind: "ask", text: "Are you coming on Saturday?" }, doing: { step: "reply", draft: REPLY } },
  { name: "in-reply-refused", card: {}, doing: refused("contact_changed", { step: "reply", draft: REPLY }) },
  // another device of the person's answered as they typed here, or its time ran out: with Send never pressed, and pressed
  { name: "in-unsent", card: ANSWERED_ELSEWHERE, doing: { step: "reply", draft: REPLY } },
  { name: "in-unsent-pressed", card: ANSWERED_ELSEWHERE, doing: refused("closed", { step: "reply", draft: REPLY }) },
  { name: "in-unsent-empty", card: ANSWERED_ELSEWHERE, doing: { step: "reply" } },
  {
    name: "in-unsent-replied",
    card: {
      kind: "ask",
      text: "Are you coming on Saturday?",
      state: "answered",
      answer: { long: true, at: NOW, state: "sent" },
      answerText: "Yes, around eight.",
    },
    doing: { step: "reply", draft: REPLY },
  },
  { name: "in-unsent-expired", card: { exp: NOW - 1 }, doing: { step: "reply", draft: REPLY } },
  { name: "in-list-full", card: {}, doing: refused("list_full") },
  { name: "in-long", card: { text: LONG }, contact: { name: "Maximiliana Fernández-Villaverde de la Torre", photo: PHOTO } },
  { name: "in-no-contact", card: {}, contact: undefined },
  { name: "in-todo", card: { state: "answered", linked: "todo", answer: { did: "on_it", at: NOW, state: "sent" } } },
  { name: "in-reminder", card: { state: "answered", linked: "reminder", answer: { did: "on_it", at: NOW, state: "sending" } } },
  { name: "in-seen", card: { state: "answered", answer: { did: "seen", at: NOW, state: "failed" } } },
  {
    name: "in-replied",
    card: {
      kind: "ask",
      text: "Are you coming on Saturday?",
      state: "answered",
      answer: { long: true, at: NOW, state: "sent" },
      answerText: "Yes, around eight.",
    },
  },
  { name: "in-expired", card: { exp: NOW - 1 } },
  { name: "in-withdrawn", card: { state: "withdrawn", text: undefined } },
  { name: "in-closed", card: { state: "closed" } },
  { name: "in-other", card: { kind: "other", text: undefined } },
  { name: "out-sending", card: { way: "out", state: "sending", at: undefined, exp: undefined } },
  { name: "out-clock", card: { way: "out", state: "sending", clock: true } },
  { name: "out-sent", card: { way: "out", state: "sent" } },
  { name: "out-ask-sent", card: { way: "out", kind: "ask", state: "sent", text: "Which train are you on?" }, contact: { ...SAM, photo: PHOTO } },
  { name: "out-on-it", card: { way: "out", state: "answered", answer: { did: "on_it", at: NOW } } },
  { name: "out-seen", card: { way: "out", state: "answered", answer: { did: "seen", at: NOW } } },
  {
    name: "out-answered",
    card: {
      way: "out",
      kind: "ask",
      state: "answered",
      text: "Which train are you on?",
      answer: { long: true, at: NOW },
      answerText: "The 18:40. I’ll call from the platform.",
    },
    contact: { ...SAM, photo: PHOTO },
  },
  { name: "out-expired", card: { way: "out", state: "expired" } },
  { name: "out-withdrawn", card: { way: "out", state: "withdrawn" } },
  { name: "out-failed", card: { way: "out", state: "failed" } },
];

function held({ card }: Case): HeldCard {
  const { answerText, ...frame } = card;
  const { type: _, ...rest } = cardOf(1, { made: AT, at: AT, exp: NOW + 7 * DAY, text: "Can you water the plants this week?", ...frame });
  return { ...rest, ...(answerText === undefined ? {} : { answerText }) };
}

function elementOf(c: Case) {
  const view = requestView(held(c), "contact" in c ? c.contact : SAM, NOW);
  return createElement(RequestCard, { view, doing: { ...RESTING, ...c.doing }, now: NOW, onStep: noop, onDraft: noop, onAct: noop, onMenu: noop });
}

const MENU: RequestMenuState = { name: "Sam Lee", contact: true, muted: false, canBlock: true, confirming: false, busy: undefined, error: undefined };
const MENUS: readonly { readonly name: string; readonly state: RequestMenuState }[] = [
  { name: "menu", state: MENU },
  { name: "menu-block", state: { ...MENU, muted: true, confirming: true } },
  { name: "menu-no-contact", state: { ...MENU, name: undefined, contact: false } },
  { name: "menu-web", state: { ...MENU, canBlock: false } },
];
const menuOf = (state: RequestMenuState) => createElement(RequestMenu, { state, onMute: noop, onReport: noop, onAskBlock: noop, onBlock: noop, onClose: noop });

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
    .replace(/[\s\u00A0]+/gu, " ");
const find = (name: string): Case => CASES.find((c) => c.name === name) as Case;
const page = (name: string, locale: Locale = "en") => drawn(elementOf(find(name)), locale);
// the ⋯ says whose card it is after its own word: held by a test of its own
const buttons = (html: string) => [...html.matchAll(/<button[^>]*aria-label="([^"]*)"/gu)].map((m) => m[1]?.replace(/^(More|Más), .+$/u, "$1"));

describe("a card that waits for the person", () => {
  it("names who sent it, shows their words, and offers a request's four answers", () => {
    const html = page("in-request");
    expect(words(html)).toContain("Sam Lee Sent you a request · 2:14 PM");
    expect(html).toContain('aria-label="Sam Lee sent you a request"');
    expect(words(html)).toContain("Can you water the plants this week?");
    expect(buttons(html)).toEqual(["More", "Add to To Do", "Not now", "Remind me", "Reply"]);
  });

  it("offers a question's two", () => {
    expect(words(page("in-ask"))).toContain("Sam Lee Asked you a question");
    expect(buttons(page("in-ask"))).toEqual(["More", "Reply", "Not now"]);
  });

  it("keeps the words typed on the card when a reply is refused, and says what to do", () => {
    const html = page("in-reply-refused");
    expect(html).toContain(REPLY);
    expect(html).toContain('role="alert"');
    expect(words(html)).toContain("Sam Lee’s keys don’t match.");
    expect(buttons(html)).toEqual(["More", "Send", "Cancel"]);
  });

  it("offers four times for a reminder in the buttons' place", () => {
    expect(buttons(page("in-remind"))).toEqual([
      "More",
      "In an hour, 3:20\u00a0PM",
      "This evening, 6:00\u00a0PM",
      "Tomorrow morning, 9:00\u00a0AM",
      "In a week, Wed 9:00\u00a0AM",
      "Cancel",
    ]);
  });

  it("says A contact for someone who isn't one any more", () => {
    expect(words(page("in-no-contact"))).toContain("A contact Sent you a request");
  });

  it("holds a long request whole, for Show all to open", () => {
    expect(words(page("in-long"))).toContain("which I’ll tell you on the phone.");
  });
});

describe("the ⋯", () => {
  it("is read with whose card it is, so two cards' aren't the same", () => {
    const labels = ["in-request", "in-ask", "out-sent", "in-no-contact"].map((name) => page(name).match(/<button[^>]*aria-label="(More[^"]*)"/u)?.[1]);
    expect(labels).toEqual([
      "More, Sam Lee sent you a request",
      "More, Sam Lee asked you a question",
      "More, You sent Sam Lee a request",
      "More, A contact sent you a request",
    ]);
  });
});

describe("a card that ended", () => {
  it("offers nothing but its menu, and says how it stands", () => {
    const said: Record<string, string> = {
      "in-todo": "Added to To Do Sent “On it”",
      "in-reminder": "Reminder set Sending “On it”",
      "in-seen": "You said not now Couldn’t send “Seen”",
      "in-replied": "You replied Yes, around eight.",
      "in-expired": "Expired",
      "in-withdrawn": "Sam Lee withdrew it",
      "in-closed": "No longer open",
      "in-other": "Sam Lee sent you a request. Update Sylo to read it.",
      "out-on-it": "Sam Lee answered “On it”",
      "out-seen": "Sam Lee answered “Seen”",
      "out-answered": "Sam Lee answered The 18:40.",
      "out-expired": "Expired with no answer",
      "out-withdrawn": "You withdrew it They may have read it already.",
      "out-failed": "Couldn’t send",
    };
    for (const [name, line] of Object.entries(said)) {
      expect(words(page(name)), name).toContain(line);
      expect(buttons(page(name)), name).toEqual(["More"]);
    }
  });

  it("says that it was already answered while a reply was being typed, and keeps the words to select", () => {
    for (const name of ["in-unsent", "in-unsent-pressed"]) {
      const html = page(name);
      expect(words(html), name).toContain(`Added to To Do Sent “On it” This was already answered. What you typed wasn’t sent. ${REPLY}`);
      expect(html, name).toContain('role="alert"');
      expect(html, name).not.toContain("<textarea");
    }
    expect(words(page("in-unsent-empty"))).toContain("This was already answered.");
    expect(words(page("in-unsent-empty"))).not.toContain("What you typed");
    expect(words(page("in-unsent-replied"))).toMatch(
      /You replied Yes, around eight\..*Sent This was already answered\. What you typed wasn’t sent\. I can on Friday/u,
    );
    expect(words(page("in-unsent-expired"))).toContain(`Expired What you typed wasn’t sent. ${REPLY}`);
  });

  it("says nothing of a reply on its way, nor of one that was taken though its result never came", () => {
    const own: Case = { ...find("in-replied"), doing: refused("no_answer", { step: "reply", draft: "Yes, around eight." }) };
    expect(words(drawn(elementOf(own)))).not.toMatch(/already answered|wasn’t sent|computer/u);
    const out: Case = { ...find("in-unsent"), doing: { step: "reply", draft: REPLY, busy: "reply" } };
    expect(words(drawn(elementOf(out)))).not.toMatch(/already answered|wasn’t sent/u);
  });

  it("offers Withdraw on the person's own while it is sending or sent, and says so of a wrong clock", () => {
    for (const name of ["out-sending", "out-clock", "out-sent", "out-ask-sent"]) {
      expect(buttons(page(name)), name).toEqual(["More", "Withdraw"]);
    }
    expect(words(page("out-sent"))).toContain("Sent · Open until Dec 30");
    expect(words(page("out-clock"))).toContain("Your computer’s clock is wrong.");
  });
});

describe("what a card never claims", () => {
  // two say more, and no more than is so: an answer of "Seen", in quotes as theirs, and that what was withdrawn may have been read
  const CLAIM = /\b(?:delivered|opened|received|read|seen|block\w*|mute\w*|removed|deleted)\b/iu;

  it("that a sent item arrived or was read, or that anyone blocked, muted or removed anyone", () => {
    for (const c of CASES.filter((each) => each.name.startsWith("out-") && !["out-seen", "out-withdrawn"].includes(each.name))) {
      const mine = words(drawn(elementOf(c))).replace(LONG, "");
      expect(mine, c.name).not.toMatch(CLAIM);
    }
    for (const name of ["in-closed", "in-expired", "in-withdrawn"]) {
      expect(words(page(name)), name).not.toMatch(CLAIM);
    }
  });

  it("draws the same for a request nobody answered, whatever the reason", () => {
    expect(page("out-expired")).toBe(drawn(elementOf({ name: "late", card: { way: "out", state: "sent", exp: NOW - 1 } })));
  });
});

describe("the menu", () => {
  const menu = (name: string) => drawn(menuOf(MENUS.find((m) => m.name === name)?.state as RequestMenuState));

  it("holds Mute, Report and Block, and asks once more before a block", () => {
    expect(words(menu("menu"))).toMatch(/Mute .*Report .*Block/u);
    expect(words(menu("menu"))).not.toContain("Blocks Sam Lee");
    expect(words(menu("menu-block"))).toContain("Unmute");
    expect(words(menu("menu-block"))).toContain(
      "Blocks Sam Lee. They can’t reach you, and aren’t told. You can still report what they sent you for up to 30 days.",
    );
  });

  it("still reports and blocks someone who isn't a contact any more, and has nothing of theirs to mute", () => {
    expect(words(menu("menu-no-contact"))).toMatch(/Report .*Block/u);
    expect(words(menu("menu-no-contact"))).not.toContain("Mute");
  });

  it("offers no block on a web device, which changes no link", () => {
    expect(words(menu("menu-web"))).toMatch(/Mute .*Report/u);
    expect(words(menu("menu-web"))).not.toContain("Block");
  });
});

describe("the languages", () => {
  it("speaks Korean and Spanish with no English left but the people's own words", () => {
    const theirs = [
      LONG,
      REPLY,
      ...CASES.flatMap((c) => [c.card.text, c.card.answerText, c.contact?.name]),
      "Can you water the plants this week?",
      "Sam Lee",
      "Sylo",
    ].filter((each): each is string => each !== undefined);
    for (const locale of ["ko", "es"] as const) {
      for (const each of [...CASES.map((c) => ({ name: c.name, element: elementOf(c) })), ...MENUS.map((m) => ({ name: m.name, element: menuOf(m.state) }))]) {
        const own = theirs.reduce((text, said) => text.replaceAll(said, ""), words(drawn(each.element, locale)));
        expect(own, `${locale} ${each.name}`).not.toMatch(/\b(?:the|you|your|sent|not|now|reply|answered|remind|add|more|report|open|expired|withdraw)\b/iu);
      }
    }
    // as shown with every area's catalog merged, where another screen's word for the same English could stand
    expect(words(drawn(menuOf(MENU), "ko"))).toMatch(/신고.*차단/u);
    expect(words(drawn(menuOf(MENU), "es"))).toMatch(/Reportar.*Bloquear/u);
    expect(buttons(page("in-request", "es"))).toEqual(["Más", "Agregar a Por hacer", "Ahora no", "Recordármelo", "Responder"]);
  });
});

// ── phone and desktop widths, light and dark, 1x and 2x text, drawn in a browser

const font = (file: string) => filePathOf(new URL(`../../../../assets/fonts/${file}`, import.meta.url));
const FACES = `
@font-face{font-family:"Inter-Regular";src:url("file://${font("inter-regular.ttf")}")}
@font-face{font-family:"Inter-Medium";src:url("file://${font("inter-medium.ttf")}")}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:600}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:500}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:400}`;
/** The chat's own column on a wide window (design/tokens `layout`), less its gutters. */
const COLUMN = 792;
interface Combo {
  readonly locale: Locale;
  readonly width: number;
  readonly dark: boolean;
  readonly scale: number;
}
const COMBOS: readonly Combo[] = (["en", "es", "ko"] as const).flatMap((locale) =>
  [390, 1280].flatMap((width) => [1, 2].flatMap((scale) => (locale === "en" ? [false, true] : [false]).map((dark) => ({ locale, width, dark, scale })))),
);
/** `under`: how far each second line under a closed card starts from the words above it. */
type Probe = { case: string; past: string[]; cut: string[]; under: number[] };
const SHOWN = [
  ...CASES.map((c) => ({ name: c.name, element: () => createElement(WebView, { style: cardHold }, elementOf(c)) })),
  ...MENUS.map((m) => ({ name: m.name, element: () => menuOf(m.state) })),
];

function sheet(combo: Combo): string {
  scaling.scale = combo.scale;
  scaling.dark = combo.dark;
  scaling.width = combo.width;
  setLocale(combo.locale);
  const fragments = SHOWN.map((shown) => {
    const key = `${shown.name}-${combo.locale}-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x`;
    AppRegistry.registerComponent(
      "requests",
      () => () =>
        createElement(
          WebView,
          {
            key,
            dataSet: { case: key },
            style: { width: Math.min(combo.width, COLUMN), paddingVertical: 16, paddingHorizontal: 16, backgroundColor: combo.dark ? "#0b0b0c" : "#ffffff" },
          },
          shown.element(),
        ),
    );
    const { element, getStyleElement } = AppRegistry.getApplication("requests", {});
    return { body: renderToStaticMarkup(element).replaceAll(' autofocus=""', ""), style: renderToStaticMarkup(getStyleElement()) };
  });
  scaling.scale = 1;
  scaling.dark = false;
  scaling.width = 390;
  setLocale("en");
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
    const start = (at) => [...at.querySelectorAll("*")].find((el) => el.childNodes.length === 1 && el.firstChild.nodeType === 3).getBoundingClientRect().left;
    const under = [...root.querySelectorAll('[data-testid="request-under"]')].map((el) => start(el) - start(root.querySelector('[data-testid="request-standing"]')));
    out.push({ case: root.dataset.case, past, cut, under });
  }
  document.getElementById("out").textContent = JSON.stringify(out);
});
</script>`;
}

/** The window a sheet is drawn in: wide enough for whole columns, and tall enough for every card. */
const windowOf = ({ width, scale }: Combo): [number, number] => (width === 390 ? [1980, scale === 1 ? 1900 : 3800] : [2400, scale === 1 ? 2700 : 3900]);

describe("the cards, drawn in a real browser", () => {
  it.each(COMBOS)(
    "keep every word inside the column with nothing cut: $locale, $width wide, dark $dark, $scale x text",
    (combo) => {
      if (!chrome) {
        expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
        console.warn("request-card.render: no browser; the render was skipped");
        return;
      }
      const html = sheet(combo);
      const got = measure(chrome, html, ...windowOf(combo)) as Probe[] | null;
      if (got === null) {
        expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
        console.warn("request-card.render: the browser did not draw the page; the render was skipped");
        return;
      }
      if (node.env.SHEET) {
        const at = `${node.env.SHEET}/cards-${combo.locale}-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x.png`;
        console.warn("sheet", shoot(chrome, html, ...windowOf(combo), at) === null ? "failed" : at);
      }
      expect(got).toHaveLength(SHOWN.length);
      expect(got.filter((g) => g.past.length > 0).map((g) => `${g.case}: ${g.past.join(" | ")}`)).toEqual([]);
      expect(got.filter((g) => g.cut.length > 0).map((g) => `${g.case}: ${g.cut.join(" | ")}`)).toEqual([]);
      // the second line of a closed card starts where the words above it do
      const seconds = got.flatMap((g) => g.under);
      expect(seconds.length).toBeGreaterThan(3);
      expect(seconds.filter((off) => Math.abs(off) > 0.5)).toEqual([]);
    },
    60_000,
  );
});
