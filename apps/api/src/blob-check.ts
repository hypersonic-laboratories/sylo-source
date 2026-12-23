// `pnpm --filter @sylo/api blob-check`, or `node apps/api/dist/blob-check.js` in the backend's own container: checks the blob bucket its
// `BLOB_*` variables name, with the backend's own client, or the folder `BLOB_DIR` names: that it is there, writable by this process and on a
// file system that makes hard links, then the same round trip through the folder's store. An object of random bytes is written with its SHA-256,
// read back whole and by range, deleted, then found gone and listed no more. Each step prints one content-free line: what it did, and a failure's HTTP status (for a
// folder's own checks, the system's error code). Nothing it prints holds a credential, a path, a name or a byte of the object.
import { createHash, randomBytes } from "node:crypto";
import { link, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { type BlobStore, bucketStore, diskStore } from "./blob-store.ts";
import { ConfigError, loadProcessBlobPlace } from "./config.ts";
import { isFolder } from "./disk-volume.ts";
import { BucketError, bucket } from "./s3.ts";

/** Where a check's lines go, one at a time. */
export interface CheckOutput {
  write(line: string): void;
}

const SIZE = 100_000;

async function bytesOf(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

function failure(error: unknown, place: string): string {
  return error instanceof BucketError ? `failed, ${place} answered ${error.status || "nothing"}` : "failed";
}

/** The round trip, step by step; true when every step did what it should. `place` is what a failure says answered: the bucket, or the folder. */
export async function checkBlobs(store: BlobStore, out: CheckOutput, place = "the bucket"): Promise<boolean> {
  const name = `blob-check/${randomBytes(16).toString("base64url")}`;
  const bytes = randomBytes(SIZE);
  const steps: [string, () => Promise<boolean>][] = [
    [
      "put",
      async () => {
        await store.put(name, Readable.from([bytes]), SIZE, createHash("sha256").update(bytes).digest());
        return true;
      },
    ],
    ["get", async () => (await bytesOf(await store.get(name, 0))).equals(bytes)],
    ["get by range", async () => (await bytesOf(await store.get(name, 4096, 1000))).equals(bytes.subarray(4096, 5096))],
    [
      "delete",
      async () => {
        await store.delete(name);
        return true;
      },
    ],
    [
      "gone",
      async () => {
        const after = await store.get(name, 0).catch((error: unknown) => error);
        return after instanceof BucketError && after.status === 404;
      },
    ],
    // The purge of a deleted account lists what is left: credentials that can't list fail here first. Last, so that they leave no object behind.
    ["list", async () => !(await store.namesOf("blob-check")).includes(name)],
  ];
  for (const [step, run] of steps) {
    const passed = await run().then(
      (done) => (done ? "ok" : "failed, not what was stored"),
      (error: unknown) => failure(error, place),
    );
    out.write(`${step}: ${passed}`);
    if (passed !== "ok") {
      return false;
    }
  }
  return true;
}

/**
 * What a folder needs before a store can use it, a line each: to be there, to be writable by this process, and to be on a file system that makes
 * hard links (a put links its checked bytes in under their name). The probe's files have a dot in their names, so no listing shows them.
 */
export async function checkFolder(folder: string, out: CheckOutput): Promise<boolean> {
  if (!(await isFolder(folder))) {
    out.write("folder: failed, not a folder this process can reach");
    return false;
  }
  out.write("folder: ok");
  const probe = join(folder, `.blob-check-${randomBytes(8).toString("hex")}`);
  const steps: [string, () => Promise<unknown>][] = [
    ["writable", () => writeFile(probe, "", { flag: "wx", mode: 0o600 })],
    ["hard link", () => link(probe, `${probe}-linked`)],
  ];
  try {
    for (const [step, run] of steps) {
      const passed = await run().then(
        () => "ok",
        (error: unknown) => `failed, ${(error as { code?: unknown } | null)?.code ?? "an error"}`,
      );
      out.write(`${step}: ${passed}`);
      if (passed !== "ok") {
        return false;
      }
    }
    return true;
  } finally {
    await rm(probe, { force: true });
    await rm(`${probe}-linked`, { force: true });
  }
}

/** The tool as run: its exit code. */
export async function blobCheckTool(out: CheckOutput): Promise<number> {
  try {
    const place = loadProcessBlobPlace();
    if (place === undefined) {
      out.write("blobs: off, neither the bucket's BLOB_* variables nor BLOB_DIR is set");
      return 1;
    }
    if ("folder" in place) {
      out.write("blobs: a folder, BLOB_DIR");
      return (await checkFolder(place.folder, out)) && (await checkBlobs(diskStore(place.folder), out, "the folder")) ? 0 : 1;
    }
    return (await checkBlobs(bucketStore(bucket(place.bucket)), out)) ? 0 : 1;
  } catch (error) {
    if (error instanceof ConfigError) {
      out.write(`config.invalid: ${error.variables.join(", ")}`);
      return 1;
    }
    throw error;
  }
}

if (import.meta.main) {
  process.exitCode = await blobCheckTool({ write: (line) => process.stdout.write(`${line}\n`) });
}
