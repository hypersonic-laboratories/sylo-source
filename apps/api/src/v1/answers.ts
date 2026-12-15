import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, type ReadStream, type WriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline, Readable } from "node:stream";
import { API_VERSION, type ApiErrorCode, errorStatuses, VERSION_HEADER } from "@sylo/protocol/api/routes";

// The version this backend serves, which callers read before they send what a minor adds (rule 7): every rule of 1.15, the one storage quota, `get_usage`, pairings, the task notification and sealed notices included.
const SERVED_VERSION = API_VERSION;

/** What a route answers: a JSON body with its status, 200 or a refusal's (rule 8); or, for a blob, its bytes. */
export interface Answer {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
  /** A body of bytes in place of the JSON one: a blob's envelope (rule 50). */
  readonly bytes?: BytesBody;
  /** Headers beside the version's, such as a rate limit's `Retry-After`. */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * What the request's log line adds, and nothing else of the request: a pairing's kind and state (rule 142), how many wraps an answer held (rule 153),
   * or that a device was retired (rule 153).
   */
  readonly log?: { readonly kind: string; readonly state: string } | { readonly wraps: number } | { readonly event: "retire" };
}

/** An answer's bytes: how many, the headers that go with them, and the bytes themselves, opened only once the answer is written. */
export interface BytesBody {
  readonly length: number;
  readonly headers: Readonly<Record<string, string>>;
  open(): Promise<Readable>;
}

export function ok(body: Readonly<Record<string, unknown>>): Answer {
  return { status: 200, body };
}

/** A refusal with its code's status; `detail` only with the codes rule 8 gives one. */
export function refusal(code: ApiErrorCode, detail?: string): Answer {
  return { status: errorStatuses[code], body: detail === undefined ? { error: code } : { error: code, detail } };
}

/** A failure that isn't a refusal (rule 8): the request may be retried. */
export const INTERNAL: Answer = { status: 500, body: { error: "internal" } };
/** What a route answers while this backend doesn't serve it yet, as for a backend that can't serve at all (rule 8). */
export const UNAVAILABLE: Answer = { status: 503, body: { error: "unavailable" } };

/**
 * Writes an answer with the version header every answer carries (rule 7). With `until`, the answer's bytes go out at once but the response
 * ends only when `until` settles: a client that asked to close would otherwise have its connection dropped the moment the answer is out, with
 * its body still arriving, and see a reset instead of the answer.
 */
export function writeAnswer(outgoing: ServerResponse, answer: Answer, until?: Promise<unknown>): void {
  if (answer.bytes !== undefined) {
    writeBytes(outgoing, answer.status, answer.bytes);
    return;
  }
  const body = Buffer.from(JSON.stringify(answer.body));
  outgoing.writeHead(answer.status, {
    "content-type": "application/json",
    "content-length": String(body.length),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    [VERSION_HEADER]: SERVED_VERSION,
    ...answer.headers,
  });
  if (until === undefined) {
    outgoing.end(body);
    return;
  }
  outgoing.write(body);
  until.finally(() => outgoing.end()).catch(() => undefined);
}

// A blob's bytes stream from the bucket as they're sent. Their length is known before, so a failure partway shows as a cut connection, never
// as a shorter blob; and a client that goes away ends the read at once, letting go of the store's socket or open file rather than leaving it to be collected.
function writeBytes(outgoing: ServerResponse, status: number, bytes: BytesBody): void {
  outgoing.writeHead(status, {
    "content-type": "application/octet-stream",
    "content-length": String(bytes.length),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    [VERSION_HEADER]: SERVED_VERSION,
    ...bytes.headers,
  });
  bytes.open().then(
    (stream) => {
      pipeline(stream, outgoing, () => undefined);
    },
    () => outgoing.destroy(),
  );
}

/** Every value of each header, by lowercase name, in the order they came: what a repeat or a missing header is judged on. */
export function headerValues(incoming: IncomingMessage): ReadonlyMap<string, readonly string[]> {
  const values = new Map<string, string[]>();
  const raw = incoming.rawHeaders;
  for (let index = 0; index + 1 < raw.length; index += 2) {
    const name = (raw[index] ?? "").toLowerCase();
    values.set(name, [...(values.get(name) ?? []), raw[index + 1] ?? ""]);
  }
  return values;
}

