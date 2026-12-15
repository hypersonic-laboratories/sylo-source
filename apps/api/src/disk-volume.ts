// A volume (packages/protocol/src/volume.ts) in a folder on the backend's own machine, for a backend run with no S3 server: each object a file named
// by its object name, holding the sealed bytes it was given and nothing else. What it answers is a typed value, as every volume's; none throws.
//
// A put is create-only and never shows part of an object: the bytes go to a file of their own under `.incoming`, are checked for their length and
// SHA-256 and synced, and only then are linked in under their name, which fails when the name is taken (`exists`); the folder that holds the new
// name is synced before the put answers. Names reach the folder only through `isObjectName` (no dot, at most four segments), so no name leaves it
// and none is a temporary file's. A symlink on a name's path is refused and never listed, so a link left in the folder leads no call out of it;
// what is left is the instant between the look and the open, which only a process that can write the folder can use.
//
// The folder is never made here: one that is not there (a disk that is not mounted) is a place that is away, never a new empty one.
import { createHash, randomBytes } from "node:crypto";
import { constants, type Dirent } from "node:fs";
import { type FileHandle, link, lstat, mkdir, open, readdir, stat, statfs, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import {
  type ByteRange,
  type ByteStream,
  done,
  failed,
  hasRoom,
  isObjectName,
  LIST_PAGE_MAX,
  OBJECT_NAME_SEGMENTS,
  type ObjectInfo,
  rangeIsWrong,
  streamOf,
  type Volume,
  type VolumeId,
  type VolumeResult,
  type VolumeRoom,
  type VolumeSpace,
} from "@sylo/protocol/volume";

export interface DiskVolumeOptions {
  readonly id: VolumeId;
  /** The folder the objects live in, which must be there. */
  readonly folder: string;
  /** The room given to this volume and its owner's count of what it holds; without it only the disk limits a put. */
  readonly room?: VolumeRoom;
}

/** Where a put's bytes wait until they are whole and checked: a name with a dot, so never an object's, and never listed. */
const INCOMING = ".incoming";
/** A file left there this long is a put whose process died before it ended (the route hands a volume bytes already spooled on this machine). */
const LEFTOVER_MS = 24 * 60 * 60 * 1000;
/** One segment of an object's name: what a folder's entry must be to be part of one. */
const SEGMENT = /^[A-Za-z0-9_-]{1,200}$/;
const SIZES_AT_ONCE = 16;
// Windows has no O_NOFOLLOW: there the walk that looks at each part of a name, before the open, is what refuses a link.
const NO_FOLLOW = (constants as Partial<typeof constants>).O_NOFOLLOW ?? 0;
const WINDOWS = process.platform === "win32";

function errnoOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

/** Whether a call found nothing at a path: no entry, or a file where a folder of the path should be. */
function isMissing(error: unknown): boolean {
  const errno = errnoOf(error);
  return errno === "ENOENT" || errno === "ENOTDIR";
}

/** Whether `path` is a folder this process can reach: the start's check of `BLOB_DIR`, and how a call that found nothing tells an absent folder. */
export async function isFolder(path: string): Promise<boolean> {
  return stat(path).then(
    (info) => info.isDirectory(),
    () => false,
  );
}

async function syncFolder(path: string): Promise<void> {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } catch (error) {
    // Windows opens a folder but won't flush it (EPERM): a crash there may lose the newest name a put answered, never leave part of a file under one
    // (its bytes were synced before the link), and only local development runs there. Every deployment runs on Linux, where the folder is synced.
    if (!(WINDOWS && errnoOf(error) === "EPERM")) {
      throw error;
    }
  } finally {
    await handle.close();
  }
}

/** The path of a name's file: each segment a folder below the volume's, as `isObjectName` has already checked it can only be. */
function pathOf(root: string, name: string): string {
  return join(root, ...name.split("/"));
}

type Found = { readonly kind: "file"; readonly size: number } | { readonly kind: "none" | "link" | "other" };

/** What is at a name, each part of its path looked at without following a link: a link anywhere on it is `link`, as it could lead out of the folder. */
async function lookAt(root: string, name: string): Promise<Found> {
  const parts = name.split("/");
  let path = root;
  for (const [at, part] of parts.entries()) {
    path = join(path, part);
    const info = await lstat(path).catch((error: unknown) => {
      if (isMissing(error)) {
        return undefined;
      }
      throw error;
    });
    if (info?.isSymbolicLink() === true) {
      return { kind: "link" };
    }
    if (info === undefined || (at < parts.length - 1 && !info.isDirectory())) {
      return { kind: "none" };
    }
    if (at === parts.length - 1) {
      return info.isFile() ? { kind: "file", size: info.size } : { kind: "other" };
    }
  }
  return { kind: "none" };
}

