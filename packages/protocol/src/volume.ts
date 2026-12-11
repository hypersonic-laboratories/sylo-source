// Volumes: the places the bytes of Drive live (Drive spec, section 2). A volume holds objects, each a sealed envelope under a name drawn at random,
// and answers for them in the same words wherever they sit: Sylo's cloud bucket (an S3 API with Signature Version 4), a computer's blob folder
// served by workerd as a disk, a person's own S3-compatible bucket, and later another cloud drive. Callers above a volume (the blob routes of
// the backend, the home's blob store, a move between places, a scrub) never name a provider.
//
// What a volume is given is bytes that are already ciphertext, a name, a length and the SHA-256 of the bytes: no key of any scope, no folder,
// no file name, no type, no time, and no object metadata (an S3 object's headers and tags carry nothing but its length, digest and content
// type `application/octet-stream`). What it answers is a typed value, never a thrown error: every operation resolves, so the caller handles each
// failure by its code, and a failure holds no object name, host, key or response body.

import { encodeBase64url } from "./base64url.ts";
import { drawId, type RandomBytes } from "./ids.ts";

/** What a reader of a byte stream does: the standard `ReadableStreamDefaultReader<Uint8Array>`, named by the part of it a volume's callers use. */
export interface ByteReader {
  read(): Promise<{ readonly done: false; readonly value: Uint8Array } | { readonly done: true; readonly value?: Uint8Array | undefined }>;
  cancel(reason?: unknown): Promise<void>;
}

/**
 * The bytes of an object, in and out of a volume: the web platform's `ReadableStream<Uint8Array>`, which every runtime a volume runs in has (Node,
 * workerd, a browser), typed here by the part of it a volume's callers use so this package needs no DOM or Node types. Any `ReadableStream<Uint8Array>` is one;
 * a caller that needs the whole standard type (a `Response` body) casts back.
 */
export interface ByteStream {
  getReader(): ByteReader;
  cancel(reason?: unknown): Promise<void>;
}

// The platform's constructor, which is there at run time wherever this module runs; the package's types name no global of any runtime.
declare const ReadableStream: new (source: {
  start?: (controller: { enqueue(chunk: Uint8Array): void; close(): void; error(reason?: unknown): void }) => void;
  pull?: (controller: { enqueue(chunk: Uint8Array): void; close(): void; error(reason?: unknown): void }) => void | Promise<void>;
}) => ByteStream;

/** A volume's id: for the account's own place in Sylo's cloud, `cloud`; otherwise 16 random bytes in base64url. */
export type VolumeId = string;

/** The account's default place, Sylo's cloud bucket. */
export const CLOUD_VOLUME: VolumeId = "cloud";

/** `cloud`: Sylo's own bucket. `disk`: a folder on a computer. `s3`: a person's S3-compatible bucket. `drive`: another cloud drive's file API. */
export type VolumeKind = "cloud" | "disk" | "s3" | "drive";

/**
 * An object's name: one to `OBJECT_NAME_SEGMENTS` `/`-separated segments of base64url characters, each at least one, 200 characters in all, no dot,
 * so no name leaves the folder or the bucket it is under, and every name a volume takes is one its `list` walks to. Names are drawn at random
 * (`newObjectName`), never made of a file's name, path, digest or time.
 */
export type ObjectName = string;

/** The most segments a name has: a real name has two (`<volume prefix>/<id>`, or `<two characters>/<id>` in a computer's folder). */
export const OBJECT_NAME_SEGMENTS = 4;
export const OBJECT_NAME = /^[A-Za-z0-9_-]{1,200}(?:\/[A-Za-z0-9_-]{1,200}){0,3}$/;
const OBJECT_NAME_LENGTH = 200;

/** Whether a text is an object's name. */
export function isObjectName(text: string): boolean {
  return text.length <= OBJECT_NAME_LENGTH && OBJECT_NAME.test(text);
}

/** A new object's name under a volume's prefix: the prefix, a slash and an id of 22 random characters, `<volume prefix>/<22 base64url>`. */
export function newObjectName(prefix: string, random: RandomBytes): ObjectName {
  const name = `${prefix}/${drawId(random)}`;
  if (!isObjectName(name)) {
    throw new Error("not a prefix an object's name can start with");
  }
  return name;
}

