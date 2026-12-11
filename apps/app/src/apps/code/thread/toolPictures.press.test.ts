/**
 * The pictures a tool gave back (an image read, a screenshot: `result.images` of a tool_result block, inline or by ref) draw in the thread as tiles under the turn's
 * steps, and a tap on a ready tile opens the lightbox. Run by the real reconciler over the real tile and the thread's own picture source, with only the host's
 * answer stood in. A session another program is writing (read-only here) reads its pictures the same way: the blob ask never looks at who writes the session.
 */
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "@/fx/test-hook-root";

const drawn = vi.hoisted(() => ({
  presses: new Map<string, { onPress: () => void; disabled: boolean }>(),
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
  Skeleton: () => null,
  SkeletonBlock: () => null,
  Text: () => null,
}));
vi.mock("@/features/chat/attachments/FileReader", () => ({ FileReader: () => null }));
vi.mock("@/features/chat/attachments/filed", () => ({ chipOpens: () => ({ kind: "reader" }), offerFiled: () => Promise.resolve() }));
vi.mock("@/features/chat/attachments/preview/FilePreview", () => ({ FilePreview: () => null }));
vi.mock("@/features/chat/attachments/Lightbox", () => ({
  Lightbox: (props: { pictures: readonly { id: string }[]; startId: string }) => {
    drawn.lightbox.push({ startId: props.startId, ids: props.pictures.map((p) => p.id) });
    return null;
  },
}));
vi.mock("../file-source", () => ({ hold: async (_b: Uint8Array, name: string) => ({ uri: `blob:${name}`, release: () => {} }) }));

import { AttachmentsBlock } from "@/features/chat/attachments/AttachmentsBlock";
import { PictureSourceContext } from "@/features/chat/attachments/picture-source";
import { createBlobPictures } from "../data/blobs";
import { blocksToRows } from "../data/rows";
import type { Transport } from "../data/transport";
import type { Block } from "../data/wire";
import { listItemsOf } from "./items";

const INLINE = "data:image/png;base64,iVBORw0KGgo=";
const REF = "m.40.2.r1";
const KEY = { hostId: "h1", session: "s1" };

const blocks = (images: object[]): Block[] =>
  [
    {
      id: "b1#0",
      order: "2026-11-11T09:00:00Z#1#0",
      ts: "2026-11-11T09:00:00Z",
      role: "assistant",
      kind: "tool_use",
      tool: { name: "Read", id: "t1", input: { file_path: "/x/a.png" } },
    },
    { id: "b2#0", order: "2026-11-11T09:00:01Z#2#0", ts: "2026-11-11T09:00:01Z", role: "user", kind: "tool_result", result: { toolUseId: "t1", images } },
  ] as unknown as Block[];

const itemsOf = (images: object[]) => listItemsOf(blocksToRows(blocks(images)), new Map(), 0, () => 0);

afterEach(() => {
  drawn.presses.clear();
  drawn.lightbox.length = 0;
});

describe("the pictures of a tool result", () => {
  it("are the atts of the turn's steps row, an inline one drawn from its data and a big one asked by its ref; a type that is not drawn is dropped", () => {
    const [item] = itemsOf([
      { mediaType: "image/png", dataUrl: INLINE },
      { mediaType: "image/png", ref: REF, bytes: 900_000 },
      { mediaType: "image/svg+xml", dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" },
    ]);
    expect(item?.row.kind).toBe("steps");
    expect(item?.atts.map((a) => ({ uri: a.att.uri, ref: a.att.ref?.id }))).toEqual([{ uri: INLINE }, { ref: REF }]);
    expect(new Set(item?.atts.map((a) => a.ref.id)).size).toBe(2);
    expect(item?.atts.every((a) => a.ref.id.startsWith("tp:") && a.ref.kind === "image")).toBe(true);
  });

  it("an inline one is one state object across reads (a snapshot that is new on every read loops the tile's subscription)", () => {
    const [item] = itemsOf([{ mediaType: "image/png", dataUrl: INLINE }]);
    const pictures = createBlobPictures(undefined, undefined);
    const a = item?.atts[0];
    pictures.note(a?.ref as never, a?.att as never);
    expect(pictures.view(a?.ref as never)).toBe(pictures.view(a?.ref as never));
    expect(pictures.view(a?.ref as never)).toEqual({ status: "ready", uri: INLINE });
  });

  it("are none when the result had no picture", () => {
    expect(itemsOf([])[0]?.atts).toEqual([]);
  });
});

describe("a tool picture's tile", () => {
  const mount = async (images: object[], transport: Transport) => {
    const [item] = itemsOf(images);
    const pictures = createBlobPictures(transport, KEY);
    for (const a of item?.atts ?? []) pictures.note(a.ref, a.att);
    const root = hookRoot();
    root.render(
      createElement(
        PictureSourceContext.Provider,
        { value: pictures },
        createElement(AttachmentsBlock, { refs: (item?.atts ?? []).map((a) => a.ref), side: "them" }),
      ),
    );
    await vi.waitFor(() => expect([...drawn.presses.values()].every((p) => !p.disabled)).toBe(true));
    return { root, id: item?.atts[0]?.ref.id };
  };

  it("a ref'd picture is asked of the Mac by its whole ref, and a tap on its tile opens the lightbox on it", async () => {
    const asked: string[] = [];
    const transport = {
      blob: async (_k: unknown, ref: { id: string }) => (asked.push(ref.id), { ok: true, bytes: new Uint8Array([1, 2, 3]) }),
    } as unknown as Transport;
    const { root, id } = await mount([{ mediaType: "image/png", ref: REF, bytes: 900_000 }], transport);
    expect(asked).toEqual([REF]);
    expect(drawn.lightbox).toEqual([]);
    [...drawn.presses.values()][0]?.onPress();
    root.flush();
    expect(drawn.lightbox).toEqual([{ startId: id, ids: [id] }]);
    root.unmount();
  });

  it("an inline picture opens the lightbox with no ask of the Mac at all (a session read-only here reads the same)", async () => {
    const blob = vi.fn(async () => ({ ok: false, code: "not_found" }));
    const { root, id } = await mount([{ mediaType: "image/png", dataUrl: INLINE }], { blob } as unknown as Transport);
    [...drawn.presses.values()][0]?.onPress();
    root.flush();
    expect(drawn.lightbox).toEqual([{ startId: id, ids: [id] }]);
    expect(blob).not.toHaveBeenCalled();
    root.unmount();
  });
});
