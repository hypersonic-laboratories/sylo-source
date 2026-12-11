// A video, a picture too big for the thumbnailer (or one it can not read) and a PDF are made by the platform's decoder from the bytes read, where the
// platform makes them from bytes (the web); a thumbnail it makes carries a video's length into the put.
import type { FileRef } from "@sylo/protocol/client/files";
import { describe, expect, it, vi } from "vitest";

import { itemFromFile } from "../stored";
import { createThumbs, type ThumbDeps } from "./service";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
vi.mock("./media-from-bytes", () => ({ MAKES_FROM_BYTES: true }));

const file = (over: Partial<FileRef>): FileRef =>
  ({
    id: "VVVVVVVVVVVVVVVVVVVVVV",
    name: "clip.mp4",
    media: "video/mp4",
    size: 9_000_000,
    sha256: "h1",
    at: "2026-11-02T10:00:00.000Z",
    source: { kind: "device" },
    ...over,
  }) as unknown as FileRef;

const settle = () => new Promise((done) => setTimeout(done, 0));
const JPEG = Uint8Array.of(0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 216, 1, 128, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);

function rig(over: Partial<ThumbDeps> = {}) {
  const puts: unknown[] = [];
  const reads: string[] = [];
  const deps: ThumbDeps = {
    read: async (spec) => {
      reads.push(spec.how);
      return { kind: "bytes", bytes: new Uint8Array(10) };
    },
    renderer: () => undefined,
    pace: async () => undefined,
    now: () => 1_000,
    after: () => 1,
    clear: () => undefined,
    canPut: () => true,
    put: async (_item, thumb) => {
      puts.push(thumb);
      return "done";
    },
    base64: (bytes) => btoa(String.fromCharCode(...bytes)),
    ...over,
  };
  return { thumbs: createThumbs(deps), puts, reads };
}

describe("media made from bytes", () => {
  it("a video is read once, decoded with its length, held, and put with the length", async () => {
    const decoded = vi.fn(async () => ({ bytes: JPEG, w: 384, h: 216, ms: 83_000 }));
    const r = rig({ media: decoded });
    const item = { ...itemFromFile(file({})), contentOf: "h1" };
    r.thumbs.want(item);
    await settle();
    expect(r.reads).toEqual(["video"]);
    expect(decoded).toHaveBeenCalledWith("video", { bytes: expect.any(Uint8Array) }, "video/mp4");
    expect(r.thumbs.peek(item)).toMatchObject({ t: "image", ms: 83_000 });
    expect(r.puts).toEqual([expect.objectContaining({ mime: "image/jpeg", w: 384, h: 216, ms: 83_000 })]);
  });

  it("a HEIC picture is decoded as an image, and one the decoder can not read keeps its designed face for good", async () => {
    const decoded = vi.fn(async () => undefined);
    const r = rig({ media: decoded });
    const item = { ...itemFromFile(file({ id: "HHHHHHHHHHHHHHHHHHHHHH", name: "IMG_1.HEIC", media: "image/heic", size: 3_000_000 })), contentOf: "h1" };
    r.thumbs.want(item);
    await settle();
    expect(decoded).toHaveBeenCalledWith("image", expect.anything(), "image/heic");
    expect(r.thumbs.peek(item)).toBeUndefined();
    expect(r.puts).toEqual([]);
    expect(r.thumbs.pending(item)).toBe(false);
  });
});
