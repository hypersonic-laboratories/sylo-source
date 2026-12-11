// The web build's icon font is cut to the icons src names (scripts/subset-fonts.py). An icon src names that the cut lacks draws as an empty
// box on the web: run `pnpm --filter @sylo/app subset:fonts` after adding one, and commit the files it writes.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const app = join(import.meta.dirname, "..");
const glyphs: Record<string, number> = JSON.parse(readFileSync(join(app, "assets/fonts/material-symbols-glyphs.json"), "utf8"));
const kept = new Set<string>(Object.keys(glyphs));
const all: Record<string, number> = JSON.parse(readFileSync(join(app, "node_modules/expo-symbols/build/android/symbols.json"), "utf8"));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return sources(path);
    }
    return /\.tsx?$/.test(name) && !name.includes(".test.") ? [path] : [];
  });
}

describe("web font subsets", () => {
  it("keeps every Material icon name src uses", () => {
    const missing: string[] = [];
    for (const file of sources(join(app, "src"))) {
      for (const match of readFileSync(file, "utf8").matchAll(/"([a-z][a-z0-9_]*)"/g)) {
        const name = match[1] ?? "";
        if (name in all && !kept.has(name)) {
          missing.push(`${file.slice(app.length + 1)}: ${name}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("names only icons the font has", () => {
    expect([...kept].filter((name) => !(name in all))).toEqual([]);
  });

  // breaks when the web's symbol view reads the package's table of every icon (~3,700 names, 79 KB in the chunk every page loads) for the few hundred the cut keeps
  it("gives each kept icon its character, which the web's symbol view reads", () => {
    expect(kept.size).toBeGreaterThan(100);
    expect(Object.entries(glyphs).filter(([name, code]) => all[name] !== code)).toEqual([]);
    const view = readFileSync(join(app, "src/stubs/expo-symbols-web.tsx"), "utf8");
    expect(view).toContain("material-symbols-glyphs.json");
    expect(view).not.toContain("expo-symbols/symbols.json");
  });

  it("ships woff2 files, each a fraction of the font it replaces", () => {
    const fonts = join(app, "assets/fonts");
    const woff2 = (file: string) => {
      const bytes = readFileSync(join(fonts, file));
      expect(bytes.subarray(0, 4).toString("latin1")).toBe("wOF2");
      return bytes.length;
    };
    expect(woff2("MaterialSymbols-subset.woff2")).toBeLessThan(120_000);
    for (const weight of ["regular", "medium", "semibold"]) {
      expect(woff2(`inter-${weight}-web.woff2`)).toBeLessThan(120_000);
    }
  });
});
