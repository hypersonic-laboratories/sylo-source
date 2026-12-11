import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Expo Router makes every file under src/app a route, so a .test.ts left there is bundled into the app; through its vitest import that pulls
// vite's module-runner.js, whose dynamic import Metro cannot transform, and the web export and the Android release bundle both fail. Keep tests out.
const ROUTES = fileURLToPath(new URL("../../apps/app/src/app/", import.meta.url));

function testFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}${entry.name}`;
    if (entry.isDirectory()) {
      found.push(...testFiles(`${path}/`));
    } else if (/\.test\.(ts|tsx)$/.test(entry.name)) {
      found.push(path);
    }
  }
  return found;
}

describe("the app's router directory", () => {
  it("holds no test file: a route the app would bundle as a page", () => {
    expect(testFiles(ROUTES)).toEqual([]);
  });
});
