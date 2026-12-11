/**
 * A message another session sent draws in a Code thread folded: one line that names its sender, a button that says it is closed, and none of its words until
 * it is opened (thread/PeerRun.press.test.ts opens it). Several with nothing between them are one line with a count. What the person said, a relay of theirs
 * included, and what the program replied are drawn whole, as they were. Drawn here as the browser gets it (react-native-web, server markup, the real row).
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
  UserBubble: ({ item }: { item: { text: string } }) => item.text,
  Holdable: ({ bubble }: { bubble: unknown }) => bubble,
  replyHolds: { wide: {}, words: {} },
}));
vi.mock("@/features/chat/thread-scope", () => ({
  useThread: () => false,
  useThreadScope: () => ({ agent: "Claude Code", store: { getState: () => ({ react: () => {} }) } }),
}));
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => {} }));
vi.mock("@/features/chat/attachments/AttachmentsBlock", () => ({ AttachmentsBlock: () => null }));
vi.mock("@/features/chat/RowStamp", () => ({ RowStamp: () => null, STAMP_ABOVE: 0 }));
vi.mock("@/features/chat/reply", () => ({ plainText: (t: string) => t }));
vi.mock("@/features/chat/SelectableWords", () => ({ SelectableWords: () => null }));
vi.mock("@/fx", () => ({ StreamingText: ({ text }: { text: string }) => text }));
vi.mock("./CodeComposer", () => ({ NoteLine: () => null }));
vi.mock("./thread/Hold", () => ({ HoldBubble: () => null }));
vi.mock("./thread/OwnBubble", () => ({ OwnBubble: () => null }));

import { blocksToRows, type Row } from "./data/rows";
import { type ListItem, listItemsOf } from "./thread/items";
import { ThreadRow } from "./thread/Row";

const block = (over: object) =>
  ({ id: "b1#0", order: "2026-11-11T09:00:00Z#1#0", ts: "2026-11-11T09:00:00Z", role: "user", kind: "text", text: "hi", ...over }) as Parameters<
    typeof blocksToRows
  >[0][number];
/** The rows as the thread hands them to the list (oldest first here), each drawn as the browser gets it. */
const drawn = (rows: readonly Row[]): string[] =>
  listItemsOf(rows, new Map<string, ListItem>(), Date.parse("2026-11-11T09:30:00Z"), () => 1)
    .reverse()
    .map((l) => renderToStaticMarkup(createElement(ThreadRow, { l })));

const WORDS = "Incident: the nightly job failed.";

describe("a message another session sent", () => {
  it("is a peer row, kept apart from the person's words and from your Sylo's", () => {
    const rows = blocksToRows([
      block({ id: "a#0", order: "2026-11-11T09:00:00Z#a#0", text: WORDS, from: "Lighthouse" }),
      block({ id: "b#0", order: "2026-11-11T09:01:00Z#b#0", text: "thanks, looking" }),
      block({ id: "c#0", order: "2026-11-11T09:02:00Z#c#0", text: "sent for you", by: "sylo" }),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(["peer", "user", "user"]);
    expect(rows[0]).toMatchObject({ kind: "peer", from: "Lighthouse", text: WORDS });
    expect(rows[2]).toMatchObject({ kind: "user", bySylo: true });
    expect(rows[1]).not.toHaveProperty("bySylo");
  });

  it("is drawn folded: a closed button that names its sender, and none of its words", () => {
    const [markup = ""] = drawn(blocksToRows([block({ text: WORDS, from: "Lighthouse" })]));
    expect(markup).toContain('data-testid="peer-message"');
    expect(markup).toContain('role="button"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('aria-label="Message from Lighthouse"');
    expect(markup).toContain("Lighthouse");
    // a button a keyboard reaches
    expect(markup).toContain('tabindex="0"');
    expect(markup).not.toContain("Incident");
  });

  it("leaves the person's own words, a relay of theirs included, and the program's reply drawn whole", () => {
    const rows = blocksToRows([
      block({ id: "a#0", order: "2026-11-11T09:00:00Z#a#0", text: "Ask them to fix the spikes first" }),
      block({ id: "b#0", order: "2026-11-11T09:01:00Z#b#0", role: "assistant", text: "Asked. I will hold the merge." }),
      block({ id: "c#0", order: "2026-11-11T09:02:00Z#c#0", text: WORDS, from: "Lighthouse" }),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(["user", "assistant", "peer"]);
    const [mine = "", reply = "", peer = ""] = drawn(rows);
    expect(mine).toContain("Ask them to fix the spikes first");
    expect(reply).toContain("Asked. I will hold the merge.");
    for (const whole of [mine, reply]) {
      expect(whole).not.toContain("peer-message");
      expect(whole).not.toContain("aria-expanded");
    }
    expect(peer).toContain('aria-expanded="false"');
    expect(peer).not.toContain("Incident");
  });

  it("is one line with a count for several in a row, and the rest of the run draws nothing", () => {
    const rows = blocksToRows([
      block({ id: "a#0", order: "2026-11-11T09:00:00Z#a#0", text: WORDS, from: "Lighthouse" }),
      block({ id: "b#0", order: "2026-11-11T09:00:10Z#b#0", text: "It passed on a second run.", from: "Lighthouse" }),
      block({ id: "c#0", order: "2026-11-11T09:00:20Z#c#0", text: "The fix is in.", from: "Build" }),
      block({ id: "d#0", order: "2026-11-11T09:01:00Z#d#0", role: "assistant", text: "All three are in." }),
    ]);
    const [first = "", second, third, reply = ""] = drawn(rows);
    expect(first).toContain('data-testid="peer-run"');
    expect(first).toContain('aria-expanded="false"');
    expect(first).toContain('aria-label="3 messages from Lighthouse and Build"');
    expect(first).not.toContain("Incident");
    expect(first).not.toContain("The fix is in.");
    expect([second, third]).toEqual(["", ""]);
    expect(reply).toContain("All three are in.");
  });
});
