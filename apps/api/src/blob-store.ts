// Where blobs' bytes live (docs/specs/backend-api/v1.md, rules 47 to 52): a volume (packages/protocol/src/volume.ts), here Sylo's bucket, an
// S3-compatible store on Railway, a folder on the backend's own machine for a backend with no S3 server, or memory in tests.
// Each object holds the bytes a blob was first uploaded as, ciphertext the backend can't open, under a name the backend makes; the database
// holds the rest, among it the volume the object is on (`api.blobs.volume`, `cloud` for every blob there is today). A store refuses bytes whose
// SHA-256 isn't the one it is given, so it keeps exactly what the backend checked.
import { createHash, randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { type ByteStream, CLOUD_VOLUME, scan, type Volume, type VolumeFailure, type VolumeId, type VolumeResult } from "@sylo/protocol/volume";
import { diskVolume } from "./disk-volume.ts";
import { type Bucket, BucketError } from "./s3.ts";
import { s3Volume } from "./s3-volume.ts";

export interface BlobStore {
  /** The volume this store keeps its objects on, the value of `api.blobs.volume` for every blob it holds: `cloud` when a store says none. */
  readonly volume?: VolumeId;
  /** Stores `length` bytes from `body` under `name`, checked against their SHA-256. */
  put(name: string, body: Readable, length: number, sha256: Uint8Array): Promise<void>;
  /** The bytes stored under `name`, from byte `start` to the end, or only `length` of them. */
  get(name: string, start: number, length?: number): Promise<Readable>;
  delete(name: string): Promise<void>;
  /** The name of every object stored under `<owner>/`, whether a row names it or not, and of no other owner's. */
  namesOf(owner: string): Promise<string[]>;
}

/** The HTTP status a failure is told as to a caller of the store: the provider's own where it gave one, else what the failure's code stands for. */
function statusOf(failure: VolumeFailure): number {
  if (failure.status !== undefined && failure.status !== 0) {
    return failure.status;
  }
  switch (failure.code) {
    case "not_found":
      return 404;
    case "digest_mismatch":
    case "invalid_name":
      return 400;
    case "exists":
      return 412;
    case "range":
      return 416;
    case "too_large":
      return 413;
    case "full":
      return 507;
    case "rate_limited":
      return 429;
    default:
      return 0;
  }
}

/** How many times an upload is made when the store says another write of the name is still under way. */
const CONFLICT_ATTEMPTS = 3;

/**
 * Stores an upload under a name made for it, `<owner>/<22 random characters>`, and answers the name. A store that answers a write of the name as
 * still under way (the S3 conflict, 409: the name is not known to be taken, for that write may yet fail) is asked again, under a new name and a new
 * read of the upload; the other failures are the caller's, as they were.
 */
export async function putNewObject(
  store: BlobStore,
  owner: string,
  upload: { readonly length: number; stream(): Readable },
  sha256: Uint8Array,
): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    const object = `${owner}/${encodeBase64url(randomBytes(16))}`;
    try {
      await store.put(object, upload.stream(), upload.length, sha256);
      return object;
    } catch (error) {
      if (!(error instanceof BucketError && error.status === 409) || attempt >= CONFLICT_ATTEMPTS) {
        throw error;
      }
    }
  }
}

/** The volume a store keeps its objects on. */
export function volumeOf(store: BlobStore): VolumeId {
  return store.volume ?? CLOUD_VOLUME;
}

function refused(failure: VolumeFailure): BucketError {
  return new BucketError(statusOf(failure), { retryAfter: failure.retryAfter });
}

function value<T>(result: VolumeResult<T>): T {
  if (!result.ok) {
    throw refused(result.failure);
  }
  return result.value;
}

// A volume lists its names in byte order, so an owner's are together, all after the owner's own id: the slash ends the id, so an id that starts
// with this one is never matched.
async function namesUnder(volume: Volume, owner: string): Promise<string[]> {
  const prefix = `${owner}/`;
  const names: string[] = [];
  const objects = scan(volume, owner);
  for (let next = await objects.next(); ; next = await objects.next()) {
    if (next.done === true) {
      if (next.value !== undefined) {
        throw refused(next.value);
      }
      return names;
    }
    const { name } = next.value;
    if (name.startsWith(prefix)) {
      names.push(name);
    } else if (name > prefix) {
      return names;
    }
  }
}

/**
 * The blob store on a volume: each upload with its length and SHA-256, each read whole or by range. A volume's failure is thrown as a
 * `BucketError` with its HTTP status, as the store always did, so no caller of it changes.
 */
export function volumeStore(volume: Volume): BlobStore {
  return {
    volume: volume.id,
    async put(name, body, length, sha256) {
      value(await volume.put(name, Readable.toWeb(body) as unknown as ByteStream, length, sha256));
    },
    async get(name, start, length) {
      const stream = value(await volume.get(name, { start, ...(length === undefined ? {} : { end: start + length }) }));
      return Readable.fromWeb(stream as never);
    },
    async delete(name) {
      value(await volume.delete(name));
    },
    namesOf: (owner) => namesUnder(volume, owner),
  };
}

/**
 * The blob store in a bucket (Cloudflare R2 in the environment's jurisdiction, or any S3-compatible store): each upload sent with its length and its
 * SHA-256 signed, which the store checks, and ranged reads. It is Sylo's own place, the volume `cloud`.
 */
export function bucketStore(bucket: Bucket): BlobStore {
  return volumeStore(s3Volume({ id: CLOUD_VOLUME, kind: "cloud", bucket }));
}

/**
 * The blob store in a folder on the backend's own machine (`BLOB_DIR`), for a backend with no S3 server: each upload checked for its length and SHA-256
 * before it is linked in under its name. It is the account's one place on that deployment, the volume `cloud`, so every row names the same volume.
 */
export function diskStore(folder: string): BlobStore {
  return volumeStore(diskVolume({ id: CLOUD_VOLUME, folder }));
}

/** A store in memory, for tests: it checks what it takes as the bucket does. */
export function memoryStore(): BlobStore & { readonly objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  return {
    volume: CLOUD_VOLUME,
    objects,
    async put(name, body, length, sha256) {
      const chunks: Buffer[] = [];
      for await (const chunk of body) {
        chunks.push(Buffer.from(chunk as Uint8Array));
      }
      const bytes = Buffer.concat(chunks);
      if (bytes.length !== length || !createHash("sha256").update(bytes).digest().equals(sha256)) {
        throw new BucketError(400);
      }
      objects.set(name, new Uint8Array(bytes));
    },
    async get(name, start, length) {
      const bytes = objects.get(name);
      if (bytes === undefined) {
        throw new BucketError(404);
      }
      return Readable.from([Buffer.from(bytes.subarray(start, length === undefined ? undefined : start + length))], { objectMode: false });
    },
    async delete(name) {
      objects.delete(name);
    },
    namesOf: async (owner) => [...objects.keys()].filter((name) => name.startsWith(`${owner}/`)).sort(),
  };
}
