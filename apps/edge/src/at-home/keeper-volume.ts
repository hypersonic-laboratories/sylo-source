// A person's own S3-compatible bucket as a volume (packages/protocol/src/volume.ts), reached through the computer's keeper (the home spec, rule 76). The runtime
// knows a place by its id alone: the keeper holds its address, its bucket and its keys, signs each request there, and answers in the volume's own words. An
// object is named by its blob's id; the keeper makes the bucket's name of it (`sylo/<blob id>`, and nothing else), so no account, scope, size or time is in a name.
//
// Every call has a deadline, and a place that does not answer is `away`. What a failure holds is a code and a status: no address, key or body of the bucket's.
import { ID_TEXT } from "@sylo/protocol/api/routes";
import {
  type ByteRange,
  type ByteStream,
  done,
  failed,
  hexOf,
  rangeIsWrong,
  readAll,
  type Volume,
  type VolumeFailureCode,
  type VolumeId,
  type VolumeResult,
  type VolumeRoom,
  type VolumeSpace,
} from "@sylo/protocol/volume";

/** The part of a Worker's `Fetcher` a keeper volume uses: the keeper's binding, or a stand-in for it. */
export interface KeeperService {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

export interface KeeperVolumeOptions {
  readonly id: VolumeId;
  readonly keeper: KeeperService;
  /** The room the person gave the place and the runtime's count of what it holds. */
  readonly room?: VolumeRoom;
  /** How long a call may take before the place counts as away (a put adds a second per MiB). */
  readonly timeoutMs?: number;
}

/** The keeper's address as the Worker's binding takes it: the host part is ignored. */
const KEEPER = "http://keeper";
const DEFAULT_TIMEOUT_MS = 30_000;
/** The most a blob is, which bounds a range with no end. */
const MAX_BLOB_BYTES = 67_108_864;

/** The volume's code for the keeper's answer to a place call, by status and the `error` it names. */
function codeOf(status: number, error: string): VolumeFailureCode {
  switch (error) {
    case "not_found":
      return "not_found";
    case "exists":
      return "exists";
    case "range":
      return "range";
    case "digest_mismatch":
      return "digest_mismatch";
    case "invalid_name":
      return "invalid_name";
    case "too_large":
      return "too_large";
    case "full":
      return "full";
    case "rate_limited":
    case "busy":
      return "rate_limited";
    default:
      return status === 404 ? "not_found" : "unavailable";
  }
}

/** The bytes of a put, held whole: the size is a size a blob may be, the stream gave exactly that many, and they are the digest named; or the code of the first that is not. */
async function sealed(body: ByteStream, size: number, sha256: Uint8Array): Promise<{ readonly bytes: Uint8Array } | { readonly code: VolumeFailureCode }> {
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_BLOB_BYTES) {
    return { code: "too_large" };
  }
  const bytes = await readAll(body, size);
  if (bytes === undefined || bytes.length !== size || sha256.length !== 32) {
    return { code: "digest_mismatch" };
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  return digest.every((byte, index) => byte === sha256[index]) ? { bytes } : { code: "digest_mismatch" };
}

/** The `range` header of a ranged read (an open end reads at most one blob), or none for a whole read. */
function rangeHeader(range: ByteRange | undefined): Record<string, string> {
  if (range === undefined) {
    return {};
  }
  const last = range.end === undefined ? range.start + MAX_BLOB_BYTES - 1 : range.end - 1;
  return { range: `bytes=${range.start}-${last}` };
}

/** The blob a volume's name stands for: `<first two characters>/<id>`, the form the home's blobs are named in, and nothing else. */
function blobOf(name: string): string | undefined {
  const [folder, id, rest] = name.split("/");
  if (folder === undefined || id === undefined || rest !== undefined || !ID_TEXT.test(id) || id.slice(0, 2) !== folder) {
    return undefined;
  }
  return id;
}

async function errorOf(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { readonly error?: unknown };
    return typeof body.error === "string" ? body.error : "";
  } catch {
    return "";
  }
}

