/**
 * The chats with people, drawn by react-native-web from the example chats with the app's own rows, bubbles and header:
 *
 * - **VoiceOver and TalkBack:** the names a phone's screen reader reads on every row of the list and every message, in English, Korean and Spanish.
 * - **Largest text, small phones, long names:** drawn in a real browser (headless Chrome, Inter from the app's own files) at 390 and 320 pt, light and dark,
 *   at 1x and 2x text: nothing runs past the screen, and no words are cut but the ones a line of the list ends with "…". Set SHEET=<folder> to leave the
 *   contact sheets there. Needs a Chrome (ui/headlessChrome.ts); a machine with none says so and stands down.
 */

import { encodeBase64url } from "@sylo/protocol/base64url";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { afterEach, describe, expect, it, vi } from "vitest";

import { filePathOf } from "../../../test-support/file-path";
import { EXAMPLE_NOW, EXAMPLES, type Example, ExampleChats } from "../../core/chats/example-chats.ts";
import type { ListedChat, WhyNot } from "../../core/chats/face.ts";
import { setLocale } from "../../i18n/index.ts";
import type { Locale } from "../../i18n/locales.ts";
import { chrome, measure, node, REQUIRE, shoot } from "../../ui/headlessChrome.ts";

const scaling = vi.hoisted(() => ({ scale: 1, dark: false, width: 390 }));
/** Whether each message takes a swipe to answer it, by its words, as it was last drawn. */
const swipes = vi.hoisted(() => new Map<string, boolean>());

vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("react-native", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  const Scaled = ({ style, maxFontSizeMultiplier, ...rest }: { style?: unknown; maxFontSizeMultiplier?: number }) => {
    const sheet = (web as unknown as { StyleSheet: { flatten(style: unknown): object | undefined } }).StyleSheet;
    const flat = (sheet.flatten(style) ?? {}) as { fontSize?: number; lineHeight?: number };
    const k = maxFontSizeMultiplier ? Math.min(scaling.scale, maxFontSizeMultiplier) : scaling.scale;
    const next = { ...flat, fontSize: (flat.fontSize ?? 14) * k, ...(flat.lineHeight ? { lineHeight: flat.lineHeight * k } : {}) };
    return h(web.Text as React.ElementType, { ...rest, style: next });
  };
  return { ...web, Text: Scaled, useWindowDimensions: () => ({ width: scaling.width, height: 844, scale: 1, fontScale: scaling.scale }) };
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
  return {
    LinearGradient: ({ colors, style, children }: { colors: readonly string[]; style?: unknown; children?: ReactNode }) =>
      h(View, { style: [style, { backgroundImage: `linear-gradient(145deg, ${colors.join(", ")})` }] as never }, children),
  };
});
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("expo-symbols", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return {
    SymbolView: ({ size }: { size: number }) => h(web.View, { style: { width: size, height: size, borderRadius: size / 2, backgroundColor: "#8a8a99" } }),
  };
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
  const { PressableScale } = await import("../../ui/PressableScale");
  return {
    Text: (await import("../../ui/Text")).Text,
    Button: (await import("../../ui/Button")).Button,
    PressableScale,
    Glass: ({ style, children }: { style?: unknown; children?: ReactNode }) =>
      h(web.View, { style: [style, { backgroundColor: scaling.dark ? "#2a2a2e" : "#fff" }] as never }, children),
    GlassIconButton: ({ label }: { label: string }) =>
      h(web.View, { role: "button", "aria-label": label, style: { width: 44, height: 44, borderRadius: 22, backgroundColor: "#8a8a9940" } }),
  };
});
vi.mock("@/ui/BackButton", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return { BackButton: () => h(web.View, { style: { width: 44, height: 44, borderRadius: 22, backgroundColor: "#8a8a9940" } }) };
});
vi.mock("@/ui/EdgeFade", () => ({ EdgeFade: () => null }));
// the confirm over Remove is the side chats' alert, drawn by tests of its own
vi.mock("@/features/sidechats/ThreadMenu", () => ({ Dialog: () => null }));
vi.mock("@/ui/Skeleton", () => ({ Skeleton: () => null, SkeletonBlock: () => null }));
vi.mock("@/presence", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return {
    SyloPresence: ({ size }: { size: number }) => h(web.View, { style: { width: size, height: size, borderRadius: size / 2, backgroundColor: "#c9b8a6" } }),
  };
});
// a message's gestures and hold are the chat's own, with tests of their own: here the bubble stands in the box that names it
vi.mock("@/features/chat/Messages", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return { Holdable: ({ label, bubble, style }: { label: string; bubble: ReactNode; style: never }) => h(web.View, { "aria-label": label, style }, bubble) };
});
vi.mock("@/features/chat/SwipeReply", () => ({
  useSwipeReply: ({ id, enabled }: { id: string; enabled: boolean }) => {
    swipes.set(id, enabled);
    return null;
  },
}));
vi.mock("@/features/chat/SwipeSlide", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return { SwipeSlide: ({ style, children }: { style: never; children: ReactNode }) => h(web.View, { style }, children) };
});
vi.mock("@/features/chat/OpenMessageMark", () => ({ MarkOverlay: () => null }));
vi.mock("@/fx/StreamingText", async () => {
  const { createElement: h } = await import("react");
  return { renderSpans: (spans: readonly { text: string }[]) => spans.map((span, key) => h("span", { key }, span.text)) };
});