/** The body's declared length: Content-Length, none (0) for a request with neither it nor Transfer-Encoding, undefined for a chunked one. */
export function declaredLength(incoming: IncomingMessage): number | undefined {
  const declared = incoming.headers["content-length"];
  if (declared !== undefined) {
    return Number(declared);
  }
  return incoming.headers["transfer-encoding"] === undefined ? 0 : undefined;
}

/** How long the backend reads a body to nowhere, at most, before it drops the connection. */
export const DRAIN_CAP_MS = 1_000;

/** A body read to its end: the SHA-256 of its bytes, hashed as they came, and the bytes themselves for a JSON body, or a blob's spooled. */
export interface ReadBody {
  readonly digest: Uint8Array;
  readonly bytes: Uint8Array | undefined;
  readonly spool?: Spool;
}

/**
 * What a body is read for: its bytes and their digest (a JSON body, which is decoded), only the digest (a body no route will use), or the
 * digest and a spool (a blob's bytes, written to a file as they come and never held whole).
 */
export type BodyUse = "bytes" | "digest" | "spool";

/** How many of a spooled body's first bytes are kept in memory: an envelope's header is in its first 4096 (crypto objects spec, rule 33). */
export const SPOOL_HEAD = 4096;

/** A blob's bytes as they came: their length, their first bytes, and all of them read back in order. */
export interface Spool {
  readonly length: number;
  /** The first `SPOOL_HEAD` bytes, or all of them when there are fewer. */
  readonly head: Uint8Array;
  stream(): Readable;
  /** Closes every reader still open, then removes what was written; the request that read the body discards it once answered. Safe to repeat. */
  discard(): Promise<void>;
}

function heldSpool(body: Uint8Array): Spool {
  return { length: body.length, head: body.subarray(0, SPOOL_HEAD), stream: () => Readable.from([Buffer.from(body)]), discard: async () => undefined };
}

/** A body already in memory, as `readBody` would give it. */
export function heldBody(body: Uint8Array, use: BodyUse): ReadBody {
  const digest = new Uint8Array(createHash("sha256").update(body).digest());
  return use === "spool" ? { digest, bytes: undefined, spool: heldSpool(body) } : { digest, bytes: use === "bytes" ? body : undefined };
}

/** Resolves once a stream has closed (and so released its file descriptor), at once when it already has. */
function closedOf(stream: Readable | WriteStream): Promise<void> {
  return stream.closed ? Promise.resolve() : new Promise((resolve) => stream.once("close", () => resolve()));
}

/**
 * A file a blob's bytes are written to as they come, readable only by this process's user, removed once the request is answered. The spool owns
 * the file's whole lifetime: every reader it hands out is tracked, and the file is removed only after the writer and every reader have closed,
 * never while one is still opening it (a stream that has not yet opened its file fails with ENOENT if the file goes first, and with no listener
 * that is an uncaught exception). Each stream's error is handled here; whoever consumes a reader still sees its error through its own read.
 */
function spoolFile() {
  const path = join(tmpdir(), `sylo-upload-${randomUUID()}`);
  const file = createWriteStream(path, { flags: "wx", mode: 0o600 });
  const readers = new Set<ReadStream>();
  let removal: Promise<void> | undefined;
  file.on("error", () => undefined);
  // Closes every stream on the file, waits for each to let go of it, then removes it; once, however many times it is asked.
  const remove = (): Promise<void> => {
    removal ??= (async () => {
      file.destroy();
      const open = [...readers];
      for (const reader of open) {
        reader.destroy();
      }
      await Promise.all([closedOf(file), ...open.map(closedOf)]);
      await unlink(path).catch(() => undefined);
    })();
    return removal;
  };
  return {
    file,
    abort: remove,
    finish: (length: number, head: Uint8Array): Promise<Spool> =>
      new Promise((resolve, reject) => {
        if (file.errored) {
          reject(file.errored);
          return;
        }
        file.once("error", reject);
        file.end(() => {
          if (file.errored) {
            return;
          }
          resolve({
            length,
            head,
            stream: () => {
              if (removal !== undefined) {
                throw new Error("an upload's file was read after it was discarded");
              }
              const reader = createReadStream(path);
              reader.on("error", () => undefined);
              readers.add(reader);
              reader.once("close", () => readers.delete(reader));
              return reader;
            },
            discard: remove,
          });
        });
      }),
  };
}

