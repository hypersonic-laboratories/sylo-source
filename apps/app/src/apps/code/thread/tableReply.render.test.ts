/**
 * A reply with a table, in a session's thread: its bubble takes the cap's whole width, being written and once settled, as the chat's own bubble does. Sized to
 * its words (the box it had), the table's cells, which grow from a zero basis, had no width to share, and a reply that arrived while the thread was open drew
 * as a bubble thousands of points tall and empty (measured on Android). The rows come from the scripted Mac's `_bubble` fixture through the thread's own
 * pipeline; react-native is stood in by views that print their flattened style.
 */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const flatten = (style: unknown): Record<string, unknown> =>
    Array.isArray(style) ? Object.assign({}, ...style.map(flatten)) : style && typeof style === "object" ? (style as Record<string, unknown>) : {};
  const view = (tag: string) => (p: { style?: unknown; children?: ReactNode }) => h(tag, { "data-style": JSON.stringify(flatten(p.style)) }, p.children);
  return {
    Platform: { OS: "android", select: (o: Record<string, unknown>) => o.android ?? o.default },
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
  return { StreamingText: (p: { streaming: boolean }) => h("words", { "data-streaming": String(p.streaming) }) };
});
vi.mock("@/features/chat/MessageMenu", () => ({ MessageMenu: () => null }));
vi.mock("@/features/chat/thread-scope", () => ({
  useThread: (pick: (s: { selecting: null; selectAt: null }) => unknown) => pick({ selecting: null, selectAt: null }),
  useThreadScope: () => ({}),
}));
vi.mock("@/features/chat/Messages", () => ({ UserBubble: () => null }));
vi.mock("@/features/chat/attachments/AttachmentsBlock", () => ({ AttachmentsBlock: () => null }));
vi.mock("@/features/chat/SelectableWords", () => ({ SelectableWords: () => null }));
vi.mock("@/features/chat/RowStamp", () => ({ RowStamp: () => null, STAMP_ABOVE: 20 }));
vi.mock("./OwnBubble", () => ({ OwnBubble: () => null }));
vi.mock("../data/transport", () => ({ transportChanged: () => {} }));

const { ThreadRow } = await import("./Row");
const { createFakeMac } = await import("../data/fixture");
const { devBlocks, streamThenSettle, TABLE_REPLY } = await import("../data/devMac");
const { blocksToRows, withStreaming } = await import("../data/rows");

/** The reply's row as the thread builds it from what the scripted Mac holds, and whether the session still works. */
function replyRow(blocks: Parameters<typeof blocksToRows>[0], working: boolean) {
  const rows = withStreaming(blocksToRows(blocks), working);
  const row = rows.findLast((r) => r.kind === "assistant" && r.text === TABLE_REPLY);
  if (row?.kind !== "assistant") throw new Error("the reply is not in the thread");
  return row;
}

/** The style the bubble's held box (the one the cap is on) draws with. */
function boxOf(row: Extract<ReturnType<typeof replyRow>, { kind: "assistant" }>): Record<string, unknown> {
  const html = renderToStaticMarkup(
    createElement(ThreadRow, { l: { id: row.id, row, item: undefined, top: 0, first: true, stamp: null, tail: true, atts: [] } }),
  );
  const box = /<pressable data-style="([^"]*)"/.exec(html)?.[1];
  if (box === undefined) throw new Error("no held box drawn");
  return JSON.parse(box.replaceAll("&quot;", '"')) as Record<string, unknown>;
}

describe("a reply with a table in a session's thread", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is drawn as wide as the cap while it is written and after a short reply settles it", async () => {
    vi.useFakeTimers();
    const mac = createFakeMac({ blocks: devBlocks(), state: { state: "idle", title: "Fixture" } });
    streamThenSettle(mac, { start: 10, hold: 1000 });
    mac.link.send({ type: "data_open", chan: 1, kind: "remote_session", hostId: "h", session: "s" } as never);
    await vi.advanceTimersByTimeAsync(20);
    const writing = replyRow(mac.blocks, true);
    expect(writing.streaming).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    const settled = replyRow(mac.blocks, false);
    expect(settled.streaming).not.toBe(true);

    for (const row of [writing, settled]) {
      const box = boxOf(row);
      expect(box.alignSelf).toBe("stretch");
      expect(box.maxWidth).toBe("88%");
    }
  });

  it("leaves a reply of words alone sized to its words", () => {
    expect(boxOf({ kind: "assistant", id: "a#0", text: "Nothing new for you." }).alignSelf).toBeUndefined();
  });
});
