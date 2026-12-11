// Nothing under features/library writes a file but the thumbnail maker, which deletes what it saves (thumb/media.ts, tested in thumb/media-files.test.ts): a new
// writer of Drive content would leave plaintext on the device.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = fileURLToPath(new URL("../../apps/app/src/features/library/", import.meta.url));
const WRITES = /\b(?:saveAsync|writeAsStringAsync|writeAsync|writeFile\w*|createWriteStream|copyAsync|moveAsync)\b|\)\.write\(|\bFile\.\w*create\w*\(/u;
const ALLOWED = new Set(["thumb/media.ts"]);

function sources(dir: string, base = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const rel = base === "" ? entry.name : `${base}/${entry.name}`;
    if (entry.isDirectory()) {
      return sources(join(dir, entry.name), rel);
    }
    return /\.tsx?$/u.test(entry.name) && !/\.test\.|\.testing\./u.test(entry.name) ? [rel] : [];
  });
}

describe("files written under features/library", () => {
  it("are none but the thumbnail maker's, which deletes them", () => {
    const writers = sources(HERE).filter((file) => WRITES.test(readFileSync(join(HERE, file), "utf8")));
    expect(writers.filter((file) => !ALLOWED.has(file))).toEqual([]);
    expect(writers).toContain("thumb/media.ts");
  });
});
