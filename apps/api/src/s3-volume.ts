// A volume (packages/protocol/src/volume.ts) in an S3-compatible bucket reached with Signature Version 4 (./s3.ts): Sylo's cloud, Cloudflare R2 in
// the environment's jurisdiction, and the same code for a person's Wasabi, Backblaze B2 or MinIO later (path or virtual-host style, a region of each provider's).
//
// What it sends a store is an object's bytes, their length, their SHA-256 (which the store checks before it keeps them) and the content type
// `application/octet-stream` and one condition, `If-None-Match: *`, which makes a put create-only: no object metadata or tag, no name but the random
// one it is given. What it answers is a typed value:
// each store's refusal becomes one of the volume's failure codes, by status and by the one code its answer names from a fixed set, and the answer's
// text is dropped. Every operation resolves; none throws.
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import {
  type ByteRange,
  type ByteStream,
  done,
  failed,
  hasRoom,
  hexOf,
  isObjectName,
  LIST_PAGE_MAX,
  type ListPage,
  type ObjectInfo,
  rangeIsWrong,
  type Volume,
  type VolumeFailureCode,
  type VolumeId,
  type VolumeResult,
  type VolumeRoom,
  type VolumeSpace,
} from "@sylo/protocol/volume";
import { type Bucket, BucketError, type S3Code } from "./s3.ts";

export interface S3VolumeOptions {
  readonly id: VolumeId;
  /** `cloud` for the account's own place in Sylo's bucket, `s3` for a person's bucket. */
  readonly kind?: "cloud" | "s3";
  readonly bucket: Bucket;
  /** A listing names only the objects under `<prefix>/`: a bucket may hold several volumes, each under its own prefix. */
  readonly prefix?: string;
  /** The room given to this volume and its owner's count of what it holds; without it a put is never refused for room. */
  readonly room?: VolumeRoom;
}

// biome-ignore lint/security/noSecrets: S3 error codes, not secrets.
const DIGEST_CODES: readonly S3Code[] = ["BadDigest", "XAmzContentSHA256Mismatch", "InvalidDigest"];
const FULL_CODES: readonly S3Code[] = ["InsufficientStorage", "XMinioStorageFull", "QuotaExceeded"];
const SLOW_CODES: readonly S3Code[] = ["SlowDown", "Throttling", "RequestLimitExceeded", "TooManyRequests"];
/** How much of a listing's answer is read: a thousand keys of at most 200 characters, with their elements, are well under it. */
const LISTING_BYTES = 4 * 1024 * 1024;

function among(codes: readonly S3Code[], code: S3Code | undefined): boolean {
  return code !== undefined && codes.includes(code);
}

/** What a store's refusal means, by its status and the one known code its answer named. */
function codeFor(status: number, s3Code: S3Code | undefined): VolumeFailureCode {
  // Another conditional put of the name is still under way (409): the name is not known to be taken, for that put may yet fail, and the store asks
  // for the call to be made again. It is a retry's answer, never `exists`.
  if (status === 409 || s3Code === "ConditionalRequestConflict") {
    return "rate_limited";
  }
  // A conditional put that found its name taken.
  if (status === 412 || s3Code === "PreconditionFailed") {
    return "exists";
  }
  if (status === 404) {
    // biome-ignore lint/security/noSecrets: an S3 error code, not a secret.
    return s3Code === "NoSuchBucket" ? "unavailable" : "not_found";
  }
  if (status === 416) {
    return "range";
  }
  if (among(DIGEST_CODES, s3Code)) {
    return "digest_mismatch";
  }
  if (status === 413 || s3Code === "EntityTooLarge") {
    return "too_large";
  }
  if (status === 507 || among(FULL_CODES, s3Code)) {
    return "full";
  }
  return status === 429 || among(SLOW_CODES, s3Code) ? "rate_limited" : "unavailable";
}

/** A store's refusal as the volume's failure: its code, its status, and a retry time only where the store asked to be slowed. */
function failureOf(error: unknown): VolumeResult<never> {
  if (!(error instanceof BucketError)) {
    return failed("unavailable", { status: 0 });
  }
  const code = codeFor(error.status, error.s3Code);
  // A write in flight is over in moments: where the store gave no pace for a retry, one second.
  const retryAfter =
    code === "rate_limited" ? (error.retryAfter ?? (error.status === 409 || error.s3Code === "ConditionalRequestConflict" ? 1 : undefined)) : undefined;
  return failed(code, { status: error.status, ...(retryAfter === undefined ? {} : { retryAfter }) });
}

