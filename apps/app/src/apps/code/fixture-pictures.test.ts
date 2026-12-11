// The contact sheet of the scripted host is a real PNG of a real size: the render of a big picture in the thread is of one that takes over a hundred and twenty parts.
import { REMOTE_FILE_PART_BYTES } from "@sylo/protocol/client/remote-files";
import { describe, expect, it } from "vitest";

import { contactSheet, createPictureHost } from "./fixture-pictures";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const { inflateSync } = node.getBuiltinModule("node:zlib") as { inflateSync(data: Uint8Array): Uint8Array };

describe("the scripted host's contact sheet", () => {
  it("is a PNG a decoder reads whole, of more parts than a host's minute allows calls", () => {
    const png = contactSheet();
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(png.buffer, png.byteOffset);
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([1000, 600]);
    const idatLength = view.getUint32(33);
    const raw = inflateSync(png.subarray(41, 41 + idatLength));
    expect(raw.length).toBe((1000 * 3 + 1) * 600);
    expect(Math.ceil(png.length / REMOTE_FILE_PART_BYTES)).toBeGreaterThan(120);
  });

  it("is served as line 50's fifth picture, in parts", () => {
    const host = createPictureHost();
    const first = host(50, 5, 1);
    expect(first).toMatchObject({ ok: true, name: "picture-5.png", part: 1 });
    expect(first.ok && first.parts).toBeGreaterThan(120);
  });
});
