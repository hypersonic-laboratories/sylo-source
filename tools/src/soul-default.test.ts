// The default personality your Sylo starts with is written once, in the loop's SOUL.md; the app's sample build keeps a copy of it by hand (a screen with
// no Sylo behind it has none to ask). This holds the copy to the original.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

describe("the default personality", () => {
  it("is the text the app's sample build shows", () => {
    const seed = readFileSync(`${ROOT}packages/loop/prompt/home/SOUL.md`, "utf8").trim();
    const sample = readFileSync(`${ROOT}apps/app/src/features/sylo/customize/soul/sample.ts`, "utf8");
    expect(sample).toContain(seed);
  });
});