/**
 * Reads a body whose credentials passed, up to `limit` (rule 10, step 3), hashing each chunk as it comes: keeping the bytes for `"bytes"`,
 * writing them to a file for `"spool"`, and keeping nothing for `"digest"`. It answers `too_large` by its declared length before any byte is
 * read, or as soon as it passes the limit, reading no further; the connection is then closed after a capped drain.
 */
export function readBody(incoming: IncomingMessage, limit: number, use: BodyUse): Promise<ReadBody | "too_large"> {
  const declared = declaredLength(incoming);
  if (declared !== undefined && declared > limit) {
    return Promise.resolve("too_large");
  }
  // Events rather than an async iterator: leaving an iterator early destroys the socket before the refusal can be written.
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const chunks: Buffer[] = [];
    const spool = use === "spool" ? spoolFile() : undefined;
    let length = 0;
    const stop = (): void => {
      incoming.off("data", onData).off("end", onEnd).off("error", onError).pause();
    };
    const onError = (error: unknown): void => {
      stop();
      void spool?.abort();
      reject(error);
    };
    // A file that cannot be written (a full disk) fails the read, rather than leaving the body paused for a drain that never comes.
    spool?.file.once("error", onError);
    const onData = (chunk: Buffer): void => {
      const before = length;
      length += chunk.length;
      if (length > limit) {
        stop();
        void spool?.abort();
        resolve("too_large");
        return;
      }
      hash.update(chunk);
      if (use === "bytes" || (spool !== undefined && before < SPOOL_HEAD)) {
        chunks.push(chunk);
      }
      // The file takes the bytes at its own pace: the body waits while it can't.
      if (spool !== undefined && !spool.file.write(chunk)) {
        incoming.pause();
        spool.file.once("drain", () => incoming.resume());
      }
    };
    const onEnd = (): void => {
      stop();
      incoming.on("error", () => undefined);
      const digest = new Uint8Array(hash.digest());
      if (spool === undefined) {
        resolve({ digest, bytes: use === "bytes" ? new Uint8Array(Buffer.concat(chunks, length)) : undefined });
        return;
      }
      const head = new Uint8Array(Buffer.concat(chunks).subarray(0, SPOOL_HEAD));
      spool.finish(length, head).then(
        (spooled) => resolve({ digest, bytes: undefined, spool: spooled }),
        (error: unknown) => {
          void spool.abort();
          reject(error);
        },
      );
    };
    incoming.on("data", onData).on("end", onEnd).on("error", onError);
  });
}

/**
 * Reads what's left of a body to nowhere, keeping no byte, to tell whether it passes `limit`: `over` once it does, `within` at its end, or
 * `unknown` when the drain's time runs out first. For a refusal that comes before the body's credentials pass, rule 10's step 3 first. It
 * costs bandwidth, never memory, and at most `limit` + 1 bytes or `DRAIN_CAP_MS`.
 */
export function countBody(incoming: IncomingMessage, limit: number): Promise<"over" | "within" | "unknown"> {
  return new Promise((resolve) => {
    let length = 0;
    const finish = (result: "over" | "within" | "unknown"): void => {
      clearTimeout(timer);
      incoming.off("data", onData).off("end", onEnd).off("error", onEnd).pause();
      resolve(result);
    };
    const onData = (chunk: Buffer): void => {
      length += chunk.length;
      if (length > limit) {
        finish("over");
      }
    };
    const onEnd = (): void => finish("within");
    const timer = setTimeout(() => finish("unknown"), DRAIN_CAP_MS);
    incoming.on("data", onData).once("end", onEnd).once("error", onEnd).resume();
  });
}

/**
 * The rest of a body that wasn't read to its end (refused before its credentials passed, or too large), read to nowhere, keeping nothing, for
 * at most `DRAIN_CAP_MS`: settles at its end, or drops the connection when time runs out first. The cap is time, not bytes: a fast client
 * passes any byte cap before it has read the answer, and the drop would lose it.
 */
export function drainRest(incoming: IncomingMessage): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      incoming.socket?.destroy();
      resolve();
    }, DRAIN_CAP_MS);
    const done = (): void => {
      clearTimeout(timer);
      resolve();
    };
    incoming.once("end", done).once("error", done).resume();
  });
}
