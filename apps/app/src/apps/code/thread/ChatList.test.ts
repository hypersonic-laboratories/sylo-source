/**
 * The list is upside down and its bottom is offset 0, checked by what it does: the props it hands the scroller, the scroll it asks for, and when it holds the
 * reader's row. The scroller is a stand-in that records both.
 */
import { createElement, type Ref, useImperativeHandle } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

const scrolled: unknown[] = [];
let props: Record<string, unknown> = {};
vi.mock("react-native", () => ({
  View: "View",
  ActivityIndicator: "ActivityIndicator",
  StyleSheet: { create: <T>(s: T) => s, absoluteFill: {} },
  FlatList: (p: Record<string, unknown>) => {
    props = p;
    useImperativeHandle(p.ref as Ref<unknown>, () => ({ scrollToOffset: (a: unknown) => scrolled.push(a), scrollToIndex: () => undefined }), []);
    return null;
  },
}));
vi.mock("@/design", () => ({ useTheme: () => ({ colors: { text: { tertiary: "#888" } } }) }));

import { ChatList } from "./ChatList";
import type { ChatListHandle } from "./chatListTypes";

type Item = { id: string };
const data: Item[] = Array.from({ length: 30 }, (_, i) => ({ id: `r${30 - i}` }));
let root: HookRoot;
const handle: { current: ChatListHandle | null } = { current: null };

const mount = (extra: Record<string, unknown> = {}) => {
  root.render(
    createElement(ChatList<Item>, {
      data,
      keyExtractor: (i: Item) => i.id,
      renderItem: () => createElement("View"),
      ref: (h: ChatListHandle | null) => {
        handle.current = h;
      },
      ...extra,
    }),
  );
};
const scrollTo = (y: number) =>
  (props.onScroll as (e: unknown) => void)({ nativeEvent: { contentOffset: { y }, layoutMeasurement: { height: 800 }, contentSize: { height: 4000 } } });

beforeEach(() => {
  scrolled.length = 0;
  props = {};
  root = hookRoot();
});

describe("the thread list", () => {
  it("is upside down with a window sized for a session's heavier rows, so a hard load and a send rest at the bottom", () => {
    mount();
    expect(props.inverted).toBe(true);
    expect(props.initialNumToRender).toBe(12);
    expect(props.maxToRenderPerBatch).toBe(12);
    expect(props.windowSize).toBe(7);
    expect(props.onEndReachedThreshold).toBe(1.5);
  });

  it("goes to the bottom by asking the scroller for offset 0, however far up the reader is", () => {
    mount();
    scrollTo(1800);
    handle.current?.scrollToBottom(false);
    expect(scrolled).toEqual([{ offset: 0, animated: false }]);
  });

  it("holds the row being read still only when the reader is up the thread, never at the bottom", () => {
    mount();
    expect(props.maintainVisibleContentPosition).toBeUndefined();
    scrollTo(900);
    root.flush();
    expect(props.maintainVisibleContentPosition).toBeDefined();
    handle.current?.scrollToBottom(false);
    root.flush();
    expect(props.maintainVisibleContentPosition).toBeUndefined();
  });

  it("is at the bottom again when the reader lets go a few points above it, though no scroll event follows the release", () => {
    const pinned = vi.fn();
    mount({ onPinnedChange: pinned });
    const begin = props.onScrollBeginDrag as () => void;
    begin();
    scrollTo(900);
    scrollTo(12); // a hand still on the list: only the very bottom counts
    expect(pinned).toHaveBeenLastCalledWith(false);
    (props.onScrollEndDrag as (e: unknown) => void)({ nativeEvent: { velocity: { y: 0 }, contentOffset: { y: 12 } } });
    expect(pinned).toHaveBeenLastCalledWith(true);
    root.flush();
    expect(props.maintainVisibleContentPosition).toBeUndefined();
    // a flick that coasts to rest the same way
    begin();
    scrollTo(900);
    scrollTo(20);
    (props.onMomentumScrollEnd as (e: unknown) => void)({ nativeEvent: { contentOffset: { y: 20 } } });
    expect(pinned).toHaveBeenLastCalledWith(true);
  });

  it("asks for older history when the reader nears the top of what is held, once, and not while a page is on its way", async () => {
    vi.useFakeTimers();
    const older = vi.fn();
    mount({ hasOlder: true, onNearOldest: older });
    (props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { height: 800 } } });
    (props.onContentSizeChange as (w: number, h: number) => void)(400, 4000);
    scrollTo(3000);
    await vi.advanceTimersByTimeAsync(200);
    root.flush();
    mount({ hasOlder: true, loadingOlder: true, onNearOldest: older });
    const before = older.mock.calls.length;
    await vi.advanceTimersByTimeAsync(200);
    expect(older.mock.calls.length).toBe(before);
    vi.useRealTimers();
    expect(before).toBeGreaterThan(0);
  });
});
