// The thumbnail the platform draws is saved to the cache folder whatever `base64` says: each file is deleted as soon as its base64 is read, on every path.
import { describe, expect, it, vi } from "vitest";

vi.mock("expo", () => ({ requireOptionalNativeModule: () => undefined }));

import { drawn } from "./media";

type Lib = Parameters<typeof drawn>[0];

function fakeLib(save: (n: number) => Promise<{ uri: string; base64?: string; width: number; height: number }>) {
  let saves = 0;
  const ref = (width: number, height: number) => ({ width, height, saveAsync: () => save(++saves) });
  const context = () => ({ resize: () => ({ renderAsync: async () => ref(384, 216) }), renderAsync: async () => ref(3000, 2000) });
  return { ImageManipulator: { manipulate: context }, SaveFormat: { JPEG: "jpeg" } } as unknown as Lib;
}

describe("the JPEG the platform saves", () => {
  it("is deleted after its base64 is read, once for each draw", async () => {
    const removed: string[] = [];
    const lib = fakeLib(async (n) => ({ uri: `file:///cache/${n}.jpg`, base64: "AQID", width: 384, height: 216 }));
    for (let at = 0; at < 3; at += 1) expect(await drawn(lib, "file:///a.png", 384, 0.7, (uri) => removed.push(uri))).toMatchObject({ w: 384, h: 216 });
    expect(removed).toEqual(["file:///cache/1.jpg", "file:///cache/2.jpg", "file:///cache/3.jpg"]);
  });

  it("is deleted when it has no base64 and when reading it throws", async () => {
    const removed: string[] = [];
    const none = fakeLib(async () => ({ uri: "file:///cache/none.jpg", width: 1, height: 1 }));
    expect(await drawn(none, "file:///a.png", 384, 0.7, (uri) => removed.push(uri))).toBeUndefined();
    const bad = fakeLib(async () => ({ uri: "file:///cache/bad.jpg", base64: "***", width: 1, height: 1 }));
    await expect(drawn(bad, "file:///a.png", 384, 0.7, (uri) => removed.push(uri))).rejects.toThrow();
    expect(removed).toEqual(["file:///cache/none.jpg", "file:///cache/bad.jpg"]);
  });
});
