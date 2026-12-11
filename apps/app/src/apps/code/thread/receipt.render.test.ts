/** The receipt under the person's newest message on the data plane: the thread draws "Read" under the last bubble that landed. */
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
vi.mock("@/features/chat/Messages", async () => {
  const { createElement: h } = await import("react");
  const { wordFor } = await import("@/features/chat/message-words");
  // the bubble's own line under the message: what Messages.tsx prints for the item's receipt
  return { UserBubble: ({ item }: { item: { text: string; receipt?: never } }) => h("bubble", null, item.text, h("said", null, wordFor(item.receipt))) };
});
vi.mock("@/features/chat/attachments/AttachmentsBlock", () => ({ AttachmentsBlock: () => null }));
vi.mock("@/features/chat/SelectableWords", () => ({ FrozenWords: () => null }));
vi.mock("@/features/chat/RowStamp", () => ({ RowStamp: () => null, STAMP_ABOVE: 20 }));
vi.mock("./OwnBubble", () => ({ OwnBubble: () => null }));
vi.mock("../data/transport", () => ({ transportChanged: () => {} }));

const { ThreadRow } = await import("./Row");
const { blocksToRows } = await import("../data/rows");
const { listItemsOf } = await import("./items");

const drawn = (blocks: unknown[]): string => {
  const rows = blocksToRows(blocks as Parameters<typeof blocksToRows>[0]);
  const items = listItemsOf(rows, new Map(), 1_800_000_000_000, () => 1);
  const last = items.find((l) => l.row.kind === "user");
  if (!last) throw new Error("no user row");
  return renderToStaticMarkup(createElement(ThreadRow, { l: last }));
};

describe("the receipt under the newest message", () => {
  const user = { kind: "text", id: "u1", order: "1#m1#0", role: "user", text: "make the buttons better", receipt: "read" };

  it("says Read under the last bubble once it landed and nothing answered it", () => {
    expect(drawn([user])).toContain("<said>Read</said>");
  });

  it("says Read once the session's words follow it", () => {
    const reply = { kind: "text", id: "a1", order: "2#m2#0", role: "assistant", text: "Done." };
    expect(drawn([user, reply])).toContain("<said>Read</said>");
  });

  it("says Read, though the computer said less, once a step follows", () => {
    const delivered = { ...user, receipt: "delivered" };
    const step = { kind: "tool_use", id: "t1", order: "2#m2#0", role: "assistant", tool: "Bash", input: { command: "ls" } };
    expect(drawn([delivered, step])).toContain("<said>Read</said>");
    expect(drawn([delivered])).toContain("<said>Delivered</said>");
  });

  it("says Delivered for a message the session holds behind its turn, though words follow", () => {
    const queued = { kind: "queued", id: "q1", order: "3#m3#0", role: "user", text: "and then this" };
    const reply = { kind: "text", id: "a1", order: "2#m2#0", role: "assistant", text: "Working." };
    expect(drawn([user, reply, queued])).toContain("<said>Delivered</said>");
  });

  it("puts no word on an older message", () => {
    const older = { kind: "text", id: "u0", order: "0#m0#0", role: "user", text: "first", receipt: "read" };
    const reply = { kind: "text", id: "a1", order: "2#m2#0", role: "assistant", text: "Done." };
    const rows = blocksToRows([older, { ...user, receipt: "delivered" }, reply] as unknown as Parameters<typeof blocksToRows>[0]);
    const items = listItemsOf(rows, new Map(), 1_800_000_000_000, () => 1).filter((l) => l.row.kind === "user");
    const receipts = items.map((l) => (l.item as { receipt?: string } | undefined)?.receipt).sort();
    expect(receipts).toEqual(["read", undefined].sort());
  });
});
