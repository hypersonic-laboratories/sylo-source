/**
 * A program's reply in a Remote thread on the web is held by the chat's own holder (its ⋯ on hover or focus, a right click), whose menu has Reply: a thread
 * of a coding session offered no way to answer one message on a desktop or the web. Drawn as the browser gets it (react-native-web, server markup, the real row).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("__DEV__", false);
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View, Text: web.Text },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
  };
});
vi.mock("react-native-svg", () => ({}));
vi.mock("expo-router", () => ({ router: { push: () => {}, replace: () => {} } }));
vi.mock("expo-linear-gradient", async () => ({ LinearGradient: (await import("react-native-web")).View }));
vi.mock("expo-symbols", async () => ({ SymbolView: (await import("react-native-web")).View }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("@/ui/ClampedText", () => ({ ClampedText: () => null }));
vi.mock("@/design/haptics", () => ({ haptic: () => {} }));
vi.mock("@/design/useReducedMotion", () => ({ useReducedMotion: () => true, useReduceTransparency: () => false }));
vi.mock("@/features/chat/live-chat", () => ({ isLive: () => true }));
vi.mock("@/features/chat/search/open-search", () => ({ useSearchOpen: { getState: () => ({ show: () => {} }) } }));
vi.mock("@/features/chat/store", () => ({ useChat: () => false }));
vi.mock("@/presence", () => ({ useAgentName: () => "Sylo" }));
vi.mock("@/features/sidechats/open-chat", () => ({ composeChat: () => {}, openChat: () => {} }));
vi.mock("@/ui", async () => ({ FINE_POINTER: true, Text: (await import("@/ui/Text")).Text }));
vi.mock("@/design/theme", async () => {
  const { colors, elevation } = await import("@/design/tokens");
  return {
    useTheme: () => ({
      scheme: "dark",
      isDark: true,
      colors: colors.dark,
      elevation: Object.fromEntries(Object.entries(elevation).map(([k, v]) => [k, v.dark])),
      i: 1,
    }),
  };
});
vi.mock("@/design", async () => ({ ...(await import("@/design/tokens")), ...(await import("@/design/typography")), ...(await import("@/design/theme")) }));
vi.mock("@/features/chat/Messages", () => ({
  UserBubble: () => null,
  replyHolds: { words: {}, wide: {} },
  // the chat's holder: what it is told is what the menu's Reply will quote, so the markup carries it
  Holdable: (props: { message: { id: string; who: string; text: string }; name: string; bubble: unknown; enabled?: boolean }) =>
    createElement(
      "div",
      { "data-holdable": `${props.message.who}:${props.message.id}:${props.name}:${props.message.text}`, "data-enabled": String(props.enabled !== false) },
      props.bubble as never,
    ),
}));
vi.mock("@/features/chat/thread-scope", () => ({ useThread: () => false, useThreadScope: () => ({ agent: "Claude Code" }) }));
vi.mock("@/features/chat/attachments/AttachmentsBlock", () => ({ AttachmentsBlock: () => null }));
vi.mock("@/features/chat/RowStamp", () => ({ RowStamp: () => null, STAMP_ABOVE: 0 }));
vi.mock("@/features/chat/reply", () => ({ plainText: (t: string) => t }));
vi.mock("@/features/chat/SelectableWords", () => ({ SelectableWords: () => null, FrozenWords: () => null }));
vi.mock("@/fx", () => ({ StreamingText: () => null }));
vi.mock("./CodeComposer", () => ({ NoteLine: () => null }));
vi.mock("./thread/Hold", () => ({ HoldBubble: () => null }));
vi.mock("./thread/OwnBubble", () => ({ OwnBubble: () => null }));

import type { ListItem } from "./thread/items";
import { ThreadRow } from "./thread/Row";

const at = (row: unknown): ListItem => {
  const r = row as ListItem["row"];
  return { id: r.id, row: r, item: undefined, top: 0, first: true, stamp: null, tail: true, atts: [] };
};
const reply = { kind: "assistant", id: "r1", text: "I found 4 flights.", streaming: false };

describe("a program's reply in a Remote thread on the web", () => {
  it("is held by the chat's own holder, so its ⋯, right click and menu offer Reply with the reply's words to quote", () => {
    const markup = renderToStaticMarkup(createElement(ThreadRow, { l: at(reply) }));
    expect(markup).toContain('data-holdable="sylo:r1:Claude Code:I found 4 flights."');
  });

  it("offers Reply on the newest reply while the session still works, as on the phone", () => {
    const markup = renderToStaticMarkup(createElement(ThreadRow, { l: at({ ...reply, streaming: true }) }));
    expect(markup).toContain('data-holdable="sylo:r1:Claude Code:I found 4 flights."');
    expect(markup).toContain('data-enabled="true"');
  });

  it("leaves a step line and a notice without a menu", () => {
    const notice = { kind: "notice", id: "n1", text: "Stopped" };
    expect(renderToStaticMarkup(createElement(ThreadRow, { l: at(notice) }))).not.toContain("data-holdable");
  });
});
