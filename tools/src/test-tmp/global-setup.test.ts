import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { setup } from "./global-setup.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const MARK = "SYLO_TEST_TMP_RUN";

// Every test file under `dir`, without the dependency and build folders.
function testFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith(".")) {
      continue;
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...testFiles(path));
    } else if (/\.test\.(?:ts|tsx|mjs)$/.test(entry.name)) {
      found.push(path);
    }
  }
  return found;
}

// The project folders the root config lists.
function projects(): string[] {
  const text = readFileSync(join(root, "vitest.config.ts"), "utf8");
  return [...text.matchAll(/^\s*"([^"]+)",?$/gm)].map((match) => match[1] as string).filter((path) => existsSync(join(root, path, "vitest.config.ts")));
}

describe("test temporary folder", () => {
  it("is one folder per run, which the teardown removes with everything a test left in it", async () => {
    const saved = process.env[MARK];
    delete process.env[MARK];
    const before = process.env.TMPDIR;
    const teardown = await setup();
    try {
      const run = process.env.TMPDIR as string;
      expect(run).not.toBe(before);
      expect(tmpdir()).toBe(run);
      expect(process.env[MARK]).toBe(run);
      const leftover = mkdtempSync(join(tmpdir(), "leftover-"));
      writeFileSync(join(leftover, "big.bin"), "x");
      expect(statSync(leftover).isDirectory()).toBe(true);
      await teardown();
      expect(existsSync(run)).toBe(false);
      expect(existsSync(leftover)).toBe(false);
      expect(process.env.TMPDIR).toBe(before);
      expect(process.env[MARK]).toBeUndefined();
    } finally {
      await teardown();
      if (saved !== undefined) {
        process.env[MARK] = saved;
      }
    }
  });

  it("is shared, not nested, when a second project of the same run asks for it", async () => {
    if (process.env[MARK] === undefined) {
      const first = await setup();
      const second = await setup();
      const run = process.env.TMPDIR as string;
      await second();
      expect(existsSync(run)).toBe(true);
      await first();
      return;
    }
    const run = process.env.TMPDIR;
    const second = await setup();
    expect(process.env.TMPDIR).toBe(run);
    await second();
    expect(process.env.TMPDIR).toBe(run);
  });

  it("is set up by every project whose tests make temporary folders", () => {
    const missing: string[] = [];
    for (const project of projects()) {
      const makes = testFiles(join(root, project)).filter((file) => /\b(?:mkdtemp|mkdtempSync)\b|\btmpdir\(/.test(readFileSync(file, "utf8")));
      if (makes.length === 0) {
        continue;
      }
      const config = readFileSync(join(root, project, "vitest.config.ts"), "utf8");
      if (!config.includes("test-tmp/global-setup.ts")) {
        missing.push(`${project} (${relative(root, makes[0] as string)} makes a temporary folder)`);
      }
    }
    expect(missing, "add `globalSetup` pointing at tools/src/test-tmp/global-setup.ts to these projects' vitest.config.ts").toEqual([]);
  });
});