/** A volume id for a new place: 16 random bytes in base64url (never `cloud`). */
export function newVolumeId(random: RandomBytes): VolumeId {
  return encodeBase64url(random(16));
}

/** The bytes of an object from `start` up to, not including, `end`; with no `end`, to the object's last byte. An `end` past the last byte is its end. */
export interface ByteRange {
  readonly start: number;
  readonly end?: number;
}

/** Whether a range is not one: a start or an end that is not a whole number, a start below zero, or an end not past the start. */
export function rangeIsWrong(range: ByteRange): boolean {
  return !Number.isSafeInteger(range.start) || range.start < 0 || (range.end !== undefined && !(Number.isSafeInteger(range.end) && range.end > range.start));
}

/**
 * Why a call did not do what it was asked. Content-free: a code and, for a provider's HTTP answer, its status.
 *
 * - `not_found`: no object of that name (`get`; `head` and `delete` answer a missing object as success).
 * - `invalid_name`: not an object's name (or, for a volume that is one of several in a bucket, one that is not under its prefix).
 * - `exists`: `put` found an object of that name already and kept it: a name is written once.
 * - `range`: the range starts at or past the object's end (any range of an empty object), ends before it starts, or is not whole numbers.
 * - `digest_mismatch`: the bytes given were not as many as the length, or their SHA-256 was not the digest; nothing was stored.
 * - `too_large`: the object is past what the volume takes in one piece.
 * - `full`: the volume has no room for it (the room given to it, or the provider's own refusal).
 * - `rate_limited`: slow down; `retryAfter` is in seconds when the provider said.
 * - `unavailable`: the place is away, out of reach, refused the credential, or failed: try again later.
 */
export type VolumeFailureCode = "not_found" | "invalid_name" | "exists" | "range" | "digest_mismatch" | "too_large" | "full" | "rate_limited" | "unavailable";

export interface VolumeFailure {
  readonly code: VolumeFailureCode;
  /** Seconds until a call may be retried, for `rate_limited` when the provider said. */
  readonly retryAfter?: number;
  /** The provider's HTTP status, 0 for none answered: for logs and the caller's own mapping, never shown. */
  readonly status?: number;
}

export type VolumeResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: VolumeFailure };

export function done<T>(value: T): VolumeResult<T> {
  return { ok: true, value };
}

export function failed<T = never>(code: VolumeFailureCode, extra: { readonly retryAfter?: number; readonly status?: number } = {}): VolumeResult<T> {
  const { retryAfter, status } = extra;
  return {
    ok: false,
    failure: { code, ...(retryAfter === undefined ? {} : { retryAfter }), ...(status === undefined ? {} : { status }) },
  };
}

/** An object as `list` names it. */
export interface ObjectInfo {
  readonly name: ObjectName;
  readonly size: number;
}

/** A page of a listing: names in ascending order, and whether more follow the last. */
export interface ListPage {
  readonly objects: readonly ObjectInfo[];
  readonly more: boolean;
}

/** The most `list` answers in one page. */
export const LIST_PAGE_MAX = 1000;

/**
 * How much room a place has, as its owner counts it. `capacity` is what the person gave it, and `used` the owner's own count of the envelopes on
 * it (the backend's quota count for Sylo's cloud, the runtime's for a place on a computer); a volume whose owner keeps no count leaves them out.
 * `state` is `ready`; `away` for a place that answers nothing (an unplugged disk, an unreachable bucket); `failing` for one that answers with errors.
 */
export interface VolumeSpace {
  readonly used?: number;
  readonly capacity?: number;
  readonly free?: number;
  readonly state: "ready" | "away" | "failing";
}

/** How a volume learns the room it has: set when the person gave a limit, and counted by the volume's owner. */
export interface VolumeRoom {
  readonly capacity: number;
  readonly used: () => number | Promise<number>;
}

