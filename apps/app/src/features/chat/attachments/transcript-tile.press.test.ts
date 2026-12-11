/**
 * A tile of a picture in a session's transcript, by what the Remote thread's source says of it (the app half of "Remote does not show pictures that are in a
 * session's transcript"): loading draws bones (never a bare grey box) and does not press; ready opens the lightbox on that picture; failed says "Couldn’t load. Tap to try again" and a
 * press asks for that picture again (and does not open the lightbox); gone and unavailable say why and do nothing. Run by the real reconciler over stand-ins that
 * record what is drawn and keep the presses (src/fx/test-hook-root.ts).
 */
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "@/fx/test-hook-root";

import type { BodyState } from "./body-store";
import { type PictureSource, PictureSourceContext } from "./picture-source";

const drawn = vi.hoisted(() => ({
  presses: new Map<string, { onPress: () => void; disabled: boolean }>(),
  words: [] as string[],
  bones: [] as string[],
  lightbox: [] as { startId: string; ids: string[] }[],
}));

vi.mock("react-native", () => ({
  StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {} },
  View: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("@/design", async () => {
  const tokens = await import("@/design/tokens");
  return { radius: { row: 12 }, useTheme: () => ({ scheme: "light", colors: tokens.colors.light }) };
});
vi.mock("@/features/library/store", () => ({ useLibrary: { getState: () => ({ items: [], live: false }) } }));
vi.mock("@/ui", () => ({
  PressableScale: (props: { accessibilityLabel: string; onPress: () => void; disabled?: boolean; children?: ReactNode }) => {
    drawn.presses.set(props.accessibilityLabel, { onPress: props.onPress, disabled: props.disabled === true });
    return props.children ?? null;
  },
  Skeleton: ({ label }: { label: string }) => {
    drawn.bones.push(label);
    return null;
  },
  SkeletonBlock: () => null,
  Text: ({ children }: { children?: ReactNode }) => {
    if (typeof children === "string") drawn.words.push(children);
    return null;
  },
}));
vi.mock("./FileReader", () => ({ FileReader: () => null }));
vi.mock("./filed", () => ({ chipOpens: () => ({ kind: "reader" }), offerFiled: () => Promise.resolve() }));
vi.mock("./preview/FilePreview", () => ({ FilePreview: () => null }));
vi.mock("./Lightbox", () => ({
  Lightbox: (props: { pictures: readonly AttachmentRef[]; startId: string }) => {
    drawn.lightbox.push({ startId: props.startId, ids: props.pictures.map((p) => p.id) });
    return null;
  },
}));

import { AttachmentsBlock } from "./AttachmentsBlock";

const ref: AttachmentRef = { kind: "image", id: "tp:320678:1", name: "Pasted image.png", mime: "image/png", size: 0 };

function source(state: BodyState) {
  const calls = { retry: [] as string[], want: [] as string[] };
  const value: PictureSource = {
    view: () => state,
    subscribe: () => () => {},
    want: (r) => {
      calls.want.push(r.id);
      return () => {};
    },
    retry: (r) => {
      calls.retry.push(r.id);
    },
  };
  return { value, calls };
}

function render(state: BodyState) {
  const s = source(state);
  const root = hookRoot();
  root.render(createElement(PictureSourceContext.Provider, { value: s.value }, createElement(AttachmentsBlock, { refs: [ref] })));
  return { ...s, root };
}

afterEach(() => {
  drawn.presses.clear();
  drawn.words.length = 0;
  drawn.bones.length = 0;
  drawn.lightbox.length = 0;
});

describe("a tile of a picture in a session's transcript", () => {
  it("asks for its picture as it is drawn, and is a tile that does not press while it loads", () => {
    const { calls, root } = render({ status: "loading" });
    expect(calls.want).toEqual(["tp:320678:1"]);
    const tile = drawn.presses.get("Photo, Pasted image.png");
    expect(tile?.disabled).toBe(true);
    expect(drawn.words).toEqual([]);
    expect(drawn.bones).toEqual(["Loading the photo"]);
    root.unmount();
  });

  it("opens the lightbox on that picture once it is ready", () => {
    const { root } = render({ status: "ready", uri: "data:image/png;base64,AQID" });
    const tile = drawn.presses.get("Photo, Pasted image.png");
    expect(tile?.disabled).toBe(false);
    expect(drawn.lightbox).toEqual([]);
    tile?.onPress();
    root.flush();
    expect(drawn.lightbox).toEqual([{ startId: "tp:320678:1", ids: ["tp:320678:1"] }]);
    root.unmount();
  });

  it("says it did not load and that a tap tries again, and a tap asks for that picture again without opening the lightbox", () => {
    const { calls, root } = render({ status: "failed" });
    expect(drawn.words).toEqual(["Couldn’t load. Tap to try again"]);
    const tile = drawn.presses.get("Photo, Pasted image.png. Couldn’t load. Tap to try again");
    expect(tile?.disabled).toBe(false);
    tile?.onPress();
    root.flush();
    expect(calls.retry).toEqual(["tp:320678:1"]);
    expect(drawn.lightbox).toEqual([]);
    root.unmount();
  });

  it("says No longer available for a picture the Mac no longer has, and a tap does nothing", () => {
    const { calls, root } = render({ status: "gone" });
    expect(drawn.words).toEqual(["No longer available"]);
    const tile = drawn.presses.get("Photo, Pasted image.png. No longer available");
    expect(tile?.disabled).toBe(true);
    expect(calls.retry).toEqual([]);
    root.unmount();
  });

  it("gives a reason of its own where the Mac has one", () => {
    const { root } = render({ status: "unavailable", words: "Too big to show here" });
    expect(drawn.words).toEqual(["Too big to show here"]);
    root.unmount();
  });

  it("says No preview outside a Remote thread, where there is no source to ask", () => {
    const root = hookRoot();
    root.render(createElement(AttachmentsBlock, { refs: [ref] }));
    expect(drawn.words).toEqual(["No preview"]);
    root.unmount();
  });
});