export function keeperVolume(options: KeeperVolumeOptions): Volume {
  const { keeper, room, id } = options;
  const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let health: VolumeSpace["state"] = "ready";
  const target = (blob: string): string => `${KEEPER}/place/${id}/${blob}`;

  /** One call to the keeper within `ms`, and the failure a place that did not answer is. */
  const call = async (ms: number, url: string, init: RequestInit): Promise<Response | undefined> => {
    try {
      return await keeper.fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(ms) });
    } catch {
      return undefined;
    }
  };
  /** The failure of a keeper answer that was not the one wanted; a place that refused, was not set or could not be reached is away. */
  const refused = async <T>(response: Response): Promise<VolumeResult<T>> => {
    const error = await errorOf(response);
    const code = codeOf(response.status, error);
    const away = code === "unavailable";
    if (away) {
      health = "away";
    } else if (code !== "rate_limited") {
      health = "ready";
    }
    return failed<T>(code, { status: response.status });
  };
  const unreached = <T>(): VolumeResult<T> => {
    health = "away";
    return failed<T>("unavailable", { status: 0 });
  };
  const reached = <T>(value: T): VolumeResult<T> => {
    health = "ready";
    return done(value);
  };

  return {
    id,
    kind: "s3",

    async put(name, body, size, sha256) {
      const blob = blobOf(name);
      if (blob === undefined) {
        return failed("invalid_name");
      }
      const held = await sealed(body, size, sha256);
      if ("code" in held) {
        return failed(held.code);
      }
      const bytes = held.bytes;
      if (room !== undefined && (await room.used()) + size > room.capacity) {
        return failed("full");
      }
      const response = await call(timeout + (size / 1_048_576) * 1_000, target(blob), {
        method: "PUT",
        headers: { "x-sylo-sha256": hexOf(sha256) },
        body: new Uint8Array(bytes),
      });
      if (response === undefined) {
        return unreached();
      }
      if (response.status === 201) {
        await response.body?.cancel().catch(() => undefined);
        return reached(undefined);
      }
      return refused(response);
    },

    async get(name, range?: ByteRange) {
      const blob = blobOf(name);
      if (blob === undefined) {
        return failed("invalid_name");
      }
      if (range !== undefined && rangeIsWrong(range)) {
        return failed("range");
      }
      const response = await call(timeout, target(blob), { method: "GET", headers: rangeHeader(range) });
      if (response === undefined) {
        return unreached();
      }
      // A ranged read answers 206; a whole one 200. Anything else was refused, and a 200 for a range is the whole file, which is not what was asked.
      if (response.body !== null && response.status === (range === undefined ? 200 : 206)) {
        return reached(response.body as unknown as ByteStream);
      }
      return refused(response);
    },

    async head(name) {
      const blob = blobOf(name);
      if (blob === undefined) {
        return failed("invalid_name");
      }
      const response = await call(timeout, target(blob), { method: "HEAD" });
      if (response === undefined) {
        return unreached();
      }
      const size = Number(response.headers.get("x-sylo-length"));
      if (response.status === 200 && Number.isSafeInteger(size) && size >= 0) {
        return reached({ size });
      }
      if (response.status === 404) {
        health = "ready";
        return reached(null);
      }
      return refused(response);
    },

    async delete(name) {
      const blob = blobOf(name);
      if (blob === undefined) {
        return failed("invalid_name");
      }
      const response = await call(timeout, target(blob), { method: "DELETE" });
      if (response === undefined) {
        return unreached();
      }
      if (response.status === 204) {
        await response.body?.cancel().catch(() => undefined);
        return reached(undefined);
      }
      return refused(response);
    },

    // A bucket is not walked in this slice: what a scrub would find is kept in the runtime's own rows.
    list() {
      return Promise.resolve(failed("unavailable"));
    },

    async space() {
      if (room === undefined) {
        return { state: health };
      }
      const used = await room.used();
      return { used, capacity: room.capacity, free: Math.max(0, room.capacity - used), state: health };
    },
  };
}