/** The failure of a put whose name, length or digest is not one, before any byte is read. */
function refusePut(name: string, size: number, sha256: Uint8Array): VolumeResult<never> | undefined {
  if (!isObjectName(name)) {
    return failed("invalid_name");
  }
  return Number.isSafeInteger(size) && size >= 0 && sha256.length === 32 ? undefined : failed("digest_mismatch");
}

/** A write's failure: no room on the disk or in a quota is `full`, a file past what the file system holds `too_large`, any other `unavailable`. */
function writeFailure(error: unknown): VolumeResult<never> {
  switch (errnoOf(error)) {
    case "ENOSPC":
    case "EDQUOT":
      return failed("full");
    case "EFBIG":
      return failed("too_large");
    default:
      return failed("unavailable");
  }
}

async function writeAll(file: FileHandle, bytes: Uint8Array): Promise<void> {
  for (let at = 0; at < bytes.length; ) {
    const { bytesWritten } = await file.write(bytes, at, bytes.length - at);
    if (bytesWritten <= 0) {
      throw new Error("the disk took no bytes");
    }
    at += bytesWritten;
  }
}

/**
 * Writes a body to a new file of its own, to its length and no further, and checks it: done only for exactly `size` bytes whose SHA-256 is `sha256`,
 * synced to the disk. Whatever it answers, the caller removes the file.
 */
async function spool(path: string, body: ByteStream, size: number, sha256: Uint8Array): Promise<VolumeResult<void>> {
  const file = await open(path, "wx", 0o600);
  const reader = body.getReader();
  const hash = createHash("sha256");
  let length = 0;
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      length += next.value.length;
      if (length > size) {
        await reader.cancel().catch(() => undefined);
        return failed("digest_mismatch");
      }
      hash.update(next.value);
      await writeAll(file, next.value);
    }
    if (length !== size || !hash.digest().equals(sha256)) {
      return failed("digest_mismatch");
    }
    await file.sync();
    return done(undefined);
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    return writeFailure(error);
  } finally {
    await file.close();
  }
}

/**
 * A name's file opened for reading, with its size taken from the open file, so a range is checked against the very bytes that are read; undefined
 * when no file is there (or something else is).
 */
async function openFile(path: string): Promise<{ readonly file: FileHandle; readonly size: number } | undefined> {
  const file = await open(path, constants.O_RDONLY | NO_FOLLOW).catch((error: unknown) => {
    if (isMissing(error)) {
      return undefined;
    }
    throw error;
  });
  const info = await file?.stat().catch(() => undefined);
  if (file === undefined || info?.isFile() !== true) {
    await file?.close().catch(() => undefined);
    return undefined;
  }
  return { file, size: info.size };
}

/** A stream of an open file's bytes from `start` up to `end`, which closes the file when it is read to its end or cancelled. */
function streamFrom(file: FileHandle, start: number, end: number): ByteStream {
  if (end <= start) {
    void file.close().catch(() => undefined);
    return streamOf(new Uint8Array(0));
  }
  return Readable.toWeb(file.createReadStream({ start, end: end - 1 })) as unknown as ByteStream;
}

/** A folder's entries that can be part of a name, files and folders alone, in byte order of the names they lead to (a folder sorts as its name and a slash). */
async function entriesOf(path: string, top: boolean): Promise<Dirent[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch((error: unknown) => {
    // The volume's own folder missing is a place that is away; one below it that went since it was listed holds nothing.
    if (!top && isMissing(error)) {
      return [];
    }
    throw error;
  });
  const keyOf = (entry: Dirent): string => (entry.isDirectory() ? `${entry.name}/` : entry.name);
  return entries
    .filter((entry) => SEGMENT.test(entry.name) && (entry.isFile() || entry.isDirectory()))
    .sort((a, b) => Number(keyOf(a) > keyOf(b)) - Number(keyOf(a) < keyOf(b)));
}

/** Whether every name inside a folder sorts before `after`, which is not inside it: the walk need not enter it. */
function foldedBefore(inside: string, after: string | undefined): boolean {
  return after !== undefined && inside <= after && !after.startsWith(inside);
}

interface Walk {
  readonly after: string | undefined;
  readonly found: string[];
  readonly want: number;
}

/** Collects the files after `after` in byte order of their names, up to `want` of them; true once it has them all, so the walk stops. */
async function walk(path: string, prefix: string, depth: number, into: Walk): Promise<boolean> {
  for (const entry of await entriesOf(path, depth === 0)) {
    if (await visit(path, prefix === "" ? entry.name : `${prefix}/${entry.name}`, entry, depth, into)) {
      return true;
    }
  }
  return false;
}

