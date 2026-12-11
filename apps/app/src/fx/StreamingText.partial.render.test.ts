/**
 * Whether words are still arriving, or were cut short, reaches the parser: StreamingText and a document's preview, drawn. While they stream, a mark not yet closed styles the rest; once whole,
 * one that never closed is the character, though the words are the same.
 */
import { createElement, type ReactNode, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// the real react-native cannot be parsed by Node: the web build's renderer stands in, with the few native modules the reader's text and table reach
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View, ScrollView: (web as unknown as Record<string, unknown>).ScrollView },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    makeMutable: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
  };
});
vi.mock("react-native-gesture-handler", () => ({ VirtualGestureDetector: ({ children }: { children: unknown }) => children }));
vi.mock("expo-linear-gradient", () => ({ LinearGradient: () => null }));
vi.mock("./useSidewaysPan", () => ({ useSidewaysPan: () => ({ grouped: false, pan: null, scroller: { current: null }, farthest: { set: () => {} } }) }));
vi.mock("../ui/useFontScale", () => ({ useFontScale: () => 1 }));
vi.mock("../design/useReducedMotion", () => ({ useReducedMotion: () => true }));
vi.mock("../design/theme", async () => {
  const { colors } = await import("../design/tokens");
  return { useTheme: () => ({ scheme: "light", colors: colors.light }) };
});
vi.mock("@/design", async () => {
  const { colors } = await import("../design/tokens");
  return { useTheme: () => ({ scheme: "light", colors: colors.light }), family: () => "Inter", face: () => ({ fontFamily: "Inter" }) };
});
vi.mock("@/features/chat/ui/SourceChips", () => ({ SourceChips: () => null }));
vi.mock("@/features/chat/ui/act", () => ({ openConfirmed: () => {} }));
vi.mock("@/features/chat/ui/ConfirmLink", () => ({ ConfirmLink: () => null }));
vi.mock("@/features/mepedia/pictures", () => ({ usePagePicture: () => undefined }));
vi.mock("@/features/things/handoff", () => ({ openInChat: () => {} }));
vi.mock("@/features/chat/cards/artifacts/page/PageArt", () => ({ PageArt: () => null }));
vi.mock("../ui/Text", async () => {
  const web = await import("react-native-web");
  return {
    Text: ({ variant: _v, color: _c, align: _a, maxFontSizeMultiplier: _m, lineBreakStrategyIOS: _l, ...rest }: Record<string, unknown>) =>
      createElement(web.Text, rest as never),
  };
});
vi.mock("../ui", async () => {
  const web = await import("react-native-web");
  return {
    PressableScale: ({ children }: { children: unknown }) => createElement(web.View, null, children as never),
    Text: ({ variant: _v, color: _c, align: _a, maxFontSizeMultiplier: _m, lineBreakStrategyIOS: _l, ...rest }: Record<string, unknown>) =>
      createElement(web.Text, rest as never),
  };
});
vi.mock("../core/links/new-tab", () => ({ isDeadWebLink: () => false, notePointerDown: () => {}, pressWasDrag: () => false }));
vi.mock("../core/links/open-url", () => ({ openPage: () => {} }));

import { DocumentMarkdown } from "../features/chat/cards/artifacts/DocumentMarkdown";
import { StreamingText } from "./StreamingText";

const WORDS = "so *far and on ";
const drawn = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node)).replace(/<[^>]*>/g, "");
const props = { text: WORDS, veil: "#ffffff" };

describe("StreamingText tells the parser whether its words are still arriving", () => {
  it("streaming: the open mark is a style, not a character", () => {
    expect(drawn(createElement(StreamingText, { ...props, streaming: true }))).toContain("so far");
  });
  it("whole: a mark that never closed is drawn", () => {
    expect(drawn(createElement(StreamingText, { ...props, streaming: false }))).toContain("so *far");
  });
  it("reads the same words again when they stop arriving", () => {
    // its hooks are this component's, and the state set while rendering runs them again with what they kept
    function Ends() {
      const [streaming, setStreaming] = useState(true);
      const node = StreamingText({ ...props, streaming });
      if (streaming) setStreaming(false);
      return node;
    }
    expect(drawn(createElement(Ends))).toContain("so *far");
  });
});

describe("DocumentMarkdown", () => {
  const source = "so *far and on";
  it("a preview was cut short: the open mark is a style", () => {
    expect(drawn(createElement(DocumentMarkdown, { source, veil: "#ffffff", blocks: 3 }))).toContain("so far");
  });
  it("a whole document's lone mark is drawn", () => {
    expect(drawn(createElement(DocumentMarkdown, { source, veil: "#ffffff" }))).toContain("so *far");
  });
});
