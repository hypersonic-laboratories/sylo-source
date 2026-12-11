import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The Feed's topic icon pictures (apps/app/assets/topics) against the registry that names them: every key has a picture of the right size and a
// line in the bundler's map, and no picture is left without a key.
const APP = fileURLToPath(new URL("../../apps/app/", import.meta.url));
const TOPICS = join(APP, "assets/topics");
const MOST_BYTES = 40 * 1024;
const { topicIconParents } = (await import(new URL("../../apps/app/src/ui/topic-icons.ts", import.meta.url).href)) as {
  topicIconParents: Record<string, string>;
};
const keys = Object.keys(topicIconParents);

/** The pixel size and alpha flag from a WebP's header (lossy, lossless or extended). */
function webpInfo(bytes: Buffer): { width: number; height: number; alpha: boolean } {
  expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
  expect(bytes.toString("ascii", 8, 12)).toBe("WEBP");
  const chunk = bytes.toString("ascii", 12, 16);
  if (chunk === "VP8X") {
    return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3), alpha: ((bytes[20] ?? 0) & 0x10) !== 0 };
  }
  if (chunk === "VP8L") {
    const bits = bytes.readUInt32LE(21);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff), alpha: ((bits >> 28) & 1) === 1 };
  }
  return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff, alpha: false };
}

describe("the topic icon pictures", () => {
  it("are there for every key, and only for keys", () => {
    const files = readdirSync(TOPICS);
    expect(files.filter((name) => !name.endsWith(".webp"))).toEqual([]);
    expect(files.map((name) => name.slice(0, -".webp".length)).sort()).toEqual([...keys].sort());
  });

  it("are 256 px square WebP with alpha, light enough to bundle", () => {
    for (const key of keys) {
      const bytes = readFileSync(join(TOPICS, `${key}.webp`));
      expect(bytes.length, key).toBeLessThanOrEqual(MOST_BYTES);
      expect(webpInfo(bytes), key).toEqual({ width: 256, height: 256, alpha: true });
    }
  });

  it("are all registered for the bundler under their own file, in the registry's order", () => {
    const source = readFileSync(join(APP, "src/ui/topic-icon-assets.ts"), "utf8");
    const registered = [...source.matchAll(/^ {2}"?([a-z0-9-]+)"?: require\("@\/assets\/topics\/([a-z0-9-]+)\.webp"\),$/gm)];
    expect(registered.map(([, key, file]) => [key, file])).toEqual(keys.map((key) => [key, key]));
  });
});
