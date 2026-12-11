// A volume (packages/protocol/src/volume.ts) in a folder on the computer, served to this Worker alone by workerd as a writable disk service
// (the home spec, rules 45 to 52): PUT writes a file, GET reads it (a `Range` too, and a folder's entries as JSON), HEAD answers its length, DELETE
// removes it. Every file is an envelope sealed by the person's keys, named by the name it was given; the folder holds nothing else.
//
// Put is create-only, which workerd's PUT is not (it replaces): the volume asks whether the name is there, and writes it, with no other put of that
// name (or of a name that differs from it only in case, which a computer's case-insensitive disk takes for the same file) between the two.
// Those turns are kept per volume, so a folder is written through one volume: whoever writes it takes the one volume of the object that owns the
// folder (the home's `LocalBlobs`, whose `files()` hands the same one to an import), and no other. A symlink anywhere on a name's path is refused, so a link left in the folder leads no call out of it: the path is
// looked at afresh by every call (a symlink planted a moment ago is seen, nothing is remembered between calls), and a get or a head does that at
// the same time as it reads, not before, so a read costs one round trip. What is left is the instant between the look and the write, which only
// a process on the computer that can write the folder can use; no remembered answer widens it.
//
// Every call has a deadline. A disk service that never answers is a place that is away, and the caller is told so at the deadline: `unavailable`.
// Once it has passed no further request is sent. A write already sent (a PUT or a DELETE) is not taken back, though: it may still land, so its
// name's turn is kept until it settles (a dead disk holds only that name), and the next put of the name finds the file there, `exists`. A call
// that is still waiting for a name's turn when its time is up leaves the line and keeps nothing: no body, no closure, no timer.
//
// Windows' workerd can't read a folder: its disk service answers every GET or HEAD of one with 500, as kj opens the folder as a file and is refused. A home
// built for Windows says so (`unlisted`): nothing looks for symlinks there, and a listing answers `unavailable`. Its blob folder holds this person alone.
//
// What it answers is a typed value, as every volume does. A disk service that cannot be reached at all (a folder on a disk that was unplugged,
// a Worker without its binding) is a place that is away: `unavailable` with status 0, and `space` says `away`.
import {
  type ByteRange,
  type ByteStream,
  done,
  failed,
  hasRoom,
  isObjectName,
  LIST_PAGE_MAX,
  type ListPage,
  OBJECT_NAME_SEGMENTS,
  type ObjectInfo,
  rangeIsWrong,
  type Volume,
  type VolumeFailureCode,
  type VolumeId,
  type VolumeResult,
  type VolumeRoom,
  type VolumeSpace,
} from "@sylo/protocol/volume";

