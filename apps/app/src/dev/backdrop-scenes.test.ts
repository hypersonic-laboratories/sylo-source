import { describe, expect, it } from "vitest";

import { passes } from "@/design/backdrop/derive";
import { measure } from "@/design/backdrop/measure";
import { MATTE } from "@/design/backdrop/plan";
import { base64, pngBytes } from "@/design/backdrop/png";
import { treat } from "@/design/backdrop/treat";
import { treatmentFor } from "@/design/backdrop-store";
import { fixturePhoto, SCENES, scenePixels } from "./backdrop-scenes";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const zlib = node.getBuiltinModule("node:zlib") as { inflateSync(data: Uint8Array): Uint8Array };

describe("a developer's built-in background", () => {
  it("every scene is a picture the app can show and has planned: a PNG, its looks, its band colours", () => {
    for (const name of Object.keys(SCENES)) {
      const photo = fixturePhoto(name);
      expect(photo, name).not.toBeNull();
      if (photo === null) continue;
      expect(photo.uri.startsWith("data:image/png;base64,iVBORw0KGgo"), name).toBe(true);
      // its size is the stored size a person's own picture would have, so a window's limits are worked out as they would be for theirs
      expect([photo.width, photo.height]).toEqual([1290, 2580]);
      expect(photo.surround.startsWith("data:image/png;base64,iVBORw0KGgo"), name).toBe(true);
      const across = fixturePhoto(`${name}-wide`);
      expect(across === null ? null : [across.width, across.height], name).toEqual([2560, 1440]);
      for (const look of ["dark", "light"] as const) {
        expect(treatmentFor(photo, look).dim, `${name} ${look}`).toBeGreaterThanOrEqual(0);
        for (const band of ["top", "middle", "bottom"] as const) expect(photo.colors[look][band], `${name} ${look} ${band}`).toMatch(/^#[0-9A-F]{6}$/);
      }
      // the words read over it in its dark look, on the very pixels the scene is made of
      const px = scenePixels(name, 32);
      expect(px).not.toBeNull();
      if (px !== null) expect(passes(measure(treat(px, photo.dark), MATTE.dark), "dark"), name).toBe(true);
    }
    expect(fixturePhoto("no-such-scene")).toBeNull();
  });

  it("writes a PNG a decoder reads back to the same pixels", () => {
    const px = scenePixels("sunset", 8);
    expect(px).not.toBeNull();
    if (px === null) return;
    const bytes = pngBytes(px);
    expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    // IHDR: 13 bytes of data, the width and the height, 8 bits, RGBA
    expect([...bytes.subarray(8, 16)]).toEqual([0, 0, 0, 13, 73, 72, 68, 82]);
    expect([...bytes.subarray(16, 24)]).toEqual([0, 0, 0, 8, 0, 0, 0, 16]);
    expect([bytes[24], bytes[25]]).toEqual([8, 6]);
    // IDAT: the zlib stream inflates to every row, each led by its filter byte (none)
    const at = 8 + 12 + 13;
    const length = ((bytes[at] ?? 0) << 24) | ((bytes[at + 1] ?? 0) << 16) | ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0);
    expect(String.fromCharCode(...bytes.subarray(at + 4, at + 8))).toBe("IDAT");
    const raw = zlib.inflateSync(bytes.subarray(at + 8, at + 8 + length));
    expect(raw.length).toBe((8 * 4 + 1) * 16);
    for (let y = 0; y < 16; y++) {
      expect(raw[y * 33]).toBe(0);
      for (let x = 0; x < 32; x++) expect(raw[y * 33 + 1 + x]).toBe(Math.round(px.data[y * 32 + x] ?? 0));
    }
  });

  it("base64 pads as it should", () => {
    expect(base64(new Uint8Array([77]))).toBe("TQ==");
    expect(base64(new Uint8Array([77, 97]))).toBe("TWE=");
    expect(base64(new Uint8Array([77, 97, 110]))).toBe("TWFu");
  });
});