function missing(result: VolumeResult<unknown>): boolean {
  return !result.ok && result.failure.code === "not_found";
}

/** What a volume learns of its place from a call: reached (even to be refused), answered with errors, or not reached at all. */
function stateAfter(result: VolumeResult<unknown>): VolumeSpace["state"] {
  if (result.ok || result.failure.code !== "unavailable") {
    return "ready";
  }
  return result.failure.status === 0 ? "away" : "failing";
}

/** The bytes of a stream as a Node one that fails, and says so, when they are not exactly `size`: a body the volume gave a length is checked as it passes. */
function measured(body: ByteStream, size: number, wrong: { mismatch: boolean }): Readable {
  const source = Readable.fromWeb(body as never);
  return Readable.from(
    (async function* () {
      try {
        let seen = 0;
        for await (const chunk of source as AsyncIterable<Uint8Array>) {
          seen += chunk.length;
          if (seen > size) {
            wrong.mismatch = true;
            throw new Error("more bytes than their length");
          }
          yield chunk;
        }
        if (seen !== size) {
          wrong.mismatch = true;
          throw new Error("fewer bytes than their length");
        }
      } finally {
        source.destroy();
      }
    })(),
    { objectMode: false },
  );
}

/** A stream of at most `length` bytes of another, for a store that answered a range with the whole object. */
function limited(source: Readable, length: number): Readable {
  let left = length;
  return Readable.from(
    (async function* () {
      for await (const chunk of source as AsyncIterable<Buffer>) {
        if (left <= 0) {
          break;
        }
        yield chunk.length <= left ? chunk : chunk.subarray(0, left);
        left -= chunk.length;
      }
      source.destroy();
    })(),
    { objectMode: false },
  );
}