import { FirstMessage, InBoxPlace } from "./ChatParts.tsx";
import { chatPeople, type PersonFace } from "./chat-people.ts";
import { ContactRow, ListedRow, SideChatRow, SyloListRow } from "./ListRows.tsx";
import { PersonHeader } from "./PersonHeader.tsx";
import { PersonRow } from "./PersonRow.tsx";
import { type PersonThread, PersonThreadScope } from "./person-thread.ts";
import { createThreadRows } from "./thread-rows.ts";

const noop = () => {};
const LONG_NAME = "Maximiliana Konstantinopolska-Wolfeschlegelsteinhausen";
const LONG_WORD = "Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft";
const LONG: Example = {
  ...EXAMPLES.talking,
  // a person of their own, so the talking example keeps its name
  account: encodeBase64url(new Uint8Array(32).fill(250)),
  name: LONG_NAME,
  unread: 4000,
  rows: [
    { is: "words", mine: false, words: LONG_WORD, ago: 9 * 60_000 },
    { is: "words", mine: true, words: `https://example.com/${LONG_WORD}`, ago: 8 * 60_000, state: "sent", answers: 0 },
    { is: "words", mine: false, words: "مرحبا، هل نلتقي غدا في الساعة السابعة؟", ago: 7 * 60_000 },
    { is: "removed", mine: false, ago: 6 * 60_000 },
    { is: "words", mine: true, words: "x", ago: 5 * 60_000, state: "failed" },
    { is: "words", mine: true, words: "Can we do 8 instead, if that is all right with your sister?", ago: 4 * 60_000, state: "waiting" },
  ],
};
const faceOf = (each: Example): PersonFace => ({ id: each.account, account: each.account, name: each.name }) as PersonFace;
const PEOPLE = chatPeople([...Object.values(EXAMPLES), LONG].map(faceOf), true);

/** One chat's rows, one under another as the list has them. */
function thread(example: Example, mayWrite = true): ReactElement {
  const chat = new ExampleChats({ of: [example] }).open(example.account);
  const rows = createThreadRows();
  const laid = rows.lay(rows.items(chat?.view.rows ?? []), EXAMPLE_NOW);
  const value: PersonThread = { name: example.name, mayWrite, answer: noop, retry: noop, goTo: noop };
  return createElement(
    PersonThreadScope.Provider,
    { value },
    createElement(WebView, { style: { paddingHorizontal: 16 } }, ...laid.map((item) => createElement(PersonRow, { key: item.id, item }))),
  );
}
const header = (example: Example) =>
  createElement(
    WebView,
    { style: { height: 110 } },
    createElement(PersonHeader, {
      person: { account: example.account, name: example.name, photo: undefined },
      isAlone: false,
      onBack: noop,
      onPerson: noop,
      onMore: noop,
      onLayout: noop,
    }),
  );