/** The part of a Worker's `Fetcher` a disk volume uses: what a binding to the disk service, or a stand-in for one, does. */
export interface DiskService {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

export interface DiskVolumeOptions {
  readonly id: VolumeId;
  readonly disk: DiskService;
  /** The room the person gave this place and the runtime's count of what it holds; without it only the disk limits it. */
  readonly room?: VolumeRoom;
  /** How long a call to the disk service may take before the place counts as away (a put adds a second per MiB, a listing is given ten times it). */
  readonly timeoutMs?: number;
  /** A disk service that can't read a folder: no call looks for symlinks, as none could. */
  readonly unlisted?: true;
}

/** Where the folder's files are reached: the disk service's binding, whose host part workerd ignores. */
const DISK = "http://blobs";
/** How many files of a listing have their length asked at once, and how long a call to the disk service may take by default. */
const SIZES_AT_ONCE = 8;
const DEFAULT_TIMEOUT_MS = 30_000;

interface Entry {
  readonly name: string;
  readonly type: string;
}

/**
 * The limit of one call: its signal aborts the requests under way when the time is up, and no request is sent after it. A write is the exception
 * to the first half: a PUT or a DELETE already sent is never aborted, for the disk may still finish it, and the name's turn is kept until it settles.
 */
interface Deadline {
  readonly signal: AbortSignal;
}

/** Whether the disk answered at all: a `Response`, or the failure of one that did not (or that the call's time ran out before). A write is sent with no signal. */
async function reach(disk: DiskService, deadline: Deadline, path: string, init?: RequestInit): Promise<Response | undefined> {
  if (deadline.signal.aborted) {
    return undefined;
  }
  try {
    const writes = init?.method === "PUT" || init?.method === "DELETE";
    return await disk.fetch(`${DISK}/${path}`, writes ? init : { ...init, signal: deadline.signal });
  } catch {
    return undefined;
  }
}

/** Runs a call within `ms`: when the time is up it is the failure of a place that did not answer, and what it left running sends nothing more. */
async function within<T>(ms: number, call: (deadline: Deadline) => Promise<VolumeResult<T>>): Promise<VolumeResult<T>> {
  const control = new AbortController();
  let expire: () => void = () => undefined;
  const late = new Promise<VolumeResult<T>>((resolve) => {
    expire = () => resolve(failed("unavailable", { status: 0 }));
  });
  const timer = setTimeout(() => {
    control.abort();
    expire();
  }, ms);
  try {
    return await Promise.race([call({ signal: control.signal }), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A stream of the part of another from `start` up to `end`, for a disk service that sent the whole file whatever the range. */
function slice(source: ByteStream, start: number, end: number | undefined): ByteStream {
  let at = 0;
  const cut = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const from = Math.max(start - at, 0);
      const to = end === undefined ? chunk.length : Math.min(end - at, chunk.length);
      at += chunk.length;
      if (from < to) {
        controller.enqueue(chunk.subarray(from, to));
      }
      if (end !== undefined && at >= end) {
        controller.terminate();
      }
    },
  });
  return (source as unknown as ReadableStream<Uint8Array>).pipeThrough(cut) as unknown as ByteStream;
}

async function sameDigest(bytes: Uint8Array, sha256: Uint8Array): Promise<boolean> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  return digest.every((byte, index) => byte === sha256[index]);
}

/** The turns of a volume, one line of waiters per key: a key is in the map while someone holds its turn, and the line is who waits for it. */
export type Turns = Map<string, (() => void)[]>;

/** A turn handed on when its holder is done with it: to the next in line, or, with none waiting, to nobody. Doing it twice does nothing. */
function lease(turns: Turns, key: string): () => void {
  let over = false;
  return () => {
    if (over) {
      return;
    }
    over = true;
    const next = turns.get(key)?.shift();
    if (next === undefined) {
      turns.delete(key);
    } else {
      next();
    }
  };
}

/**
 * The turn of a key, one holder at a time and in order of asking; undefined once `signal` aborts before it comes. A waiter that gives up is taken out
 * of the line altogether and nothing of it stays: the line holds a waiter only while it waits, so a holder that never lets go costs the memory of
 * the waiters still inside their time, and never of one that has left. Whoever gets the turn must hand it back (`release`).
 */
export function takeTurn(turns: Turns, key: string, signal?: AbortSignal): Promise<(() => void) | undefined> {
  if (signal?.aborted) {
    return Promise.resolve(undefined);
  }
  const line = turns.get(key);
  if (line === undefined) {
    turns.set(key, []);
    return Promise.resolve(lease(turns, key));
  }
  return new Promise((resolve) => {
    const grant = (): void => {
      signal?.removeEventListener("abort", leave);
      resolve(lease(turns, key));
    };
    const leave = (): void => {
      const at = line.indexOf(grant);
      if (at >= 0) {
        line.splice(at, 1);
      }
      resolve(undefined);
    };
    line.push(grant);
    signal?.addEventListener("abort", leave, { once: true });
  });
}

/** Runs `run` in the turn of `key`, one at a time per key in order of asking, and hands the turn on when it is over, however it ends. A caller with no time limit waits as long as it takes. */
export async function inTurn<T>(turns: Turns, key: string, run: () => Promise<T>): Promise<T> {
  const release = await takeTurn(turns, key);
  try {
    return await run();
  } finally {
    release?.();
  }
}

/** A body's bytes up to `size` of them: `long` when it has more, `failed` when it fails before its end. */
async function drain(body: ByteStream, size: number): Promise<Uint8Array | "long" | "failed"> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = body.getReader();
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
      length += next.value.length;
      if (length > size) {
        await reader.cancel().catch(() => undefined);
        return "long";
      }
      chunks.push(next.value);
    }
  } catch {
    return "failed";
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

function codeForStatus(status: number): VolumeFailureCode {
  switch (status) {
    case 404:
      return "not_found";
    case 413:
      return "too_large";
    case 416:
      return "range";
    case 507:
      return "full";
    default:
      return "unavailable";
  }
}

/** What a volume learns of its place from a call: reached (even to be refused), answered with errors, or not reached at all. */
function stateAfter(result: VolumeResult<unknown>): VolumeSpace["state"] {
  if (result.ok || result.failure.code !== "unavailable") {
    return "ready";
  }
  return result.failure.status === 0 ? "away" : "failing";
}

/** What an answer to a question put to the folder itself says of it: no answer, an error, or a folder that answers (an error from a disk that can't read a folder says only that it is there). */
function healthOf(root: Response | undefined, unlisted: true | undefined): VolumeSpace["state"] {
  if (root === undefined) {
    return "away";
  }
  return root.status >= 500 && unlisted === undefined ? "failing" : "ready";
}

/** Whether the file is not there, asked of the disk: Windows' workerd answers 500 to a delete under a folder that isn't there, where others answer 404. */
async function isAbsent(disk: DiskService, deadline: Deadline, name: string): Promise<boolean> {
  const there = await reach(disk, deadline, name, { method: "HEAD" });
  await there?.body?.cancel().catch(() => undefined);
  return there?.status === 404;
}

function sortKey(entry: Entry): string {
  return entry.type === "directory" ? `${entry.name}/` : entry.name;
}

function isEntry(each: unknown): each is Entry {
  const entry = each as Partial<Entry> | null;
  return typeof entry?.name === "string" && typeof entry.type === "string" && isObjectName(entry.name);
}

/** The entries of a folder, in the order of their full names (a folder sorts as its name and a slash); none for a folder that is not there. */
async function entriesOf(disk: DiskService, deadline: Deadline, dir: string): Promise<Entry[] | undefined> {
  const response = await reach(disk, deadline, dir === "" ? "" : `${dir}/`);
  if (response === undefined || (!response.ok && response.status !== 404)) {
    await response?.body?.cancel().catch(() => undefined);
    return undefined;
  }
  if (response.status === 404) {
    return [];
  }
  const listed: unknown = await response.json().catch(() => undefined);
  if (!Array.isArray(listed)) {
    return undefined;
  }
  return listed.filter(isEntry).sort((a, b) => Number(sortKey(a) > sortKey(b)) - Number(sortKey(a) < sortKey(b)));
}

/** Whether no part of a name's path is a symlink, as the disk shows it now: true for one that is not there yet; undefined when the disk did not answer. */
async function plain(disk: DiskService, deadline: Deadline, name: string): Promise<boolean | undefined> {
  let dir = "";
  for (const part of name.split("/")) {
    const listed = await entriesOf(disk, deadline, dir);
    if (listed === undefined) {
      return undefined;
    }
    const type = listed.find((entry) => entry.name === part)?.type;
    if (type === undefined) {
      return true;
    }
    if (type === "symlink") {
      return false;
    }
    dir = dir === "" ? part : `${dir}/${part}`;
  }
  return true;
}

/** Whether every file of a folder sorts before `after`, which is not inside it: the walk need not enter it. */
function foldedBefore(inside: string, after: string | undefined): boolean {
  return after !== undefined && inside <= after && !after.startsWith(inside);
}

/** One entry of a folder in a walk: a folder is walked, a file after `after` is collected; true once `want` files are, undefined if the disk fails. */
async function visit(
  disk: DiskService,
  deadline: Deadline,
  dir: string,
  entry: Entry,
  depth: number,
  after: string | undefined,
  found: string[],
  want: number,
): Promise<boolean | undefined> {
  const full = dir === "" ? entry.name : `${dir}/${entry.name}`;
  if (entry.type === "directory") {
    return depth >= OBJECT_NAME_SEGMENTS - 1 || foldedBefore(`${full}/`, after) ? false : walk(disk, deadline, full, depth + 1, after, found, want);
  }
  if (entry.type === "file" && (after === undefined || full > after) && isObjectName(full)) {
    found.push(full);
  }
  return found.length >= want;
}

/** Collects the files after `after` in order of name, up to `want` of them; true once it has them all, so the walk stops, undefined if the disk fails. */
async function walk(
  disk: DiskService,
  deadline: Deadline,
  dir: string,
  depth: number,
  after: string | undefined,
  found: string[],
  want: number,
): Promise<boolean | undefined> {
  const listed = await entriesOf(disk, deadline, dir);
  if (listed === undefined) {
    return undefined;
  }
  for (const entry of listed) {
    const stopped = await visit(disk, deadline, dir, entry, depth, after, found, want);
    if (stopped !== false) {
      return stopped;
    }
  }
  return false;
}

/** The files' lengths, each asked of the disk, a few at a time; a file that went since the listing is left out. */
async function withSizes(disk: DiskService, deadline: Deadline, names: readonly string[]): Promise<ObjectInfo[]> {
  const objects: ObjectInfo[] = [];
  for (let at = 0; at < names.length; at += SIZES_AT_ONCE) {
    const sizes = await Promise.all(
      names.slice(at, at + SIZES_AT_ONCE).map(async (name) => {
        const response = await reach(disk, deadline, name, { method: "HEAD" });
        return { name, size: response?.ok ? Number(response.headers.get("content-length")) : Number.NaN };
      }),
    );
    objects.push(...sizes.filter((each) => Number.isSafeInteger(each.size)));
  }
  return objects;
}

/** The failure of a put whose name, length or digest is not one, before any byte is read. */
function refusePut(name: string, size: number, sha256: Uint8Array): VolumeResult<never> | undefined {
  if (!isObjectName(name)) {
    return failed("invalid_name");
  }
  return Number.isSafeInteger(size) && size >= 0 && sha256.length === 32 ? undefined : failed("digest_mismatch");
}

/**
 * The whole body, read to its length and no further, and checked against its digest before a byte reaches the folder: a file in it is always whole
 * and right. A body's own failure says nothing of the place.
 */
async function received(body: ByteStream, size: number, sha256: Uint8Array): Promise<Uint8Array | VolumeResult<never>> {
  const bytes = await drain(body, size);
  if (bytes === "failed") {
    return failed("unavailable");
  }
  return bytes === "long" || bytes.length !== size || !(await sameDigest(bytes, sha256)) ? failed("digest_mismatch") : bytes;
}

function rangeHeaders(range: ByteRange | undefined): RequestInit | undefined {
  return range === undefined ? undefined : { headers: { range: `bytes=${range.start}-${range.end === undefined ? "" : range.end - 1}` } };
}

/** Whether a disk that sent the whole file for a range, as it does for an empty one, was asked for a range that begins at or past its end. */
function startsPastEnd(response: Response, range: ByteRange | undefined): boolean {
  const length = response.headers.get("content-length");
  return range !== undefined && response.status !== 206 && length !== null && Number(length) <= range.start;
}

/** An object's bytes as the disk sent them; a whole file sent for a range is cut to it here. */
function bytesOf(response: Response, range: ByteRange | undefined): ByteStream {
  const stream = (response.body ?? new Response(new Uint8Array(0)).body) as unknown as ByteStream;
  return range !== undefined && response.status !== 206 ? slice(stream, range.start, range.end) : stream;
}

export function diskVolume(options: DiskVolumeOptions): Volume {
  const { disk, room, unlisted } = options;
  const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let health: VolumeSpace["state"] = "ready";
  // What this volume keeps between calls: the puts under way, one at a time per name. Nothing about the folder is remembered.
  const turns: Turns = new Map();
  const learned = <T>(result: VolumeResult<T>): VolumeResult<T> => {
    health = stateAfter(result);
    return result;
  };
  const unreached = <T>(): VolumeResult<T> => learned(failed<T>("unavailable", { status: 0 }));
  const refused = <T>(response: Response): VolumeResult<T> => learned(failed<T>(codeForStatus(response.status), { status: response.status }));
  const invalid = <T>(): VolumeResult<T> => failed<T>("invalid_name");
  /** A call within its time: one that ran out of it is a place that did not answer. */
  const timed = async <T>(ms: number, call: (deadline: Deadline) => Promise<VolumeResult<T>>): Promise<VolumeResult<T>> => {
    const result = await within(ms, call);
    return !result.ok && result.failure.code === "unavailable" && result.failure.status === 0 ? unreached<T>() : result;
  };
  /**
   * A call that changes a name, run alone in that name's turn (and so alone for a name that differs from it only in case), within its deadline:
   * `unavailable` when the time is up whether it is still waiting for the turn or running in it. A turn is kept until the run is over, not until the
   * answer is given: a write already sent may still land, and what comes next for the name (a put, which must find it as `exists` and not write
   * beside it; a delete, which must not run before it) waits for it, so a disk that never answers a write holds that one name and no other. The
   * object may exist after such an answer. A call that gives up while waiting is out of the line, and holds nothing.
   */
  const alone = async <T>(deadline: Deadline, name: string, run: () => Promise<VolumeResult<T>>): Promise<VolumeResult<T>> => {
    const release = await takeTurn(turns, name.toLowerCase(), deadline.signal);
    if (release === undefined) {
      return unreached<T>();
    }
    try {
      return await run();
    } catch {
      return unreached<T>();
    } finally {
      release();
    }
  };
  /** The failure of a call whose name's path has a symlink in it, or whose disk did not answer; undefined for a path that is plain. */
  const beyond = async <T>(deadline: Deadline, name: string): Promise<VolumeResult<T> | undefined> => {
    if (unlisted === true) {
      return undefined;
    }
    const clean = await plain(disk, deadline, name);
    if (clean === undefined) {
      return unreached<T>();
    }
    return clean ? undefined : invalid<T>();
  };
  /** The removal of a name, run in its turn. */
  const removal = async (deadline: Deadline, name: string): Promise<VolumeResult<void>> => {
    const refusal = await beyond<void>(deadline, name);
    if (refusal !== undefined) {
      return refusal;
    }
    if (unlisted === true && (await isAbsent(disk, deadline, name))) {
      return learned(done(undefined));
    }
    const response = await reach(disk, deadline, name, { method: "DELETE" });
    if (response === undefined) {
      return unreached();
    }
    await response.body?.cancel().catch(() => undefined);
    return response.ok || response.status === 404 ? learned(done(undefined)) : refused(response);
  };
  /** The write of a name that is not taken, run with no other put of the name between the asking and the writing. */
  const create = async (deadline: Deadline, name: string, bytes: Uint8Array): Promise<VolumeResult<void>> => {
    const refusal = await beyond<void>(deadline, name);
    if (refusal !== undefined) {
      return refusal;
    }
    const taken = await reach(disk, deadline, name, { method: "HEAD" });
    if (taken === undefined) {
      return unreached();
    }
    await taken.body?.cancel().catch(() => undefined);
    if (taken.ok) {
      return learned(failed("exists"));
    }
    if (taken.status !== 404) {
      return refused(taken);
    }
    const response = await reach(disk, deadline, name, { method: "PUT", body: bytes as unknown as NonNullable<RequestInit["body"]> });
    if (response === undefined) {
      return unreached();
    }
    await response.body?.cancel().catch(() => undefined);
    return response.ok ? learned(done(undefined)) : refused(response);
  };

  return {
    id: options.id,
    kind: "disk",

    async put(name, body, size, sha256) {
      const refusal = refusePut(name, size, sha256);
      if (refusal !== undefined) {
        return refusal;
      }
      if (!(await hasRoom(room, size))) {
        return failed("full");
      }
      const bytes = await received(body, size, sha256);
      if (!(bytes instanceof Uint8Array)) {
        return bytes;
      }
      // A name that differs only in case is the same file on a case-insensitive disk, so those are written one at a time too.
      return timed(timeout + (size / 1_048_576) * 1_000, (deadline) => alone(deadline, name, () => create(deadline, name, bytes)));
    },

    get(name, range) {
      if (!isObjectName(name)) {
        return Promise.resolve(invalid());
      }
      if (range !== undefined && rangeIsWrong(range)) {
        return Promise.resolve(failed("range"));
      }
      return timed(timeout, async (deadline) => {
        // The path is looked at as the bytes are asked for, not before: what is read is given only if the path was plain.
        const [refusal, response] = await Promise.all([beyond<ByteStream>(deadline, name), reach(disk, deadline, name, rangeHeaders(range))]);
        if (refusal !== undefined) {
          await response?.body?.cancel().catch(() => undefined);
          return refusal;
        }
        if (response === undefined) {
          return unreached();
        }
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          return refused(response);
        }
        if (startsPastEnd(response, range)) {
          await response.body?.cancel().catch(() => undefined);
          return learned(failed("range", { status: 416 }));
        }
        return learned(done(bytesOf(response, range)));
      });
    },

    head(name) {
      if (!isObjectName(name)) {
        return Promise.resolve(invalid());
      }
      return timed(timeout, async (deadline) => {
        const [refusal, response] = await Promise.all([
          beyond<{ readonly size: number } | null>(deadline, name),
          reach(disk, deadline, name, { method: "HEAD" }),
        ]);
        if (refusal !== undefined) {
          return refusal;
        }
        if (response === undefined) {
          return unreached();
        }
        if (response.status === 404) {
          return learned(done(null));
        }
        const size = Number(response.headers.get("content-length"));
        return response.ok && Number.isSafeInteger(size) && size >= 0 ? learned(done({ size })) : refused(response);
      });
    },

    delete(name) {
      if (!isObjectName(name)) {
        return Promise.resolve(invalid());
      }
      // After a put of the name that was given up on and may still land, not before it.
      return timed(timeout, (deadline) => alone(deadline, name, () => removal(deadline, name)));
    },

    list(listing = {}) {
      const { after } = listing;
      if (after !== undefined && !isObjectName(after)) {
        return Promise.resolve(invalid());
      }
      const limit = Math.min(Math.max(Math.trunc(listing.limit ?? LIST_PAGE_MAX), 1), LIST_PAGE_MAX);
      return timed(timeout * 10, async (deadline) => {
        const names: string[] = [];
        // One more than the page, to know whether more follow it.
        if ((await walk(disk, deadline, "", 0, after, names, limit + 1)) === undefined) {
          return unreached();
        }
        const page: ListPage = { objects: await withSizes(disk, deadline, names.slice(0, limit)), more: names.length > limit };
        return learned(done(page));
      });
    },

    async space() {
      // The folder itself is asked, so that health is what it is now and not what the last call left it as.
      const asked = await within(timeout, async (deadline) => {
        const root = await reach(disk, deadline, "", { method: "HEAD" });
        await root?.body?.cancel().catch(() => undefined);
        return root === undefined ? failed<Response | undefined>("unavailable", { status: 0 }) : done<Response | undefined>(root);
      });
      const root = asked.ok ? asked.value : undefined;
      health = healthOf(root, unlisted);
      if (room === undefined) {
        return { state: health };
      }
      const used = await room.used();
      return { used, capacity: room.capacity, free: Math.max(0, room.capacity - used), state: health };
    },
  };
}
