import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Android draws a symbol (expo-symbols' SymbolView) as text in a box of fixed size. Text scales with the system font size unless told not
// to, so at 2x the glyph outgrew its line box and every icon in the app (tab bar, Close, Settings rows, list tiles) showed as a clipped
// fragment, while the labels beside them rightly scaled. The patch keeps the glyph at its box's size; this holds the patch in place.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

describe("the expo-symbols patch", () => {
  it("is listed with the other patches, for the version the lockfile holds", () => {
    const workspace = read("pnpm-workspace.yaml");
    expect(workspace).toContain("expo-symbols@57.0.3: patches/expo-symbols@57.0.3.patch");
    expect(read("pnpm-lock.yaml")).toMatch(/expo-symbols: 57\.0\.3\(patch_hash=/);
  });

  it("stops the glyph's text from scaling with the font size, in the source and the build the app loads", () => {
    expect(read("patches/expo-symbols@57.0.3.patch")).toContain("allowFontScaling: false");
    expect(read("apps/app/node_modules/expo-symbols/build/SymbolView.js")).toContain("allowFontScaling: false");
    expect(read("apps/app/node_modules/expo-symbols/src/SymbolView.tsx")).toMatch(/allowFontScaling=\{false\}/);
  });
});