export interface Volume {
  readonly id: VolumeId;
  readonly kind: VolumeKind;
  /**
   * Stores `size` bytes of `body` under `name`, checking them against `sha256` (32 bytes). Create-only: a name is written once, and a put of a name
   * that is taken, with the same bytes or other ones, is `exists` and leaves what is there as it was; of two puts of one name at once, one is
   * stored and the other is `exists`. A caller that retries a put whose answer it never heard and gets `exists` reads the object (or its `head`) to
   * know its first try was kept; the same holds for a put answered `unavailable` after its time ran out, for a write already sent to the place may still land.
   * Bytes that fail the length or digest store nothing (`digest_mismatch`), and neither does a body that fails part way.
   */
  put(name: ObjectName, body: ByteStream, size: number, sha256: Uint8Array): Promise<VolumeResult<void>>;
  /** The bytes of an object, or of a range of them: a stream the caller reads to its end or cancels. */
  get(name: ObjectName, range?: ByteRange): Promise<VolumeResult<ByteStream>>;
  /** An object's size, or null for none of that name. */
  head(name: ObjectName): Promise<VolumeResult<{ readonly size: number } | null>>;
  /** Removes an object; one that is not there is removed already. */
  delete(name: ObjectName): Promise<VolumeResult<void>>;
  /**
   * The volume's objects in ascending order of name (bytewise), `after` the given name, at most `limit` (`LIST_PAGE_MAX` by default): for a scrub or
   * a repair, which pass the last name of a page to get the next. The catalog, never this, says what an object is.
   */
  list(options?: { readonly after?: ObjectName; readonly limit?: number }): Promise<VolumeResult<ListPage>>;
  space(): Promise<VolumeSpace>;
}

/** Every object of a volume in order, a page at a time: yields each, and returns the failure that ended it early, if one did. */
export async function* scan(volume: Volume, after?: ObjectName): AsyncGenerator<ObjectInfo, VolumeFailure | undefined> {
  let from = after;
  for (;;) {
    const page = await volume.list(from === undefined ? { limit: LIST_PAGE_MAX } : { after: from, limit: LIST_PAGE_MAX });
    if (!page.ok) {
      return page.failure;
    }
    yield* page.value.objects;
    const last = page.value.objects.at(-1);
    if (!page.value.more || last === undefined) {
      return undefined;
    }
    from = last.name;
  }
}

/** The words Drive's callers hear (Drive spec, section 5.3): what an app, a command or a client is told of a volume's failure. */
export type DriveCode = "drive_full" | "too_large" | "not_found" | "rate_limited" | "unavailable";

/**
 * The Drive code for a volume's failure. A name or range the caller made wrong, and bytes that failed their digest, are an `unavailable` place to
 * the person: nothing they can mend, and the item is not shown as gone.
 */
export function driveCode(failure: VolumeFailure): DriveCode {
  switch (failure.code) {
    case "full":
      return "drive_full";
    case "too_large":
    case "not_found":
    case "rate_limited":
      return failure.code;
    default:
      return "unavailable";
  }
}

/** The room a volume has left for `size` more bytes: whether its owner's count and limit allow them. Without a count there is no limit here. */
export async function hasRoom(room: VolumeRoom | undefined, size: number): Promise<boolean> {
  return room === undefined || (await room.used()) + size <= room.capacity;
}

/** The SHA-256 a put names, as 64 hex characters for a signed header. */
export function hexOf(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A stream's bytes, read whole (for objects a caller holds in memory anyway, up to its own limit), or undefined when it fails or passes `limit`. */
export async function readAll(stream: ByteStream, limit = Number.MAX_SAFE_INTEGER): Promise<Uint8Array | undefined> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = stream.getReader();
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
      length += next.value.length;
      if (length > limit) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      chunks.push(next.value);
    }
  } catch {
    return undefined;
  }
  if (chunks.length === 1 && chunks[0] !== undefined) {
    return chunks[0];
  }
  const all = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}

/** A one-chunk stream over bytes held in memory. */
export function streamOf(bytes: Uint8Array): ByteStream {
  return new ReadableStream({
    start(controller) {
      if (bytes.length > 0) {
        controller.enqueue(bytes);
      }
      controller.close();
    },
  });
}
