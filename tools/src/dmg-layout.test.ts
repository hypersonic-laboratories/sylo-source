import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

// The Mac DMG's install window (tools/ci/rust.sh `desktop dmg`): its .DS_Store is written by `rust_checks.py dmg-layout` and checked, on the
// mounted DMG, by `rust_checks.py dmg`. Here a folder stands for the mount; Finder's own reading of it is for a person to see.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CHECKS = join(ROOT, "tools/ci/rust_checks.py");
const PICTURE = join(ROOT, "apps/desktop/src-tauri/macos/dmg/background.png");
const NAME = "Sylo Staging";
/** A 1 x 1 PNG with no pHYs chunk. */
function tinyPng(): Buffer {
  const chunk = (kind: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(kind, "latin1"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.from([0, 255, 255, 255]))), chunk("IEND", Buffer.alloc(0))]);
}

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "dmg-layout-"));
  made.push(dir);
  return dir;
}

function checks(...args: string[]): { status: number | null; output: string } {
  const result = spawnSync("python3", ["-I", CHECKS, ...args], { encoding: "utf8" });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

/** What `desktop dmg` makes the DMG from: the app, the link, the hidden folder of the picture, and the layout written for `volume`. */
function stage(volume = NAME, picture: Buffer | null = null): string {
  const dir = folder();
  mkdirSync(join(dir, `${NAME}.app/Contents`), { recursive: true });
  writeFileSync(join(dir, `${NAME}.app/Contents/Info.plist`), "<plist/>");
  symlinkSync("/Applications", join(dir, "Applications"));
  mkdirSync(join(dir, ".background"));
  if (picture === null) {
    copyFileSync(PICTURE, join(dir, ".background/background.png"));
  } else {
    writeFileSync(join(dir, ".background/background.png"), picture);
  }
  expect(checks("dmg-layout", dir, volume, NAME).status).toBe(0);
  return dir;
}

describe("the Mac DMG's install window", () => {
  it("is made, and a mount of it passes the DMG's check", () => {
    const dir = stage();
    const result = checks("dmg", dir, NAME, NAME);
    expect(result.output).toContain("in a window of 660 x 400");
    expect(result.status).toBe(0);
  });

  it("is written the same each time, one page of the buddy format", () => {
    const first = readFileSync(join(stage(), ".DS_Store"));
    const second = readFileSync(join(stage(), ".DS_Store"));
    expect(first.equals(second)).toBe(true);
    expect(first.subarray(4, 8).toString()).toBe("Bud1");
    expect(first.length).toBe(0x4004);
  });

  it("refuses a picture that isn't 2x of the window at 144 dpi", () => {
    const dir = folder();
    mkdirSync(join(dir, ".background"));
    writeFileSync(join(dir, ".background/background.png"), tinyPng());
    const result = checks("dmg-layout", dir, NAME, NAME);
    expect(result.status).not.toBe(0);
    expect(result.output).toMatch(/1 x 1 at None/);
  });

  it("refuses a DMG with anything else in sight, a missing hidden file, or a layout for another volume", () => {
    const extra = stage();
    writeFileSync(join(extra, "README.txt"), "x");
    expect(checks("dmg", extra, NAME, NAME).status).toBe(1);

    const bare = stage();
    rmSync(join(bare, ".DS_Store"));
    expect(checks("dmg", bare, NAME, NAME).output).toContain("the DMG hides .background");

    const other = stage("Sylo");
    expect(checks("dmg", other, NAME, NAME).output).toContain("alias doesn't name the volume");
  });

  it("refuses a .DS_Store that isn't a file", () => {
    const dir = stage();
    rmSync(join(dir, ".DS_Store"));
    mkdirSync(join(dir, ".DS_Store"));
    expect(checks("dmg", dir, NAME, NAME).output).toContain(".DS_Store isn't a file");
  });

  it("refuses a link that isn't to /Applications", () => {
    const dir = stage();
    rmSync(join(dir, "Applications"));
    symlinkSync("/tmp", join(dir, "Applications"));
    expect(checks("dmg", dir, NAME, NAME).output).toContain("isn't a link to /Applications");
  });
});
