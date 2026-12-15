import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { folder, isEmptyFile, secureOwned, writeOwned } from "./files.ts";
import type { User } from "./layout.ts";

// Windows keeps no POSIX modes or owners for a test to read back, and the image only ever runs on Linux.
const POSIX = process.platform !== "win32";
const ME: User = { name: "me", uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const mode = (path: string): number => statSync(path).mode & 0o777;

describe.skipIf(!POSIX)("the volume's files on a real file system", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sylo-files-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes a key file whole, readable by its owner alone, with no half-written file left beside it", () => {
    const path = join(dir, "backend.env");
    writeOwned(path, "SESSION_TOKEN_KEY='k'\n", ME);
    expect(readFileSync(path, "utf8")).toBe("SESSION_TOKEN_KEY='k'\n");
    expect(mode(path)).toBe(0o600);
    expect(statSync(path).uid).toBe(ME.uid);
    expect(existsSync(`${path}.new`)).toBe(false);
  });

  it("replaces a kept file in one rename, and gives a file another mode when asked", () => {
    const path = join(dir, "Caddyfile");
    writeOwned(path, "first", ME);
    writeOwned(path, "second", ME, 0o640);
    expect(readFileSync(path, "utf8")).toBe("second");
    expect(mode(path)).toBe(0o640);
  });

  it("gives a kept file its owner-only mode again, as a restored volume may have opened it", () => {
    const path = join(dir, "edge.env");
    writeFileSync(path, "x", { mode: 0o644 });
    secureOwned(path, ME);
    expect(mode(path)).toBe(0o600);
  });

  it("makes a folder with its owner and mode, and sets them again on one that is there", () => {
    const path = join(dir, "keys");
    folder(path, ME, 0o711);
    expect(mode(path)).toBe(0o711);
    folder(path, ME, 0o700);
    expect(mode(path)).toBe(0o700);
  });

  it("tells an empty file", () => {
    const path = join(dir, "empty.env");
    writeFileSync(path, "");
    expect(isEmptyFile(path)).toBe(true);
    writeFileSync(path, "A='1'\n");
    expect(isEmptyFile(path)).toBe(false);
  });
});
