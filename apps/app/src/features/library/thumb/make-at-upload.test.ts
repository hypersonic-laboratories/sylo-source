// A file just added gets its thumbnail from the device that added it: made once from the file in hand, put for the account with the video's length, and
// asked again only after a passing refusal.
import { describe, expect, it, vi } from "vitest";

import type { ThumbPut, ThumbPutOutcome, ThumbWire } from "../../../core/chat/thumb-wire";
import { THUMB_RENDERER } from "./host";
import { createUploadThumbs, PUT_RETRY_MS } from "./make-at-upload";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

// a JPEG header that says it is 384 by 216
const JPEG = Uint8Array.of(0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 216, 1, 128, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);
const DONE = { id: "fAAAAAAAAAAAAAAAAAAAAA", sha256: "S".repeat(43) };

function rig(over: { canPut?: boolean; outcomes?: (ThumbPutOutcome | undefined)[]; made?: boolean } = {}) {
  const puts: ThumbPut[] = [];
  const outcomes = [...(over.outcomes ?? ["done"])];
  const waits: number[] = [];
  const wire = {
    canPut: () => over.canPut ?? true,
    put: async (put: ThumbPut) => {
      puts.push(put);
      return outcomes.shift();
    },
  } as unknown as ThumbWire;
  const make = vi.fn(async (kind: string) => (over.made === false ? undefined : { bytes: JPEG, w: 384, h: 216, ...(kind === "video" ? { ms: 42_000 } : {}) }));
  const thumbs = createUploadThumbs({
    wire: () => wire,
    make,
    base64: (bytes) => btoa(String.fromCharCode(...bytes)),
    after: async (ms) => void waits.push(ms),
  });
  return { thumbs, puts, make, waits };
}

describe("the thumbnail of a file just added", () => {
  it("is made from the file in hand and put for the file's contents, with a video's length", async () => {
    const r = rig();
    expect(await r.thumbs.afterUpload({ name: "clip.mp4", thumbFrom: { uri: "file:///cache/clip.mp4", mime: "video/mp4" } }, DONE)).toBe("done");
    expect(r.make).toHaveBeenCalledWith("video", { uri: "file:///cache/clip.mp4", mime: "video/mp4" }, "video/mp4");
    expect(r.puts).toHaveLength(1);
    expect(r.puts[0]).toMatchObject({
      item: { kind: "file", id: DONE.id },
      of: DONE.sha256,
      r: THUMB_RENDERER,
      mime: "image/jpeg",
      w: 384,
      h: 216,
      ms: 42_000,
    });
  });

  it("puts a picture's thumbnail with no length", async () => {
    const r = rig();
    await r.thumbs.afterUpload({ name: "IMG_1.HEIC", thumbFrom: { uri: "file:///cache/a.heic", mime: "image/heic" } }, DONE);
    expect(r.make).toHaveBeenCalledWith("image", expect.anything(), "image/heic");
    expect(r.puts[0]).not.toHaveProperty("ms");
  });

  it("makes nothing, and puts nothing, for a file with nothing to make it from, a type nothing draws, a connection that can not write or a decoder that fails", async () => {
    const none = rig();
    expect(await none.thumbs.afterUpload({ name: "clip.mp4" }, DONE)).toBeUndefined();
    expect(await none.thumbs.afterUpload({ name: "notes.csv", thumbFrom: { uri: "file:///x", mime: "text/csv" } }, DONE)).toBeUndefined();
    expect(none.make).not.toHaveBeenCalled();
    const readOnly = rig({ canPut: false });
    expect(await readOnly.thumbs.afterUpload({ name: "a.png", thumbFrom: { uri: "file:///x", mime: "image/png" } }, DONE)).toBeUndefined();
    expect(readOnly.make).not.toHaveBeenCalled();
    const broken = rig({ made: false });
    expect(await broken.thumbs.afterUpload({ name: "a.png", thumbFrom: { uri: "file:///x", mime: "image/png" } }, DONE)).toBeUndefined();
    expect(broken.puts).toHaveLength(0);
  });

  it("is put again after a passing refusal, and given up on after the last wait", async () => {
    const again = rig({ outcomes: ["busy", "done"] });
    expect(await again.thumbs.afterUpload({ name: "a.png", thumbFrom: { uri: "file:///x", mime: "image/png" } }, DONE)).toBe("done");
    expect(again.puts).toHaveLength(2);
    expect(again.waits).toEqual([PUT_RETRY_MS[0]]);
    const never = rig({ outcomes: ["busy", "no_keys", "busy", "busy"] });
    expect(await never.thumbs.afterUpload({ name: "a.png", thumbFrom: { uri: "file:///x", mime: "image/png" } }, DONE)).toBe("busy");
    expect(never.puts).toHaveLength(PUT_RETRY_MS.length + 1);
    const stale = rig({ outcomes: ["stale", "done"] });
    expect(await stale.thumbs.afterUpload({ name: "a.png", thumbFrom: { uri: "file:///x", mime: "image/png" } }, DONE)).toBe("stale");
    expect(stale.puts).toHaveLength(1);
  });
});
