/**
 * A message's actions on a computer (./HoverActions.tsx) are made the first time the message is pointed at, reached by Tab or asked for its menu,
 * not with its row: a scroll mounts rows by the dozen, and each row's three buttons and their icons were about 17 components of the ~110 a row
 * entering the window cost. Once made they stay, so the fade and the linger (./hover-row.ts) are what they were.
 */
import { createElement, createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "../../fx/test-hook-root";
import { readFileSync } from "../../ui/headlessChrome";

type Press = { accessibilityLabel?: string; onPressIn?: () => void; onPress?: () => void };
const made = vi.hoisted(() => ({ pressables: 0, bars: [] as Record<string, unknown>[], buttons: [] as Press[], selection: "", replies: [] as unknown[] }));
vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const View = (props: Record<string, unknown>) => {
    if (props["aria-label"] !== undefined) made.bars.push(props);
    return h("view", null, props.children as never);
  };
  return {
    View,
    Text: () => null,
    ScrollView: View,
    Modal: View,
    Pressable: (props: Press) => {
      made.pressables += 1;
      made.buttons.push(props);
      return null;
    },
    StyleSheet: { create: <T>(s: T) => s, absoluteFill: {}, hairlineWidth: 1 },
    useWindowDimensions: () => ({ width: 1280, height: 800 }),
  };
});
vi.mock("react-native-reanimated", async () => {
  const { createElement: h } = await import("react");
  return { default: { View: (props: { children?: unknown }) => h("view", null, props.children as never) } };
});
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("@/design", () => ({
  cssEase: { out: "ease-out" },
  duration: { fast: 120 },
  FloatScope: ({ children }: { children: unknown }) => children,
  radius: { md: 8, lg: 12, pill: 999 },
  useReducedMotion: () => false,
  useTheme: () => ({ colors: { bg: { muted: "#eee" }, text: { primary: "#000", secondary: "#666" } }, elevation: { lift: "" } }),
}));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/release", () => ({ RELEASE: { chat: { reactions: true } } }));
vi.mock("@/ui", () => ({ Glass: ({ children }: { children: unknown }) => children, Text: () => null }));
vi.mock("./hold-motion", () => ({ grow: () => undefined }));
vi.mock("./MenuRow", () => ({ MenuRow: () => null, menuKeys: () => undefined, useFirstItemFocus: () => undefined }));
vi.mock("./message-thread", () => ({ useMessageThread: () => ({ store: { getState: () => ({ react: () => undefined }) } }) }));
vi.mock("./selected-words", () => ({ selectionIn: () => made.selection }));
vi.mock("./MessageMenu", () => ({
  replyTo: (message: { id: string }, _thread: unknown, selected: string) => made.replies.push([message.id, selected]),
  messageActions: () => [
    { key: "reply", label: "Reply", icon: "reply", run: () => undefined },
    { key: "copy", label: "Copy", icon: "copy", run: () => undefined },
    { key: "share", label: "Share", icon: "share", run: () => undefined },
  ],
}));

import { HoverActions, type HoverActionsHandle } from "./HoverActions";
import { hoverRow, useHoverRow } from "./hover-row";

const message = { id: "s:m-1", who: "sylo" as const, text: "Here is the plan.", reaction: undefined, reactable: true };

let root: HookRoot;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  made.pressables = 0;
  made.bars = [];
  made.buttons = [];
  made.replies = [];
  made.selection = "";
  useHoverRow.setState({ shown: null, pinned: null });
  root = hookRoot();
});
afterEach(() => {
  root.unmount();
  vi.useRealTimers();
});

const mount = (ref = createRef<HoverActionsHandle>()) => {
  root.render(createElement(HoverActions, { ref, message: message as never, bubble: { current: null } }));
  return ref;
};

describe("a message's actions on a computer", () => {
  // breaks when a row makes its buttons as it mounts: rows entering the window while the thread scrolls each paid for three buttons and their icons
  it("are not made with the row: the row the pointer has not reached has none of its buttons", () => {
    mount();
    expect(made.pressables).toBe(0);
  });

  it("are made when the pointer first reaches the message, and stay made after it leaves", () => {
    mount();
    hoverRow.enter(message.id);
    root.flush();
    const shown = made.pressables;
    expect(shown).toBeGreaterThanOrEqual(3);
    hoverRow.leave(message.id);
    vi.runAllTimers();
    root.flush();
    // drawn again unseen, the buttons are still there (the bar fades out over them)
    expect(made.pressables).toBeGreaterThan(shown);
  });

  it("reply to the words selected as the press begins, which the browser drops before it ends, and to those selected then for a press with no beginning", () => {
    mount();
    hoverRow.enter(message.id);
    root.flush();
    const reply = made.buttons.findLast((button) => button.accessibilityLabel === "Reply");
    made.selection = "the plan";
    reply?.onPressIn?.();
    made.selection = "";
    reply?.onPress?.();
    reply?.onPress?.();
    made.selection = "Here";
    reply?.onPress?.();
    expect(made.replies).toEqual([
      ["s:m-1", "the plan"],
      ["s:m-1", ""],
      ["s:m-1", "Here"],
    ]);
  });

  it("keep one Tab stop for a message whose buttons are not made yet, which makes them", () => {
    mount();
    const bar = made.bars.at(-1) as { tabIndex?: number; onFocus?: () => void };
    expect(bar.tabIndex).toBe(0);
    bar.onFocus?.();
    root.flush();
    expect(made.pressables).toBeGreaterThanOrEqual(3);
  });

  // breaks when a screen reader reading the page meets an empty "Message actions" toolbar on every message until it is hovered or tabbed to
  it("are, until made, one control a screen reader names for opening the message's options, not an empty toolbar", () => {
    mount();
    const bar = made.bars.at(-1) as { role?: string; "aria-label"?: string; tabIndex?: number; onClick?: () => void };
    expect(bar.role).toBe("button");
    expect(bar["aria-label"]).toBe("Message options");
    expect(bar.tabIndex).toBe(0);
    bar.onClick?.();
    root.flush();
    expect(made.pressables).toBeGreaterThanOrEqual(3);
    expect((made.bars.at(-1) as { role?: string }).role).toBe("toolbar");
  });

  it("open the menu at the pointer on a right-click, though the message was never pointed at", () => {
    const ref = mount();
    ref.current?.openMenuAt(40, 60);
    root.flush();
    expect(made.pressables).toBeGreaterThanOrEqual(3);
    expect(useHoverRow.getState().pinned).toBe(message.id);
  });
});

describe("where a message's actions exist at all", () => {
  it("only on the web with a fine pointer that hovers: never on a phone, nor in a browser on a touch screen (../../ui/pointer.test.ts)", () => {
    const rows = readFileSync(new URL("./Messages.tsx", import.meta.url), "utf8");
    expect(rows).toContain('const WEB = Platform.OS === "web";');
    expect(rows).toMatch(/\{WEB && FINE_POINTER && enabled \? <HoverActions ref=\{bar\}/);
    expect(rows.match(/<HoverActions /g)).toHaveLength(1);
  });
});
