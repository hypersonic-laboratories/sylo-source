// `blob-check` as run, over a folder (`BLOB_DIR`): what it checks of the folder before the round trip, what it says when the folder isn't there or
// isn't taken, and when no place for blobs is set at all. The bucket's round trip is checked against a stand-in in `s3.test.ts`.
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blobCheckTool } from "./blob-check.ts";

const BUCKET_VARIABLES = ["BLOB_ENDPOINT", "BLOB_BUCKET", "BLOB_REGION", "BLOB_ACCESS_KEY_ID", "BLOB_SECRET_ACCESS_KEY"];

/** Every file under a folder, by its path from it. */
function filesUnder(folder: string, prefix = ""): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(folder, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
  );
}

async function run(): Promise<{ readonly code: number; readonly lines: string[] }> {
  const lines: string[] = [];
  const code = await blobCheckTool({ write: (line) => lines.push(line) });
  return { code, lines };
}

describe("blob-check", () => {
  let parent: string;
  beforeEach(async () => {
    parent = await mkdtemp(join(tmpdir(), "blob-check-"));
    // Empty counts as unset: nothing of the machine's own environment reaches the check.
    for (const name of [...BUCKET_VARIABLES, "BLOB_DIR"]) {
      vi.stubEnv(name, "");
    }
    vi.stubEnv("SYLO_ENV", "local");
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(parent, { recursive: true, force: true, maxRetries: 10 });
  });

  it("checks a folder is there, writable and makes hard links, then makes the round trip through it, and leaves no file behind", async () => {
    const folder = join(parent, "blobs");
    await mkdir(folder);
    vi.stubEnv("BLOB_DIR", folder);
    expect(await run()).toEqual({
      code: 0,
      lines: [
        "blobs: a folder, BLOB_DIR",
        "folder: ok",
        "writable: ok",
        "hard link: ok",
        "put: ok",
        "get: ok",
        "get by range: ok",
        "delete: ok",
        "gone: ok",
        "list: ok",
      ],
    });
    expect(filesUnder(folder)).toEqual([]);
  });

  it("says a folder that isn't there, without its path, and checks nothing more", async () => {
    vi.stubEnv("BLOB_DIR", join(parent, "missing"));
    const { code, lines } = await run();
    expect([code, lines]).toEqual([1, ["blobs: a folder, BLOB_DIR", "folder: failed, not a folder this process can reach"]]);
    expect(lines.join("\n")).not.toContain(parent);
  });

  it("refuses a folder where the deployment keeps its bucket, or beside a bucket variable, naming the variables alone", async () => {
    vi.stubEnv("BLOB_DIR", join(parent, "blobs"));
    vi.stubEnv("SYLO_ENV", "staging");
    expect(await run()).toEqual({ code: 1, lines: ["config.invalid: BLOB_DIR"] });
    vi.stubEnv("SYLO_ENV", "local");
    vi.stubEnv("BLOB_BUCKET", "sylo-blobs");
    expect(await run()).toEqual({ code: 1, lines: ["config.invalid: BLOB_DIR, BLOB_BUCKET"] });
  });

  it("says plainly when no place for blobs is set", async () => {
    expect(await run()).toEqual({ code: 1, lines: ["blobs: off, neither the bucket's BLOB_* variables nor BLOB_DIR is set"] });
  });
});
