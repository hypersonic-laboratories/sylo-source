// The phone's position is read in one place (client protocol, change `opening_place`): `expo-location` is imported by the guided start's place.ts and by no other
// file of the app, so the permission, the position and the geocoder are in one file to read, and a coordinate has no other road out.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const APP_SRC = join(ROOT, "apps/app/src");
const SEAM = "apps/app/src/features/chat/onboarding/place.ts";
/** An import, a dynamic import or a require of the module, whichever way it is written. */
const IMPORTS = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["']expo-location(?:\/[^"']*)?["']/u;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : sources(path);
    }
    return /\.(?:ts|tsx|js|jsx|mjs)$/u.test(entry.name) ? [path] : [];
  });
}

describe("expo-location", () => {
  const importers = sources(APP_SRC)
    .filter((file) => IMPORTS.test(readFileSync(file, "utf8")))
    .map((file) => relative(ROOT, file));

  it("is imported by place.ts and by no other file of the app", () => {
    expect(importers).toEqual([SEAM]);
  });

  it("is told apart from a file that only names it in a comment", () => {
    expect(IMPORTS.test('import * as Location from "expo-location";')).toBe(true);
    expect(IMPORTS.test('const Location = await import("expo-location");')).toBe(true);
    expect(IMPORTS.test("// place.ts is the only file that reads expo-location")).toBe(false);
  });
});
