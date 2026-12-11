import { describe, expect, it } from "vitest";

// The Hub's seed is a build asset, not a module compiled into the bundle: `.seed` is an asset extension, so the app reads the file's text when the Hub
// opens and the megabyte stays out of Hermes bytecode. This fails if the reader goes back to requiring a `.json` module or the asset extension is dropped.

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: URL | string, encoding: "utf8"): string;
  existsSync(path: URL): boolean;
};

const seeds = fs.readFileSync(new URL("./seeds.ts", import.meta.url), "utf8");
const metro = fs.readFileSync(new URL("../../../metro.config.js", import.meta.url), "utf8");

describe("the Hub seed ships as an asset", () => {
  it("reads each seed from its own asset file, never a compiled JSON module", () => {
    expect(seeds).toMatch(/require\("\.\/seed\/staging\.seed"\)/u);
    expect(seeds).toMatch(/require\("\.\/seed\/production\.seed"\)/u);
    // a revert to `require("./seed/staging.json") as SeedBundle` compiles the JSON into the bundle
    expect(seeds).not.toMatch(/require\("\.\/seed\/(?:staging|production)\.json"\)/u);
  });

  it("ships the `.seed` extension as an asset, so Metro copies the file beside the bundle", () => {
    expect(metro).toMatch(/assetExts\.push\("seed"\)/u);
  });

  it("carries each environment's seed as that asset file and no longer as JSON", () => {
    expect(fs.existsSync(new URL("./seed/staging.seed", import.meta.url))).toBe(true);
    expect(fs.existsSync(new URL("./seed/production.seed", import.meta.url))).toBe(true);
    expect(fs.existsSync(new URL("./seed/staging.json", import.meta.url))).toBe(false);
    expect(fs.existsSync(new URL("./seed/production.json", import.meta.url))).toBe(false);
  });
});
