/**
 * A program's reply on the web is the chat's own bubble: its holder carries the chat's cap and the face inside carries none. A second cap on the face (88% of an
 * 88% holder) drew the bubble narrower than the chat's and left the hover ⋯, which is on the holder's end corner, floating off the bubble (measured: 471 of 512
 * wide, the ⋯ 64 px past its edge). react-native is stood in by views that print their flattened style; the holder is the chat's, stood in too.
 */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const HOLD = { alignSelf: "flex-start", maxWidth: "min(88%, calc(100% - 96px))" };
const HOLD_WIDE = { alignSelf: "stretch", maxWidth: "min(88%, calc(100% - 96px))" };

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
vi.mock("@/design", async () => {
  const tokens = await import("@/design/tokens");
  return { haptic: () => {}, useTheme: () => ({ scheme: "light", colors: tokens.colors.light }) };
});
vi.mock("@/i18n/updates", () => ({ useActiveLocale: () => "en", useLanguageUpdates: () => {} }));
vi.mock("@/ui", () => ({ Text: ({ children }: { children?: ReactNode }) => children ?? null }));
vi.mock("@/fx", async () => {
  const { createElement: h } = await import("react");
  return { StreamingText: () => h("words") };
});
vi.mock("@/features/chat/thread-scope", () => ({
  useThread: (pick: (s: { selecting: null }) => unknown) => pick({ selecting: null }),
  useThreadScope: () => ({}),
}));
vi.mock("@/features/chat/Messages", async () => {
  const { createElement: h } = await import("react");
  const flat = (s: unknown): Record<string, unknown> => (Array.isArray(s) ? Object.assign({}, ...s.map(flat)) : ((s as Record<string, unknown>) ?? {}));
  return {
    UserBubble: () => null,
    replyHolds: { words: HOLD, wide: HOLD_WIDE },
    Holdable: (p: { style?: unknown; bubble: ReactNode }) => h("holder", { "data-style": JSON.stringify(flat(p.style)) }, p.bubble),
  };
});
vi.mock("@/features/chat/attachments/AttachmentsBlock", () => ({ AttachmentsBlock: () => null }));
vi.mock("@/features/chat/SelectableWords", () => ({ SelectableWords: () => null, FrozenWords: () => null }));
vi.mock("@/features/chat/RowStamp", () => ({ RowStamp: () => null, STAMP_ABOVE: 20 }));
vi.mock("./OwnBubble", () => ({ OwnBubble: () => null }));
vi.mock("./Hold", () => ({ HoldBubble: () => null }));

const { ThreadRow } = await import("./Row");

function draw(text: string) {
  const row = { kind: "assistant" as const, id: "a#0", text };
  const html = renderToStaticMarkup(
    createElement(ThreadRow, { l: { id: row.id, row, item: undefined, top: 0, first: true, stamp: null, tail: true, atts: [] } }),
  );
  const parse = (s: string) => JSON.parse(s.replaceAll("&quot;", '"')) as Record<string, unknown>;
  const holder = parse(/<holder data-style="([^"]*)"/.exec(html)?.[1] ?? "{}");
  const face = parse(/<holder[^>]*><view data-style="([^"]*)"/.exec(html)?.[1] ?? "{}");
  return { holder, face };
}

describe("a program's reply on the web", () => {
  it("is held in the chat's holder and its face carries no cap of its own", () => {
    const { holder, face } = draw("Nothing new for you.");
    expect(holder).toMatchObject(HOLD);
    expect(face.maxWidth).toBeUndefined();
  });

  it("takes the chat's wide holder for a reply that may hold a table", () => {
    const { holder, face } = draw("| a | b |\n| - | - |\n| 1 | 2 |");
    expect(holder).toMatchObject(HOLD_WIDE);
    expect(face.maxWidth).toBeUndefined();
  });
});