const listed = (example: Example) => {
  const { view } = new ExampleChats({ of: [example] });
  return [...view.shown, ...view.hidden][0] as ListedChat;
};
const row = (example: Example, isSmall = false) =>
  createElement(ListedRow, {
    key: `${example.name}${isSmall}`,
    chat: listed(example),
    person: PEOPLE.of(example.account),
    now: EXAMPLE_NOW,
    isSmall,
    onOpen: noop,
    onHold: noop,
  });
const list = () =>
  createElement(
    WebView,
    null,
    createElement(SyloListRow, {
      sylo: { name: "Sylo", unread: true, last: { words: "Moved. Your sister has the new time, and the table is held.", at: EXAMPLE_NOW } },
      now: EXAMPLE_NOW,
      onOpen: noop,
    }),
    ...[EXAMPLES.talking, EXAMPLES.mineLast, EXAMPLES.muted, EXAMPLES.failed, EXAMPLES.theyWait, EXAMPLES.unreadHere].map((each) => row(each)),
    createElement(ListedRow, { chat: listed(LONG), person: faceOf(LONG), now: EXAMPLE_NOW, onOpen: noop }),
    createElement(ContactRow, { person: faceOf(LONG), line: "Maximiliana can’t get messages yet", onOpen: undefined }),
    createElement(SideChatRow, {
      side: { id: "s", title: "Lisbon trip with everyone from the choir", at: EXAMPLE_NOW, unread: true },
      now: EXAMPLE_NOW,
      onOpen: noop,
    }),
  );
const WHY: readonly WhyNot[] = ["link_again", "not_connected", "closed", "broken", "update", "shut", "elsewhere"];
const why = () =>
  createElement(
    WebView,
    { style: { paddingHorizontal: 16 } },
    ...WHY.map((each) => createElement(InBoxPlace, { key: each, why: each, name: LONG_NAME, onInvite: noop })),
  );

