import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readRelease } from "./release.ts";

describe("readRelease", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "sylo-api-release-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reads a commit, and nothing else", async () => {
    const commit = "ab".repeat(20);
    const file = (name: string) => pathToFileURL(join(dir, name));
    await writeFile(join(dir, "commit"), `${commit}\n`);
    await writeFile(join(dir, "empty"), "");
    await writeFile(join(dir, "text"), "not a commit, maybe someone@example.com");
    expect(readRelease(file("commit"))).toBe(commit);
    expect(readRelease(file("empty"))).toBeUndefined();
    expect(readRelease(file("text"))).toBeUndefined();
    expect(readRelease(file("missing"))).toBeUndefined();
  });
});