/** One entry of a folder in a walk: a folder is walked, unless it is too deep or all of it sorts before `after`; a file after `after` is collected. */
async function visit(path: string, name: string, entry: Dirent, depth: number, into: Walk): Promise<boolean> {
  if (entry.isDirectory()) {
    const enter = depth < OBJECT_NAME_SEGMENTS - 1 && !foldedBefore(`${name}/`, into.after);
    return enter && (await walk(join(path, entry.name), name, depth + 1, into));
  }
  if ((into.after === undefined || name > into.after) && isObjectName(name)) {
    into.found.push(name);
  }
  return into.found.length >= into.want;
}

/** The files' sizes, a few at a time; a file that went since the listing is left out. */
async function sized(root: string, names: readonly string[]): Promise<ObjectInfo[]> {
  const objects: ObjectInfo[] = [];
  for (let at = 0; at < names.length; at += SIZES_AT_ONCE) {
    const batch = await Promise.all(
      names.slice(at, at + SIZES_AT_ONCE).map(async (name) => ({ name, info: await lstat(pathOf(root, name)).catch(() => undefined) })),
    );
    for (const { name, info } of batch) {
      if (info?.isFile() === true) {
        objects.push({ name, size: info.size });
      }
    }
  }
  return objects;
}

export function diskVolume(options: DiskVolumeOptions): Volume {
  const { folder: root, room } = options;
  const incoming = join(root, INCOMING);
  let swept = false;
  const away = <T>(): VolumeResult<T> => failed<T>("unavailable", { status: 0 });
  const invalid = <T>(): Promise<VolumeResult<T>> => Promise.resolve(failed<T>("invalid_name"));
  /** The answer for a name with nothing at it, or a place that is away when the volume's folder itself has gone. */
  const nothing = async <T>(answer: VolumeResult<T>): Promise<VolumeResult<T>> => ((await isFolder(root)) ? answer : away<T>());
  const safely = async <T>(run: () => Promise<VolumeResult<T>>): Promise<VolumeResult<T>> => run().catch(() => nothing(failed<T>("unavailable")));

  /** The disk's own room for `size` more bytes, asked before a byte is written, so a blob larger than what is left writes nothing. */
  const diskRoom = async (size: number): Promise<VolumeResult<void> | undefined> => {
    if (!(await isFolder(root))) {
      return away();
    }
    // A file system that can't say its room is not asked again here: the write finds out (`full` on ENOSPC), and `space` says it is failing.
    const info = await statfs(root).catch(() => undefined);
    return info !== undefined && size > info.bavail * info.bsize ? failed("full") : undefined;
  };

  /** The folder puts write in until their bytes are checked, made when it is not there; false for a link, which its writes and sweep would follow out. */
  const incomingReady = async (): Promise<boolean> => {
    await mkdir(incoming, { mode: 0o700 }).catch((error: unknown) => {
      if (errnoOf(error) !== "EEXIST") {
        throw error;
      }
    });
    return (await lstat(incoming)).isDirectory();
  };

  /** Removes what puts whose process died left under `.incoming`, once per volume, at its first put. */
  const sweep = async (): Promise<void> => {
    if (swept) {
      return;
    }
    swept = true;
    const before = Date.now() - LEFTOVER_MS;
    for (const each of await readdir(incoming).catch(() => [])) {
      const path = join(incoming, each);
      const info = await lstat(path).catch(() => undefined);
      if (info?.isFile() === true && info.mtimeMs < before) {
        await unlink(path).catch(() => undefined);
      }
    }
  };

  /** The folder a name's file goes in, made a segment at a time below the volume's and never through a link; a folder made is synced into its parent. */
  const folderFor = async (name: string): Promise<VolumeResult<string>> => {
    let path = root;
    for (const part of name.split("/").slice(0, -1)) {
      const parent = path;
      path = join(path, part);
      const made = await mkdir(path, { mode: 0o700 }).then(
        () => true,
        (error: unknown) => {
          if (errnoOf(error) === "EEXIST") {
            return false;
          }
          throw error;
        },
      );
      if (made) {
        await syncFolder(parent);
        continue;
      }
      const info = await lstat(path);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        return failed("invalid_name");
      }
    }
    return done(path);
  };

  /** Links checked bytes in under their name, which the file system refuses when the name is taken, then syncs the folder that holds it. */
  const linkIn = async (temporary: string, name: string, folder: string): Promise<VolumeResult<void>> => {
    const target = pathOf(root, name);
    try {
      await link(temporary, target);
    } catch (error) {
      if (errnoOf(error) !== "EEXIST") {
        throw error;
      }
      const there = await lstat(target).catch(() => undefined);
      return there?.isSymbolicLink() === true ? failed("invalid_name") : failed("exists");
    }
    const synced = await syncFolder(folder).then(
      () => true,
      () => false,
    );
    if (!synced) {
      // A name the disk may not keep is taken back, so a put answered `unavailable` leaves no object for its retry to find as `exists`.
      await unlink(target).catch(() => undefined);
      return failed("unavailable");
    }
    return done(undefined);
  };

  const create = async (name: string, body: ByteStream, size: number, sha256: Uint8Array): Promise<VolumeResult<void>> => {
    const refusal = await diskRoom(size);
    if (refusal !== undefined) {
      return refusal;
    }
    if (!(await incomingReady())) {
      return failed("unavailable");
    }
    await sweep();
    const temporary = join(incoming, `${randomBytes(16).toString("hex")}.part`);
    try {
      const spooled = await spool(temporary, body, size, sha256);
      if (!spooled.ok) {
        return spooled;
      }
      const folder = await folderFor(name);
      return folder.ok ? await linkIn(temporary, name, folder.value) : folder;
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  };

  const read = async (name: string, range: ByteRange | undefined): Promise<VolumeResult<ByteStream>> => {
    const found = await lookAt(root, name);
    if (found.kind === "link") {
      return failed("invalid_name");
    }
    if (found.kind !== "file") {
      return nothing(failed("not_found"));
    }
    const opened = await openFile(pathOf(root, name));
    if (opened === undefined) {
      return nothing(failed("not_found"));
    }
    const { file, size } = opened;
    if (range !== undefined && range.start >= size) {
      await file.close().catch(() => undefined);
      return failed("range");
    }
    return done(streamFrom(file, range?.start ?? 0, Math.min(range?.end ?? size, size)));
  };

  const remove = async (name: string): Promise<VolumeResult<void>> => {
    const found = await lookAt(root, name);
    if (found.kind === "link") {
      return failed("invalid_name");
    }
    if (found.kind !== "file") {
      return nothing(done(undefined));
    }
    const path = pathOf(root, name);
    const gone = await unlink(path).then(
      () => true,
      (error: unknown) => {
        if (isMissing(error)) {
          return false;
        }
        throw error;
      },
    );
    // Synced, so a crash can't bring back the bytes of a blob whose delete has committed.
    if (gone) {
      await syncFolder(dirname(path));
    }
    return done(undefined);
  };

  return {
    id: options.id,
    kind: "disk",

    async put(name, body, size, sha256) {
      const refusal = refusePut(name, size, sha256) ?? ((await hasRoom(room, size)) ? undefined : failed<void>("full"));
      const result = refusal ?? (await safely(() => create(name, body, size, sha256)));
      if (!result.ok) {
        // A body never read is let go; one already read to its end or cancelled is not touched again.
        await body.cancel().catch(() => undefined);
      }
      return result;
    },

    get(name, range) {
      if (!isObjectName(name)) {
        return invalid();
      }
      if (range !== undefined && rangeIsWrong(range)) {
        return Promise.resolve(failed("range"));
      }
      return safely(() => read(name, range));
    },

    head(name) {
      if (!isObjectName(name)) {
        return invalid();
      }
      return safely(async () => {
        const found = await lookAt(root, name);
        if (found.kind === "link") {
          return failed("invalid_name");
        }
        return found.kind === "file" ? done({ size: found.size }) : nothing(done(null));
      });
    },

    delete(name) {
      if (!isObjectName(name)) {
        return invalid();
      }
      return safely(() => remove(name));
    },

    list(listing = {}) {
      const { after } = listing;
      if (after !== undefined && !isObjectName(after)) {
        return invalid();
      }
      const limit = Math.min(Math.max(Math.trunc(listing.limit ?? LIST_PAGE_MAX), 1), LIST_PAGE_MAX);
      return safely(async () => {
        // One more than the page, to know whether more follow it.
        const into: Walk = { after, found: [], want: limit + 1 };
        await walk(root, "", 0, into);
        return done({ objects: await sized(root, into.found.slice(0, limit)), more: into.found.length > limit });
      });
    },

    async space() {
      // The folder itself is asked, so that the state is what it is now and not what the last call left it as.
      const there = await isFolder(root);
      const info = there ? await statfs(root).catch(() => undefined) : undefined;
      let state: VolumeSpace["state"] = "ready";
      if (!there) {
        state = "away";
      } else if (info === undefined) {
        state = "failing";
      }
      const free = info === undefined ? undefined : info.bavail * info.bsize;
      if (room === undefined) {
        return { state, ...(free === undefined ? {} : { free }) };
      }
      const used = await room.used();
      const left = Math.max(0, room.capacity - used);
      return { used, capacity: room.capacity, free: free === undefined ? left : Math.min(left, free), state };
    },
  };
}
