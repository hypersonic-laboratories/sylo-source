// The names a blob store holds for one owner, which the purge of a deleted account removes: all of them, past one page of a listing, and never one
// of an owner whose id begins like, or sorts beside, this one's. In a bucket (a local S3 stand-in), in a folder and in memory alike.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type BlobStore, bucketStore, diskStore, memoryStore } from "./blob-store.ts";
import { type BucketError, bucket } from "./s3.ts";
import { S3StandIn, STANDIN_BUCKET, STANDIN_KEY } from "./test/s3-standin.ts";

const OWNER = "MMMMMMMMMMMMMMMMMMMMMM";
const numbered = (owner: string, count: number): string[] => Array.from({ length: count }, (_, index) => `${owner}/${String(index).padStart(22, "0")}`);
/** Names around the owner's in every order: other ids, ids that begin with the owner's, one the owner's begins with, and the id with nothing under it. */
const OTHERS = [
  ...numbered("AAAAAAAAAAAAAAAAAAAAAA", 2),
  ...numbered("zzzzzzzzzzzzzzzzzzzzzz", 2),
  ...numbered(`${OWNER}-`, 2),
  ...numbered(`${OWNER}0`, 2),
  ...numbered(`${OWNER}M`, 2),
  ...numbered(OWNER.slice(0, -1), 2),
  `other/${OWNER}/1`,
];

interface Place {
  readonly store: BlobStore;
  add(names: readonly string[]): Promise<void>;
}

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const each of cleanups.splice(0)) {
    await each();
  }
});

async function inBucket(): Promise<Place & { readonly standIn: S3StandIn }> {
  const standIn = new S3StandIn();
  await standIn.start();
  cleanups.push(() => standIn.stop());
  const store = bucketStore(bucket({ endpoint: standIn.endpoint, bucket: STANDIN_BUCKET, region: "auto", ...STANDIN_KEY, style: "path" }));
  return { store, standIn, add: async (names) => names.forEach((name) => void standIn.objects.set(name, Buffer.from("x"))) };
}

async function inFolder(): Promise<Place> {
  const folder = await mkdtemp(join(tmpdir(), "blob-store-"));
  cleanups.push(() => rm(folder, { recursive: true, force: true, maxRetries: 10 }));
  const add = async (names: readonly string[]): Promise<void> => {
    for (const name of names) {
      const path = join(folder, ...name.split("/"));
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "x");
    }
  };
  return { store: diskStore(folder), add };
}

async function inMemory(): Promise<Place> {
  const store = memoryStore();
  return { store, add: async (names) => names.forEach((name) => void store.objects.set(name, new Uint8Array([1]))) };
}

describe.each([
  ["a bucket", inBucket],
  ["a folder", inFolder],
  ["memory", inMemory],
])("the names of an owner in %s", (_place, make) => {
  it("are every one under the owner's id, past one page of a listing, and no other owner's", async () => {
    const { store, add } = await make();
    const own = numbered(OWNER, 1_003);
    await add([...OTHERS, ...own]);
    expect(await store.namesOf(OWNER)).toEqual(own);
  });

  it("are none for an owner with nothing stored, whatever lies beside it, and for no owner at all", async () => {
    const { store, add } = await make();
    await add(OTHERS);
    expect(await store.namesOf(OWNER)).toEqual([]);
    expect(await store.namesOf("").catch(() => [])).toEqual([]);
  });
});

it("a listing the bucket refuses is an error, never an empty one", async () => {
  const { store, standIn } = await inBucket();
  standIn.objects.set(`${OWNER}/1`, Buffer.from("x"));
  await standIn.away();
  await expect(store.namesOf(OWNER)).rejects.toMatchObject({ name: "BucketError" } satisfies Partial<BucketError>);
});
