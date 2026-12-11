// A video or a PDF is made on a phone only at upload, so no spec says this device can make one; the thumbnail its uploader put is still read and drawn.
import type { FileRef } from "@sylo/protocol/client/files";
import { describe, expect, it, vi } from "vitest";

import { itemFromFile } from "../stored";
import { createThumbs, type ThumbDeps } from "./service";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
vi.mock("./media-from-bytes", () => ({ MAKES_FROM_BYTES: false }));

const video = {
  id: "VVVVVVVVVVVVVVVVVVVVVV",
  name: "clip.mp4",
  media: "video/mp4",
  size: 9_000_000,
  sha256: "h1",
  at: "2026-11-02T10:00:00.000Z",
  source: { kind: "device" },
  thumb: { of: "h1", r: 4, mime: "image/jpeg", ms: 83_000 },
} as unknown as FileRef;

describe("a thumbnail kept for a file this device can not make one of", () => {
  it("is asked for, and the tile waits on it while it is on its way", () => {
    const wants: string[] = [];
    const letGo = vi.fn();
    const stored = {
      want: (item: { id: string }) => {
        wants.push(item.id);
        return letGo;
      },
      pending: () => true,
      isCurrent: () => false,
      peek: () => undefined,
      gaveUp: () => false,
      subscribe: () => () => undefined,
    };
    const deps = {
      read: async () => ({ kind: "refused", code: "unavailable" }),
      renderer: () => undefined,
      pace: async () => undefined,
      now: () => 1_000,
      after: () => 1,
      clear: () => undefined,
      canPut: () => true,
      put: async () => "done",
      base64: () => "",
      stored,
    } as unknown as ThumbDeps;
    const thumbs = createThumbs(deps);
    const item = itemFromFile(video);
    const release = thumbs.want(item);
    expect(wants).toHaveLength(1);
    expect(thumbs.pending(item)).toBe(true);
    release();
    expect(letGo).toHaveBeenCalledTimes(1);
  });
});