async function textOf(response: Readable, limit: number): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    length += chunk.length;
    if (length > limit) {
      response.destroy();
      return undefined;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The entries of a ListObjectsV2 answer: each key and size, and whether more follow. Only keys that are object names are kept. */
export function parseListing(xml: string, prefix: string): { readonly objects: ObjectInfo[]; readonly last: string | undefined; readonly truncated: boolean } {
  const objects: ObjectInfo[] = [];
  let last: string | undefined;
  for (const entry of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const inner = String(entry[1]);
    const key = inner.match(/<Key>([^<]*)<\/Key>/)?.[1];
    const size = inner.match(/<Size>(\d{1,16})<\/Size>/)?.[1];
    if (key === undefined) {
      continue;
    }
    last = key;
    if (size !== undefined && key.startsWith(prefix) && isObjectName(key)) {
      objects.push({ name: key, size: Number(size) });
    }
  }
  return { objects, last, truncated: /<IsTruncated>true<\/IsTruncated>/.test(xml) };
}

/** The `Range` header for a range, or none for no range. */
function rangeHeader(range: ByteRange | undefined): Record<string, string> {
  return range === undefined ? {} : { range: `bytes=${range.start}-${range.end === undefined ? "" : range.end - 1}` };
}

/** One page of a listing from the bucket, asking again past a page of keys that are not this volume's. */
async function listPage(bucket: Bucket, prefix: string, after: string | undefined, limit: number): Promise<VolumeResult<ListPage>> {
  let from = after;
  for (;;) {
    const query: Record<string, string> = { "list-type": "2", "max-keys": String(limit) };
    if (prefix !== "") {
      query.prefix = prefix;
    }
    if (from !== undefined) {
      query["start-after"] = from;
    }
    const response = await bucket.send({ method: "GET", query });
    const xml = await textOf(response, LISTING_BYTES);
    if (xml === undefined) {
      return failed("unavailable", { status: response.statusCode ?? 0 });
    }
    const page = parseListing(xml, prefix);
    if (page.objects.length > 0 || !page.truncated || page.last === undefined) {
      return done({ objects: page.objects, more: page.truncated });
    }
    from = page.last;
  }
}

/** An object's bytes as a stream, from the response to a ranged or whole GET. */
function bodyOf(response: IncomingMessage, range: ByteRange | undefined): VolumeResult<ByteStream> {
  if (range !== undefined && range.start > 0 && response.statusCode !== 206) {
    // A store that ignored the range sends the object whole: the part past a start is not what was asked.
    response.destroy();
    return failed("unavailable", { status: response.statusCode ?? 0 });
  }
  // A start of 0 whose end the store ignored sends more than was asked: cut to the end.
  const bytes = range?.end !== undefined && response.statusCode !== 206 ? limited(response, range.end) : response;
  return done(Readable.toWeb(bytes) as unknown as ByteStream);
}

export function s3Volume(options: S3VolumeOptions): Volume {
  const { bucket, room } = options;
  const prefix = options.prefix === undefined ? "" : `${options.prefix}/`;
  // A volume among several in one bucket takes only the names under its own prefix: no call of it reaches another volume's objects.
  const named = (name: string): boolean => isObjectName(name) && name.startsWith(prefix);
  let health: VolumeSpace["state"] = "ready";
  const guarded = async <T>(run: () => Promise<VolumeResult<T>>): Promise<VolumeResult<T>> => {
    const result = await run().catch((error: unknown) => failureOf(error));
    health = stateAfter(result);
    return result;
  };
  const invalid = <T>(): Promise<VolumeResult<T>> => Promise.resolve(failed("invalid_name"));

  return {
    id: options.id,
    kind: options.kind ?? "s3",

    put(name, body, size, sha256) {
      if (!named(name)) {
        return invalid();
      }
      if (!Number.isSafeInteger(size) || size < 0 || sha256.length !== 32) {
        return Promise.resolve(failed("digest_mismatch"));
      }
      const wrong = { mismatch: false };
      return guarded(async () => {
        if (!(await hasRoom(room, size))) {
          return failed("full");
        }
        try {
          // `If-None-Match: *` makes the put create-only, atomically in the store: R2, AWS S3 and MinIO answer 412 to a name that is taken.
          const headers = { "content-type": "application/octet-stream", "if-none-match": "*" };
          const response = await bucket.send({
            method: "PUT",
            name,
            headers,
            body: { stream: measured(body, size, wrong), length: size, sha256: hexOf(sha256) },
          });
          response.resume();
          return done(undefined);
        } catch (error) {
          return wrong.mismatch ? failed("digest_mismatch") : failureOf(error);
        }
      });
    },

    get(name, range) {
      if (!named(name)) {
        return invalid();
      }
      if (range !== undefined && rangeIsWrong(range)) {
        return Promise.resolve(failed("range"));
      }
      return guarded(async () => bodyOf(await bucket.send({ method: "GET", name, headers: rangeHeader(range) }), range));
    },

    head(name) {
      if (!named(name)) {
        return invalid();
      }
      return guarded(async () => {
        const response = await bucket.send({ method: "HEAD", name }).catch((error: unknown) => failureOf(error));
        if (!("headers" in response)) {
          return missing(response) ? done(null) : response;
        }
        response.resume();
        const size = Number(response.headers["content-length"]);
        return Number.isSafeInteger(size) && size >= 0 ? done({ size }) : failed("unavailable", { status: response.statusCode ?? 0 });
      });
    },

    delete(name) {
      if (!named(name)) {
        return invalid();
      }
      return guarded(async () => {
        const response = await bucket.send({ method: "DELETE", name }).catch((error: unknown) => failureOf(error));
        if (!("headers" in response)) {
          return missing(response) ? done(undefined) : response;
        }
        response.resume();
        return done(undefined);
      });
    },

    list(listing = {}) {
      const { after } = listing;
      if (after !== undefined && !isObjectName(after)) {
        return invalid();
      }
      const limit = Math.min(Math.max(Math.trunc(listing.limit ?? LIST_PAGE_MAX), 1), LIST_PAGE_MAX);
      return guarded(() => listPage(bucket, prefix, after, limit));
    },

    async space() {
      // The place itself is asked, with a one-key listing, so that health is what it is now and not what the last call left it as.
      await guarded(() => listPage(bucket, prefix, undefined, 1));
      if (room === undefined) {
        return { state: health };
      }
      const used = await room.used();
      return { used, capacity: room.capacity, free: Math.max(0, room.capacity - used), state: health };
    },
  };
}
