// `pnpm --filter @sylo/api blob-check`, or `node apps/api/dist/blob-check.js` in the backend's own container: checks the blob bucket its
// `BLOB_*` variables name, with the backend's own client. An object of random bytes is written with its SHA-256, read back whole and by
// range, deleted, then found gone. Each step prints one content-free line: what it did, and a failure's HTTP status. Nothing it prints holds
// a credential, a name or a byte of the object.
import { createHash, randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { type BlobStore, bucketStore } from "./blob-store.ts";
import { ConfigError, loadProcessBucketConfig } from "./config.ts";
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

function failure(error: unknown): string {
  return error instanceof BucketError ? `failed, the bucket answered ${error.status || "nothing"}` : "failed";
}

/** The round trip, step by step; true when every step did what it should. */
export async function checkBlobs(store: BlobStore, out: CheckOutput): Promise<boolean> {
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
  ];
  for (const [step, run] of steps) {
    const passed = await run().then(
      (done) => (done ? "ok" : "failed, not what was stored"),
      (error: unknown) => failure(error),
    );
    out.write(`${step}: ${passed}`);
    if (passed !== "ok") {
      return false;
    }
  }
  return true;
}

/** The tool as run: its exit code. */
export async function blobCheckTool(out: CheckOutput): Promise<number> {
  try {
    const config = loadProcessBucketConfig();
    if (config === undefined) {
      out.write("blobs: off, no BLOB_* variable is set");
      return 1;
    }
    return (await checkBlobs(bucketStore(bucket(config)), out)) ? 0 : 1;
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