const html = (element: ReactElement, locale: Locale = "en") => {
  setLocale(locale);
  return renderToStaticMarkup(element);
};
const names = (markup: string) => [...markup.matchAll(/aria-label="([^"]*)"/gu)].map((found) => found[1]);
const text = (markup: string) =>
  markup
    .replace(/<[^>]*>/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
afterEach(() => setLocale("en"));

describe("a screen reader", () => {
  it("hears each chat of the list as one sentence", () => {
    const heard = names(html(list()));
    expect(heard[0]).toMatch(/^Sylo, main chat, New reply, Moved\./u);
    expect(heard[1]).toMatch(/^Sam Lee, 1 new message, /u);
    expect(heard[3]).toMatch(/, Muted$/u);
    expect(heard).toHaveLength(10);
    expect(heard.at(-2)).toBe(`${LONG_NAME}, Maximiliana can’t get messages yet`);
  });

  it("hears each message with who said it, what it answers and how it stands", () => {
    const heard = names(html(thread(LONG)));
    expect(heard[0]).toBe(`Maximiliana: ${LONG_WORD}`);
    expect(heard[1]).toBe(`You: https://example.com/${LONG_WORD}. In answer to Maximiliana: ${LONG_WORD}`);
    expect(heard).toContain("Not sent. Try again");
    expect(heard.at(-1)).toMatch(/\. Waiting$/u);
  });

  it("hears it in Korean and Spanish", () => {
    expect(names(html(row(EXAMPLES.talking), "ko"))[0]).toMatch(/^Sam Lee, 새 메시지 1개/u);
    expect(names(html(row(EXAMPLES.talking), "es"))[0]).toMatch(/^Sam Lee, 1 mensaje nuevo/u);
  });
});

describe("a chat's words", () => {
  it("offer Try again only while one may write", () => {
    expect(text(html(thread(EXAMPLES.failed)))).toContain("Not sent. Try again");
    const shut = text(html(thread(EXAMPLES.failed, false)));
    expect(shut).toContain("Not sent");
    expect(shut).not.toContain("Try again");
  });

  it("take a swipe to answer only where there is something to answer and one may write", () => {
    const keys = (example: Example) => new ExampleChats({ of: [example] }).open(example.account)?.view.rows ?? [];
    const taken = (example: Example, mayWrite = true) => {
      swipes.clear();
      html(thread(example, mayWrite));
      return keys(example).flatMap((row) => (row.is === "words" ? [`${row.state ?? "there"} ${swipes.get(row.key)}`] : []));
    };
    expect(taken(EXAMPLES.failed)).toEqual(["there true", "there true", "there true", "failed false"]);
    expect(taken(EXAMPLES.theyWait)).toContain("waiting false");
    expect(taken(EXAMPLES.failed, false).every((each) => each.endsWith("false"))).toBe(true);
  });

  it("say Sent under the newest of one's own alone", () => {
    expect(text(html(thread(EXAMPLES.talking))).match(/\bSent\b/gu)).toHaveLength(1);
  });

  it("begin a chat by who it is with", () => {
    const person = { account: EXAMPLES.empty.account, name: EXAMPLES.empty.name, photo: undefined };
    expect(text(html(createElement(FirstMessage, { person })))).toContain(`Say hi to ${EXAMPLES.empty.name.split(" ")[0]}`);
  });

  it("offer a new invite for a link that has to be made again, and nothing to press for the rest", () => {
    const pressed = WHY.filter((each) => html(createElement(InBoxPlace, { why: each, name: "Sam", onInvite: noop })).includes('role="button"'));
    expect(pressed).toEqual(["link_again"]);
  });

  it("say under an empty chat in a browser what holds there, and a phone's words elsewhere (the chats spec, rule 55.9)", () => {
    const person = { account: EXAMPLES.empty.account, name: EXAMPLES.empty.name, photo: undefined };
    const browser = text(html(createElement(FirstMessage, { person, isBrowser: true })));
    expect(browser).toContain("Your Sylo has no key to this chat. When it uses this computer, it can see this page and type in it.");
    expect(browser).not.toContain("can’t read");
    expect(text(html(createElement(FirstMessage, { person })))).toContain("Your Sylo can’t read this chat.");
  });

  it("say where a browser's chat is begun, with nothing to press, and offer Unlock where a browser's key page is locked", () => {
    const elsewhere = html(createElement(InBoxPlace, { why: "elsewhere", name: "Sam", onInvite: noop }));
    expect(text(elsewhere)).toContain("Start this chat in the Sylo app on your phone or computer.");
    expect(elsewhere).not.toContain('role="button"');
    let unlocked = 0;
    const lock = { unlock: () => (unlocked += 1), isUnlocking: false };
    const locked = html(createElement(InBoxPlace, { why: "shut", name: "Sam", onInvite: noop, lock }));
    expect(text(locked)).toContain("Unlock to read your chats");
    expect(text(locked)).not.toContain("can’t be opened");
    expect(names(locked)).toContain("Unlock");
    expect(unlocked).toBe(0);
    // a phone's store that doesn't open has no lock: its words, as before
    expect(text(html(createElement(InBoxPlace, { why: "shut", name: "Sam", onInvite: noop })))).toContain("This chat can’t be opened right now.");
  });
});

// ── phone widths, light and dark, 1x and 2x text, drawn in a browser

const font = (file: string) => filePathOf(new URL(`../../../assets/fonts/${file}`, import.meta.url));
const FACES = `
@font-face{font-family:"Inter-Regular";src:url("file://${font("inter-regular.ttf")}")}
@font-face{font-family:"Inter-Medium";src:url("file://${font("inter-medium.ttf")}")}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}")}`;
const COMBOS = [390, 320].flatMap((width) =>
  [
    { dark: false, scale: 1 },
    { dark: true, scale: 1 },
    { dark: false, scale: 2 },
    { dark: true, scale: 2 },
  ].map((combo) => ({ ...combo, width })),
);
const SHOWN: readonly { name: string; locale?: Locale; element: () => ReactElement }[] = [
  { name: "list", element: list },
  { name: "talking", element: () => createElement(WebView, null, header(EXAMPLES.talking), thread(EXAMPLES.talking)) },
  { name: "long", element: () => createElement(WebView, null, header(LONG), thread(LONG)) },
  { name: "missing", element: () => thread(EXAMPLES.missing) },
  { name: "unchecked", element: () => thread(EXAMPLES.unchecked) },
  { name: "differs", element: () => thread(EXAMPLES.differs) },
  { name: "why", element: why },
  { name: "why-ko", locale: "ko", element: why },
  { name: "why-es", locale: "es", element: why },
];
type Probe = { case: string; past: string[]; cut: string[] };

function sheet(combo: (typeof COMBOS)[number]): string {
  Object.assign(scaling, combo);
  const fragments = SHOWN.map((shown) => {
    setLocale(shown.locale ?? "en");
    const key = `${shown.name}-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x`;
    AppRegistry.registerComponent(
      "chats",
      () => () =>
        createElement(
          WebView,
          { key, dataSet: { case: key }, style: { width: combo.width, paddingVertical: 16, backgroundColor: combo.dark ? "#0b0b0c" : "#fff" } } as never,
          shown.element(),
        ),
    );
    const { element, getStyleElement } = AppRegistry.getApplication("chats", {});
    return { body: renderToStaticMarkup(element), style: renderToStaticMarkup(getStyleElement()) };
  });
  Object.assign(scaling, { scale: 1, dark: false, width: 390 });
  return `<!doctype html><meta charset=utf-8><style>${FACES}html,body{margin:0;background:#888}.sheet{display:flex;flex-wrap:wrap;gap:6px;align-items:flex-start}.sheet>div{flex:0 0 auto}#out{display:none}</style>${fragments.at(-1)?.style ?? ""}
<div class="sheet">${fragments.map((each) => each.body).join("")}</div><pre id="out"></pre>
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
      // a line that ends with "…" is cut on purpose
      const isLine = getComputedStyle(el).textOverflow === "ellipsis";
      if (leaf && !isLine && (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== "inline")) cut.push(el.textContent.slice(0, 30));
    }
    out.push({ case: root.dataset.case, past, cut });
  }
  document.getElementById("out").textContent = JSON.stringify(out);
});
</script>`;
}

describe("the chats, drawn in a real browser", () => {
  it("keep every word on the screen, on a small phone too, light and dark, at 1x and 2x text", () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("people-chats.render: no browser; the render was skipped");
      return;
    }
    const got: Probe[] = [];
    for (const combo of COMBOS) {
      const page = sheet(combo);
      const measured = measure(chrome, page, 2100, 2600) as Probe[] | null;
      if (measured === null) {
        expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
        console.warn("people-chats.render: the browser did not draw the page; the render was skipped");
        return;
      }
      got.push(...measured);
      if (node.env.SHEET) {
        const at = `${node.env.SHEET}/people-chats-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x.png`;
        console.warn("sheet", shoot(chrome, page, 2100, 2600, at) === null ? "failed" : at);
      }
    }
    expect(got).toHaveLength(SHOWN.length * COMBOS.length);
    expect(got.filter((each) => each.past.length > 0).map((each) => `${each.case}: ${each.past.join(" | ")}`)).toEqual([]);
    expect(got.filter((each) => each.cut.length > 0).map((each) => `${each.case}: ${each.cut.join(" | ")}`)).toEqual([]);
  }, 120_000);
});
