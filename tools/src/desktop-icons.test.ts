import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The desktop app's icons (apps/desktop/src-tauri/icons, drawn by tools/make-logo.py from the brand mark) in the formats their platforms read: the
// window's 256 px PNG, the Windows executable's .ico of seven sizes, and the Mac's .icns with every size up to 1024 px, for the app itself and for
// the staging and dev channels, whose copies carry their channel's band.
const ICONS = fileURLToPath(new URL("../../apps/desktop/src-tauri/icons/", import.meta.url));
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
// An .icns chunk's type for 16, 32, 128, 256, 512 and 1024 px, as iconutil writes them.
const ICNS_CHUNKS = ["ic04", "ic05", "ic07", "ic08", "ic09", "ic10"];

function pngSize(bytes: Buffer): [number, number] {
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

function icoSizes(bytes: Buffer): number[] {
  expect(bytes.readUInt16LE(0)).toBe(0);
  expect(bytes.readUInt16LE(2)).toBe(1);
  return Array.from({ length: bytes.readUInt16LE(4) }, (_, index) => bytes[6 + index * 16] || 256);
}

function icnsChunks(bytes: Buffer): string[] {
  expect(bytes.toString("ascii", 0, 4)).toBe("icns");
  expect(bytes.readUInt32BE(4)).toBe(bytes.length);
  const types: string[] = [];
  for (let at = 8; at < bytes.length; at += bytes.readUInt32BE(at + 4)) {
    types.push(bytes.toString("ascii", at, at + 4));
  }
  return types;
}

describe.each(["", "staging/", "dev/"])("the desktop icons in %s", (folder) => {
  const read = (name: string) => readFileSync(join(ICONS, folder, name));

  it("hold the window's 256 px PNG", () => {
    expect(pngSize(read("icon.png"))).toEqual([256, 256]);
  });

  it("hold the Windows icon's seven sizes", () => {
    expect(icoSizes(read("icon.ico"))).toEqual(ICO_SIZES);
  });

  it("hold the Mac icon at every size up to 1024 px", () => {
    expect(icnsChunks(read("icon.icns"))).toEqual(expect.arrayContaining(ICNS_CHUNKS));
  });
});

describe("the desktop icons", () => {
  // Installed side by side, the builds are told apart on the dock and the taskbar by their icons, not only by their names.
  it("differ from the app's own in the staging and dev channels, and from each other", () => {
    for (const name of ["icon.png", "icon.ico", "icon.icns"]) {
      const [app, staging, dev] = [readFileSync(join(ICONS, name)), readFileSync(join(ICONS, "staging", name)), readFileSync(join(ICONS, "dev", name))];
      expect(staging.equals(app), `staging/${name}`).toBe(false);
      expect(dev.equals(app), `dev/${name}`).toBe(false);
      expect(dev.equals(staging), `dev/${name}`).toBe(false);
    }
  });
});
