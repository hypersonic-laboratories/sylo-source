/**
 * A coding session's bubble draws a sent picture as a small thumbnail drawn whole (never cropped, never the chat's 240-wide tile), and a file as its chip. Run by the
 * real reconciler over stand-ins that record the tile's size, the picture's fit and the chips drawn (src/fx/test-hook-root.ts).
 */
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { hookRoot } from "@/fx/test-hook-root";

import { type PictureSource, PictureSourceContext } from "./picture-source";

const drawn = vi.hoisted(() => ({
  tiles: [] as { width: number; height: number }[],
  fits: [] as string[],
  words: [] as string[],
}));

vi.mock("react-native", () => ({
  StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {} },
  View: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock("expo-image", () => ({
  Image: (props: { contentFit: string }) => {
    drawn.fits.push(props.contentFit);
    return null;
  },
}));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("@/design", async () => {
  const tokens = await import("@/design/tokens");
  return { radius: { row: 12 }, useTheme: () => ({ scheme: "light", colors: tokens.colors.light }) };
});
vi.mock("@/features/library/store", () => ({ useLibrary: { getState: () => ({ items: [], live: false }) } }));
vi.mock("@/ui", () => ({
  PressableScale: (props: { style?: unknown; children?: ReactNode }) => {
    const style = ([] as unknown[]).concat(props.style).flat() as { width?: number; height?: number }[];
    const sized = style.find((s) => typeof s?.width === "number" && typeof s?.height === "number");
    if (sized?.width !== undefined && sized.height !== undefined && sized.width !== 240) drawn.tiles.push({ width: sized.width, height: sized.height });
    return props.children ?? null;
  },
  Skeleton: () => null,
  SkeletonBlock: () => null,
  Text: ({ children }: { children?: ReactNode }) => {
    if (typeof children === "string") drawn.words.push(children);
    return null;
  },
}));
vi.mock("./FileReader", () => ({ FileReader: () => null }));
vi.mock("./filed", () => ({ chipOpens: () => ({ kind: "reader" }), offerFiled: () => Promise.resolve() }));
vi.mock("./preview/FilePreview", () => ({ FilePreview: () => null }));
vi.mock("./Lightbox", () => ({ Lightbox: () => null }));

import { AttachmentsBlock } from "./AttachmentsBlock";

const picture = (id: string, w?: number, h?: number): AttachmentRef => ({
  kind: "image",
  id,
  name: "wide.png",
  mime: "image/png",
  size: 100,
  ...(w === undefined ? {} : { w, h }),
});
const note: AttachmentRef = { kind: "file", id: "f1", name: "note.txt", mime: "text/plain", size: 47 };
const loaded = { status: "ready", uri: "blob:x" } as const;
const ready: PictureSource = {
  view: () => loaded,
  subscribe: () => () => {},
  want: () => () => {},
  retry: () => {},
};

function draw(refs: AttachmentRef[], thumbs: boolean) {
  drawn.tiles.length = 0;
  drawn.fits.length = 0;
  drawn.words.length = 0;
  const root = hookRoot();
  root.render(createElement(PictureSourceContext.Provider, { value: ready }, createElement(AttachmentsBlock, { refs, thumbs })));
  root.unmount();
}

describe("a sent picture in a coding session's bubble", () => {
  it("is a thumbnail in a 144-point box drawn whole, whatever its shape, and a file beside it is a chip with its name and size", () => {
    draw([picture("tp:1:1", 600, 300), note], true);
    expect(drawn.tiles).toEqual([{ width: 144, height: 72 }]);
    expect(drawn.fits).toEqual(["contain"]);
    expect(drawn.words).toEqual(expect.arrayContaining(["note.txt"]));
    expect(drawn.words.some((w) => w.includes("47 B"))).toBe(true);
  });

  it("is a 4:3 box, still whole, while its shape is not known", () => {
    draw([picture("tp:1:1")], true);
    expect(drawn.tiles).toEqual([{ width: 144, height: 108 }]);
    expect(drawn.fits).toEqual(["contain"]);
  });

  it("several are small squares, and the chat keeps its own cropped 240-wide tile", () => {
    draw([picture("tp:1:1", 10, 10), picture("tp:1:2", 10, 10)], true);
    expect(drawn.tiles).toEqual([
      { width: 84, height: 84 },
      { width: 84, height: 84 },
    ]);
    draw([picture("tp:1:1", 600, 300)], false);
    expect(drawn.fits).toEqual(["cover"]);
    expect(drawn.tiles).toEqual([]);
  });
});
