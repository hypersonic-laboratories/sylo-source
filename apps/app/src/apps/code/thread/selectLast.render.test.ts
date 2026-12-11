/**
 * The last reply of a session that is working, on the web: its words are selectable like every earlier reply's. The thread marks that reply as still arriving
 * for as long as the session works, and its text drew with `user-select: none` all that while (measured in a browser). The row comes from the thread's own
 * pipeline; the words' renderer is stood in by an element that prints what it is asked for.
 */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const flatten = (style: unknown): Record<string, unknown> =>
    Array.isArray(style) ? Object.assign({}, ...style.map(flatten)) : style && typeof style === "object" ? (style as Record<string, unknown>) : {};
  const view = (tag: string) => (p: { style?: unknown; children?: ReactNode }) => h(tag, { "data-style": JSON.stringify(flatten(p.style)) }, p.children);
  return {
    Platform: { OS: "web", select: (o: Record<string, unknown>) => o.web ?? o.default },
    StyleSheet: { create: <T>(s: T) => s, flatten, hairlineWidth: 1, absoluteFill: {} },
    View: view("view"),
    Pressable: view("pressable"),
  };
});
vi.mock("react-native-keyboard-controller", () => ({ KeyboardController: { isVisible: () => false, state: () => ({ height: 0 }) } }));
vi.mock("@/design", async () => {
  const tokens = await import("@/design/tokens");
  return { haptic: () => {}, useTheme: () => ({ scheme: "light", colors: tokens.colors.light }) };
});
vi.mock("@/i18n/updates", () => ({ useActiveLocale: () => "en", useLanguageUpdates: () => {} }));
vi.mock("@/ui", () => ({ Text: ({ children }: { children?: ReactNode }) => children ?? null }));
vi.mock("@/fx", async () => {
  const { createElement: h } = await import("react");
  return {
    StreamingText: (p: { streaming: boolean; selectable: boolean; selectWhileStreaming?: boolean }) =>
      h("words", { "data-streaming": String(p.streaming), "data-selectable": String(p.selectable), "data-while": String(p.selectWhileStreaming === true) }),
  };
});
vi.mock("@/features/chat/MessageMenu", () => ({ MessageMenu: () => null }));
vi.mock("@/features/chat/thread-scope", () => ({
  useThread: (pick: (s: { selecting: null; selectAt: null }) => unknown) => pick({ selecting: null, selectAt: null }),
  useThreadScope: () => ({}),
}));
vi.mock("@/features/chat/Messages", () => ({ UserBubble: () => null, replyHolds: { words: {}, wide: {} }, Holdable: (p: { bubble: ReactNode }) => p.bubble }));
vi.mock("@/features/chat/attachments/AttachmentsBlock", () => ({ AttachmentsBlock: () => null }));
vi.mock("@/features/chat/SelectableWords", () => ({ FrozenWords: () => null }));
vi.mock("@/features/chat/RowStamp", () => ({ RowStamp: () => null, STAMP_ABOVE: 20 }));
vi.mock("./OwnBubble", () => ({ OwnBubble: () => null }));
vi.mock("../data/transport", () => ({ transportChanged: () => {} }));

const { ThreadRow } = await import("./Row");
const { blocksToRows, withStreaming } = await import("../data/rows");

const blocks = [
  { kind: "text", id: "a1", order: "1#m1#0", role: "assistant", text: "The queue keeps the row until the receipt is stored." },
] as unknown as Parameters<typeof blocksToRows>[0];

function drawn(working: boolean): string {
  const row = withStreaming(blocksToRows(blocks), working).findLast((r) => r.kind === "assistant");
  if (row?.kind !== "assistant") throw new Error("no reply row");
  return renderToStaticMarkup(createElement(ThreadRow, { l: { id: row.id, row, item: undefined, top: 0, first: true, stamp: null, tail: true, atts: [] } }));
}

describe("the last reply of a working session, on the web", () => {
  it("is still arriving and yet selectable, as the replies before it are", () => {
    const html = drawn(true);
    expect(html).toContain('data-streaming="true"');
    expect(html).toContain('data-selectable="true"');
    expect(html).toContain('data-while="true"');
  });

  it("is selectable once the session has settled", () => {
    const html = drawn(false);
    expect(html).toContain('data-streaming="false"');
    expect(html).toContain('data-selectable="true"');
  });
});
