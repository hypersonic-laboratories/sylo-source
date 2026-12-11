/**
 * A picture a tool gave back (an image read, a screenshot) belongs to its step: it draws only inside the opened step card, never loose in the thread under
 * the steps' summary line. Run by the real reconciler over the real row; the chat's leaf components are stood in by recorders.
 */
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "@/fx/test-hook-root";

const seen = vi.hoisted(() => ({
  presses: new Map<string, () => void>(),
  tiles: [] as string[][],
}));

vi.mock("react-native", () => ({
  Platform: { OS: "android", select: (o: Record<string, unknown>) => o.android ?? o.default },
  StyleSheet: { create: <T>(s: T) => s, flatten: (s: unknown) => s, hairlineWidth: 1, absoluteFill: {} },
  View: ({ children }: { children?: ReactNode }) => children ?? null,
  ScrollView: ({ children }: { children?: ReactNode }) => children ?? null,
  ActivityIndicator: () => null,
  Pressable: (p: { accessibilityLabel?: string; onPress?: () => void; children?: ReactNode }) => {
    if (p.accessibilityLabel && p.onPress) seen.presses.set(p.accessibilityLabel, p.onPress);
    return p.children ?? null;
  },
}));
vi.mock("react-native-keyboard-controller", () => ({ KeyboardController: { isVisible: () => false, state: () => ({ height: 0 }) } }));
vi.mock("@/design", async () => {
  const tokens = await import("@/design/tokens");
  return { haptic: () => {}, useTheme: () => ({ scheme: "light", colors: tokens.colors.light }) };
});
vi.mock("@/i18n/updates", () => ({ useActiveLocale: () => "en", useLanguageUpdates: () => {} }));
vi.mock("@/ui", () => ({ Text: ({ children }: { children?: ReactNode }) => children ?? null }));
vi.mock("@/fx", () => ({ StreamingText: () => null }));
vi.mock("@/features/chat/MessageMenu", () => ({ MessageMenu: () => null }));
vi.mock("@/features/chat/thread-scope", () => ({
  useThread: (pick: (s: { selecting: null; selectAt: null }) => unknown) => pick({ selecting: null, selectAt: null }),
  useThreadScope: () => ({}),
}));
vi.mock("@/features/chat/Messages", () => ({ UserBubble: () => null, Holdable: () => null, replyHolds: () => false }));
vi.mock("@/features/chat/attachments/AttachmentsBlock", () => ({
  AttachmentsBlock: (p: { refs: { id: string }[] }) => {
    seen.tiles.push(p.refs.map((r) => r.id));
    return null;
  },
}));
vi.mock("@/features/chat/SelectableWords", () => ({ FrozenWords: () => null }));
vi.mock("@/features/chat/RowStamp", () => ({ RowStamp: () => null, STAMP_ABOVE: 20 }));
vi.mock("./OwnBubble", () => ({ OwnBubble: () => null }));
vi.mock("../data/transport", () => ({ transportChanged: () => {} }));

const { ThreadRow } = await import("./Row");
const { blocksToRows } = await import("../data/rows");
const { listItemsOf } = await import("./items");

const INLINE = "data:image/png;base64,iVBORw0KGgo=";
const call = (n: number, id: string, input: object, images: object[]) => [
  { id: `u${n}#0`, order: `2026-11-11T09:00:0${n}Z#${n}#0`, role: "assistant", kind: "tool_use", tool: { name: "Read", id, input } },
  { id: `r${n}#0`, order: `2026-11-11T09:00:0${n}Z#${n}#1`, role: "user", kind: "tool_result", result: { toolUseId: id, images } },
];
const item = () => {
  const blocks = [...call(1, "t1", { file_path: "/x/a.png" }, [{ mediaType: "image/png", dataUrl: INLINE }]), ...call(2, "t2", { file_path: "/x/b.txt" }, [])];
  const [l] = listItemsOf(blocksToRows(blocks as never), new Map(), 0, () => 0);
  if (!l) throw new Error("no row");
  return l;
};
const press = (label: string) => {
  const fn = [...seen.presses].find(([k]) => k.startsWith(label))?.[1];
  if (!fn) throw new Error(`no press ${label} in ${[...seen.presses.keys()].join(" | ")}`);
  fn();
};

afterEach(() => {
  seen.presses.clear();
  seen.tiles.length = 0;
});

describe("a tool result's picture in the thread", () => {
  it("draws nothing while the steps are closed or only their summary is open", () => {
    const root = hookRoot();
    root.render(createElement(ThreadRow, { l: item() }));
    expect(seen.tiles).toEqual([]);
    press("Read 2 files");
    root.render(createElement(ThreadRow, { l: item() }));
    expect(seen.tiles).toEqual([]);
  });

  it("draws inside the step that read it once that step is opened, and for no other step", () => {
    const l = item();
    const root = hookRoot();
    root.render(createElement(ThreadRow, { l }));
    press("Read 2 files");
    root.render(createElement(ThreadRow, { l }));
    press("Read x/a.png");
    root.render(createElement(ThreadRow, { l }));
    expect(seen.tiles).toEqual([[l.atts[0]?.ref.id]]);
  });
});
