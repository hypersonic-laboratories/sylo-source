/**
 * What a SendUserFile call handed over, opened in the viewer: a page for each of that call's pictures and no others (so a swipe or an arrow key pages across just those),
 * the "n of N" it is at, and the call's caption shown under the picture. Run by the real reconciler over stand-ins that keep what is drawn (src/fx/test-hook-root.ts).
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
    // "2 of 7" is drawn as its three pieces
    else if (Array.isArray(children)) drawn.words.push(children.join(""));
    return null;
  },
}));
vi.mock("./desk", () => ({ useDesk: (select: (d: { held: Record<string, never> }) => unknown) => select({ held: {} }) }));

import { Lightbox } from "./Lightbox";
import { stepIndex } from "./model";

const refs: AttachmentRef[] = Array.from({ length: 3 }, (_, i) => ({
  kind: "image" as const,
  id: `tp:61:${i + 1}`,
  name: `render-${i + 1}.png`,
  mime: "image/png",
  size: 0,
}));
const CAPTION = "Site plan, ground floor and elevation at 300 dpi.";
const source: PictureSource = {
  view: () => ({ status: "ready", uri: "file:///x.png" }) as BodyState,
  subscribe: () => () => {},
  want: () => () => {},
  retry: () => {},
};

function open(caption?: string, startId = "tp:61:2") {
  const root = hookRoot();
  root.render(
    createElement(
      PictureSourceContext.Provider,
      { value: source },
      createElement(Lightbox, { pictures: refs, startId, ...(caption === undefined ? {} : { caption }), onClose: () => {} }),
    ),
  );
  return root;
}

afterEach(() => {
  drawn.presses.clear();
  drawn.words.length = 0;
  drawn.frames.length = 0;
});

describe("the viewer on a SendUserFile call's pictures", () => {
  it("has a page for each of the call's pictures, says which one it is at, and shows the caption", () => {
    const root = open(CAPTION);
    // each page draws again as a picture arrives: the pages are what is drawn, once each
    expect([...new Set(drawn.frames)]).toEqual(["Photo, render-1.png", "Photo, render-2.png", "Photo, render-3.png"]);
    expect(drawn.words).toContain("2 of 3");
    expect(drawn.words).toContain(CAPTION);
    root.unmount();
  });

  it("shows no caption of a call that sent none", () => {
    const root = open();
    expect(new Set(drawn.words.filter((w) => w !== "2 of 3" && w !== "render-2.png"))).toEqual(new Set());
    root.unmount();
  });

  it("pages from one picture to the next and back, and stops at the ends", () => {
    expect([stepIndex(0, 3, 1), stepIndex(1, 3, 1), stepIndex(2, 3, 1)]).toEqual([1, 2, 2]);
    expect([stepIndex(0, 3, -1), stepIndex(1, 3, -1), stepIndex(2, 3, -1)]).toEqual([0, 0, 1]);
  });
});
