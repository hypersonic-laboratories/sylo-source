/**
 * A picture of a session's transcript that did not load, opened in the lightbox: its page says "Couldn’t load. Tap to try again" as words that can be pressed, and the
 * press asks the thread's source for that picture again. A picture your Sylo no longer has, or the Mac cannot show, says why and has nothing to press. Run by the real
 * reconciler over stand-ins that keep what is drawn (src/fx/test-hook-root.ts).
 */
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "@/fx/test-hook-root";

import type { BodyState } from "./body-store";
import { type PictureSource, PictureSourceContext } from "./picture-source";

const { drawn, passes } = vi.hoisted(() => ({
  drawn: { presses: new Map<string, () => void>(), words: [] as string[], frames: [] as string[] },
  passes: ({ children }: { children?: ReactNode }) => children ?? null,
}));

vi.mock("react-native", () => ({
  Modal: passes,
  Platform: { OS: "ios" },
  ScrollView: passes,
  StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {}, flatten: (style: unknown) => style },
  useWindowDimensions: () => ({ width: 400, height: 800 }),
  View: passes,
}));
vi.mock("react-native-gesture-handler", () => ({ GestureDetector: passes, GestureHandlerRootView: passes, usePanGesture: () => ({}) }));
vi.mock("react-native-reanimated", () => ({
  default: { View: passes, ScrollView: passes },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: unknown) => ({ value }),
  withTiming: (value: unknown) => value,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("react-native-worklets", () => ({ scheduleOnRN: () => {} }));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("@/design", () => ({ announce: () => {}, duration: {}, tween: () => ({}) }));
vi.mock("@/features/library/Zoomable", () => ({
  Zoomable: (props: { label: string }) => {
    drawn.frames.push(props.label);
    return null;
  },
}));
vi.mock("@/ui/keyOwner", () => ({ keyIsAControls: () => false }));
vi.mock("@/ui", () => ({
  PressableScale: (props: { accessibilityLabel: string; onPress: () => void; children?: ReactNode }) => {
    drawn.presses.set(props.accessibilityLabel, props.onPress);
    return props.children ?? null;
  },
  Text: ({ children }: { children?: ReactNode }) => {
    if (typeof children === "string") drawn.words.push(children);
    return null;
  },
}));
vi.mock("./desk", () => ({ useDesk: (select: (d: { held: Record<string, never> }) => unknown) => select({ held: {} }) }));

import { RefPage } from "./Lightbox";

const ref: AttachmentRef = { kind: "image", id: "tp:320678:1", name: "Pasted image.png", mime: "image/png", size: 0 };
const WORDS = "Couldn’t load. Tap to try again";

function open(state: BodyState) {
  const retries: string[] = [];
  const source: PictureSource = {
    view: () => state,
    subscribe: () => () => {},
    want: () => () => {},
    retry: (r) => {
      retries.push(r.id);
    },
  };
  const root = hookRoot();
  const page = createElement(RefPage, { picture: ref, width: 400, height: 800, top: 0, bottom: 0, load: true, onBackdrop: () => {} });
  root.render(createElement(PictureSourceContext.Provider, { value: source }, page));
  return { retries, root };
}

afterEach(() => {
  drawn.presses.clear();
  drawn.words.length = 0;
  drawn.frames.length = 0;
});

describe("a transcript picture that failed, in the lightbox", () => {
  it("says it did not load as words that are pressed, and the press asks for that picture again", () => {
    const { retries, root } = open({ status: "failed" });
    expect(drawn.words).toContain(WORDS);
    expect(drawn.frames).toEqual([]);
    drawn.presses.get(WORDS)?.();
    expect(retries).toEqual(["tp:320678:1"]);
    root.unmount();
  });

  it("gives nothing to press for a picture that is gone or that the Mac cannot show", () => {
    for (const state of [{ status: "gone" }, { status: "unavailable", words: "Too big to show here" }] as const) {
      drawn.presses.clear();
      drawn.words.length = 0;
      const { retries, root } = open(state);
      expect(drawn.words.some((w) => w === WORDS)).toBe(false);
      expect(drawn.words.length).toBeGreaterThan(0);
      expect(drawn.presses.size).toBe(0);
      expect(retries).toEqual([]);
      root.unmount();
    }
  });

  it("shows the picture itself once it is ready, with nothing to retry", () => {
    const { root } = open({ status: "ready", uri: "data:image/png;base64,AQID" });
    expect(drawn.frames).toEqual(["Photo, Pasted image.png"]);
    expect(drawn.presses.size).toBe(0);
    root.unmount();
  });
});
