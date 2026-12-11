/**
 * What a SendUserFile call handed over, drawn as Sylo RS draws it (the app half of "Remote shows a SendUserFile's pictures as a gallery"): square tiles three to a
 * row with the caption under them in small words, and a tap on a tile opens the viewer on just that call's pictures, with the caption in it. Run by the real
 * reconciler over stand-ins that record what is drawn (src/fx/test-hook-root.ts).
 */
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "@/fx/test-hook-root";

import type { BodyState } from "./body-store";
import { GALLERY_W, pictureLayout, TILE_GAP } from "./model";
import { type PictureSource, PictureSourceContext } from "./picture-source";

const drawn = vi.hoisted(() => ({
  tiles: [] as { label: string; width: number; onPress: () => void }[],
  /** The order things were drawn in: the tiles' grid, then the caption. */
  order: [] as string[],
  words: [] as string[],
  lightbox: [] as { startId: string; ids: string[]; caption?: string }[],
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
  PressableScale: (props: { accessibilityLabel: string; onPress: () => void; style?: unknown; children?: ReactNode }) => {
    const style = ([] as unknown[]).concat(props.style).find((one) => typeof (one as { width?: unknown } | undefined)?.width === "number") as
      | { width: number }
      | undefined;
    drawn.tiles.push({ label: props.accessibilityLabel, width: style?.width ?? 0, onPress: props.onPress });
    drawn.order.push("tile");
    return props.children ?? null;
  },
  Text: ({ children }: { children?: ReactNode }) => {
    if (typeof children === "string") {
      drawn.words.push(children);
      drawn.order.push("words");
    }
    return null;
  },
}));
vi.mock("./FileReader", () => ({ FileReader: () => null }));
vi.mock("./filed", () => ({ chipOpens: () => ({ kind: "reader" }), offerFiled: () => Promise.resolve() }));
vi.mock("./preview/FilePreview", () => ({ FilePreview: () => null }));
vi.mock("./Lightbox", () => ({
  Lightbox: (props: { pictures: readonly AttachmentRef[]; startId: string; caption?: string }) => {
    drawn.lightbox.push({ startId: props.startId, ids: props.pictures.map((p) => p.id), ...(props.caption === undefined ? {} : { caption: props.caption }) });
    return null;
  },
}));

import { AttachmentsBlock } from "./AttachmentsBlock";

const refs = (count: number): AttachmentRef[] =>
  Array.from({ length: count }, (_, i) => ({ kind: "image" as const, id: `tp:61:${i + 1}`, name: `render-${i + 1}.png`, mime: "image/png", size: 0 }));
const READY: BodyState = { status: "ready", uri: "file:///x.png" } as BodyState;
const source: PictureSource = { view: () => READY, subscribe: () => () => {}, want: () => () => {}, retry: () => {} };
const CAPTION = "Site plan, ground floor and elevation at 300 dpi, then four concept renders.";

function render(count: number, caption?: string) {
  const root = hookRoot();
  root.render(
    createElement(
      PictureSourceContext.Provider,
      { value: source },
      createElement(AttachmentsBlock, { refs: refs(count), side: "them", threeUp: true, ...(caption === undefined ? {} : { caption }) }),
    ),
  );
  return root;
}

afterEach(() => {
  drawn.tiles.length = 0;
  drawn.order.length = 0;
  drawn.words.length = 0;
  drawn.lightbox.length = 0;
});

describe("a gallery's grid", () => {
  it("is three square tiles to a row, whatever their number", () => {
    for (const count of [2, 3, 4, 5, 7, 8]) {
      const { columns, tiles } = pictureLayout(refs(count), true);
      expect(columns, `${count} pictures`).toBe(3);
      expect(tiles).toHaveLength(count);
      const side = Math.floor((GALLERY_W - TILE_GAP * 2) / 3);
      for (const tile of tiles) expect([tile.width, tile.height]).toEqual([side, side]);
    }
    // a message's own pictures keep their two columns of two or four
    expect(pictureLayout(refs(4)).columns).toBe(2);
  });

  it("draws one tile for each picture of the call, and the caption under them", () => {
    const root = render(7, CAPTION);
    expect(drawn.tiles).toHaveLength(7);
    expect(new Set(drawn.tiles.map((t) => t.width)).size).toBe(1);
    expect(drawn.words).toEqual([CAPTION]);
    expect(drawn.order.lastIndexOf("tile")).toBeLessThan(drawn.order.indexOf("words"));
    root.unmount();
  });

  it("draws no caption for a call that sent none", () => {
    const root = render(3);
    expect(drawn.tiles).toHaveLength(3);
    expect(drawn.words).toEqual([]);
    root.unmount();
  });

  it("opens the viewer on the tapped picture, with just this call's pictures to page across and the caption to show", () => {
    const root = render(7, CAPTION);
    drawn.tiles.find((t) => t.label === "Photo, render-4.png")?.onPress();
    root.flush();
    expect(drawn.lightbox.at(-1)).toEqual({ startId: "tp:61:4", ids: refs(7).map((r) => r.id), caption: CAPTION });
    root.unmount();
  });
});
