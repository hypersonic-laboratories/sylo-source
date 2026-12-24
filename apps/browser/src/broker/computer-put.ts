// A file put onto your Sylo's computer as a stream (the browser-box spec, rules 204 to 207): each part is written to a file of its own in ~/Sylo as it
// comes, every byte of it or the stream fails, so the box holds one part in memory, never the file. With the last, the file on the disk is read back
// through the descriptor the box wrote it with, and only when its size is the one declared and its SHA-256 the one the first part named is it moved
// over its name. A stream the box did not open, a part out of its order, one past the size, a stream left waiting and a box that stops leave nothing
// behind. It logs nothing: a file's name and bytes are the person's (rule 61).
import { createHash, randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { type FileHandle, lstat, open, opendir, rename, statfs, unlink } from "node:fs/promises";
import { decodeBase64url } from "@sylo/protocol/base64url";
import {
  COMPUTER_PART_BYTES,
  COMPUTER_STAGED_PREFIX,
  COMPUTER_STREAM_DISK_ROOM,
  COMPUTER_STREAM_IDLE_MS,
  COMPUTER_STREAM_SHA256,
  isComputerName,
  MAX_COMPUTER_STREAM_BYTES,
  MAX_COMPUTER_STREAMS,
  MAX_COMPUTER_STREAMS_BYTES,
} from "@sylo/protocol/box/ops";
import { failed, type RunningCall, refused } from "./calls.ts";
import { type Held, type HeldFolder, holdFolder } from "./computer-folder.ts";

/** What a file being put in is called in ~/Sylo until it is whole (rule 205): a stream's, and rule 164's own of one call. */
export const STAGED_PREFIX = COMPUTER_STAGED_PREFIX;
const STAGED = /^\.sylo-put-(?:[0-9a-f]{32}|\d+-\d+)$/u;
/** How many names of ~/Sylo a sweep for what a stream left looks at, as a listing looks at no more (rule 163). */
const MAX_SWEPT_ENTRIES = 100_000;
/** What the file is read back in at the commit point: the most the box holds of it at once. */
const READ_BACK_BYTES = 65_536;

interface Stream {
  readonly id: string;
  /** What every later part must name as the first did: `name`, `parts` and `size`. */
  readonly key: string;
  readonly name: string;
  readonly size: number;
  readonly parts: number;
  readonly sha256: string;
  /** The name its file is staged under, in `folder`: `~/Sylo` as the stream opened in it, held until the stream ends. */
  readonly staged: string;
  readonly folder: HeldFolder;
  readonly handle: FileHandle;
  /** The bytes written so far, each one confirmed by the write that wrote it. */
  received: number;
  part: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** The write going now, which a drop waits for before it closes the file and removes it, and whether one is going. */
  work: Promise<unknown>;
  writing: boolean;
  dropped: boolean;
}

/** One write of a part's bytes at a place in the file, answering how many it wrote: `FileHandle.write`, unless a test gives its own. */
export type PartWrite = (handle: FileHandle, data: Uint8Array, offset: number, length: number, at: number) => Promise<number>;

export interface StreamsOptions {
  /** `~/Sylo`, where a stream's file is staged and placed (rule 205). */
  readonly folder: string;
  /** How long a stream waits for its next part before it is dropped (rule 206); a test gives its own. */
  readonly idleMs?: number;
  /** The free bytes of the disk ~/Sylo is on, undefined when it can't be read; a test gives its own. */
  readonly free?: (folder: string) => Promise<number | undefined>;
  /** A test's own: the staged file's name, and each write. */
  readonly stagedName?: () => string;
  readonly write?: PartWrite;
  /** A test's hook, called just after the move, where a run could put something else under the name. */
  readonly moved?: () => Promise<void>;
  /** A test's hook, called as ~/Sylo is held, where a run could put something else in its place. */
  readonly held?: Held | undefined;
}

export class Streams {
  readonly #folder: string;
  readonly #idleMs: number;
  readonly #free: (folder: string) => Promise<number | undefined>;
  readonly #stagedName: () => string;
  readonly #partWrite: PartWrite;
  readonly #moved: (() => Promise<void>) | undefined;
  readonly #held: Held | undefined;
  readonly #open = new Map<string, Stream>();

  constructor(options: StreamsOptions) {
    this.#folder = options.folder;
    this.#idleMs = options.idleMs ?? COMPUTER_STREAM_IDLE_MS;
    this.#free = options.free ?? freeBytes;
    this.#stagedName = options.stagedName ?? (() => `${STAGED_PREFIX}${randomBytes(16).toString("hex")}`);
    this.#moved = options.moved;
    this.#held = options.held;
    this.#partWrite = options.write ?? (async (handle, data, offset, length, at) => (await handle.write(data, offset, length, at)).bytesWritten);
  }

  /** The streams open now, for a test. */
  get open(): number {
    return this.#open.size;
  }

  /** One part of a stream (rule 204): `sha256` on the first opens it, and every later part names it by the `stream` the first was answered with. */
  async part(call: RunningCall): Promise<string> {
    const { name, part, parts, size } = call.args;
    if (Number(part) === 1) {
      return this.#begin(call);
    }
    const stream = typeof call.args.stream === "string" ? this.#open.get(call.args.stream) : undefined;
    // A stream named by no part 1 of this box, or a part not the next of it (a part while one is being written is not): refused, and the stream
    // stays as it was (rule 204). The computer's line sends one call at a time; this holds whatever does not.
    if (stream === undefined || stream.writing || JSON.stringify([name, parts, size]) !== stream.key || Number(part) !== stream.part + 1) {
      throw refused("out_of_order");
    }
    return this.#write(stream, call);
  }

  /** Every stream is dropped and its file removed: the box stops (rule 207). */
  stop(): void {
    for (const stream of [...this.#open.values()]) {
      void this.#drop(stream);
    }
  }

  /**
   * Removes what a put left in ~/Sylo that no open stream of this broker holds: a broker that ended under one (rule 207). Only a regular file or a
   * link of a staged name is removed; a folder, a pipe or anything else of that name is not a put's, and stays.
   */
  async sweep(): Promise<void> {
    const held = new Set([...this.#open.values()].map((stream) => stream.staged));
    const folder = await this.#hold().catch(() => undefined);
    if (folder === undefined) {
      return;
    }
    let looked = 0;
    try {
      for await (const entry of await opendir(folder.here)) {
        if (++looked > MAX_SWEPT_ENTRIES) {
          break;
        }
        if (STAGED.test(entry.name) && (entry.isFile() || entry.isSymbolicLink()) && !held.has(entry.name)) {
          await unlink(folder.at(entry.name)).catch(() => undefined);
        }
      }
    } catch {
      // A folder that went while it was read has nothing more to sweep.
    } finally {
      await folder.close();
    }
  }

  /** `~/Sylo` as it is now, held for the caller to close. */
  #hold(make = false): Promise<HeldFolder> {
    return holdFolder(this.#folder, [], { make, held: this.#held });
  }

  async #begin(call: RunningCall): Promise<string> {
    const { name, parts, size, sha256 } = call.args;
    const bytes = Number(size);
    // The box's own ceiling, whatever the call's check let through (rule 206).
    if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_COMPUTER_STREAM_BYTES || Number(parts) !== Math.ceil(bytes / COMPUTER_PART_BYTES)) {
      throw refused("too_large");
    }
    // One part of a path that is no staged name, and the digest as rule 204 writes it, whatever let the call through: the jail to ~/Sylo is the name's.
    if (typeof sha256 !== "string" || !COMPUTER_STREAM_SHA256.test(sha256) || !isComputerName(name)) {
      throw refused("invalid_args");
    }
    const going = [...this.#open.values()];
    if (going.length >= MAX_COMPUTER_STREAMS || going.reduce((sum, each) => sum + each.size, 0) + bytes > MAX_COMPUTER_STREAMS_BYTES) {
      throw refused("busy");
    }
    await this.sweep();
    const folder = await this.#hold(true).catch(() => undefined);
    if (folder === undefined) {
      throw failed("failed");
    }
    const opened = await this.#stage(folder, bytes).catch(async (error: unknown) => {
      await folder.close();
      throw error;
    });
    const stream: Stream = {
      id: randomBytes(16).toString("hex"),
      key: JSON.stringify([name, parts, size]),
      name,
      size: bytes,
      parts: Number(parts),
      sha256,
      ...opened,
      folder,
      received: 0,
      part: 0,
      timer: undefined,
      work: Promise.resolve(),
      writing: false,
      dropped: false,
    };
    this.#open.set(stream.id, stream);
    return this.#write(stream, call);
  }

  /** The new file a stream of `size` bytes is written to in `folder`, when the disk has room for it. */
  async #stage(folder: HeldFolder, size: number): Promise<{ readonly staged: string; readonly handle: FileHandle }> {
    // A disk whose room can't be read is not taken to have room: the stream is refused before a byte is written (rule 206).
    const free = await this.#free(folder.here).catch(() => undefined);
    if (free === undefined) {
      throw failed("failed", "disk");
    }
    if (free < size + COMPUTER_STREAM_DISK_ROOM) {
      throw refused("too_large", "disk");
    }
    // A name of its own, never the stream's id: what a run lists of ~/Sylo tells nothing that names a stream. Read and write, so the commit point
    // reads back what this descriptor wrote.
    const staged = this.#stagedName();
    const flags = constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
    const handle = await open(folder.at(staged), flags, 0o600).catch(() => undefined);
    if (handle === undefined) {
      throw failed("failed");
    }
    return { staged, handle };
  }

  async #write(stream: Stream, call: RunningCall): Promise<string> {
    const data = typeof call.args.data === "string" ? decodeBase64url(call.args.data) : undefined;
    // A part that would take the stream past its size drops it, whatever let the call through (rule 206).
    if (data === undefined || data.length === 0 || stream.received + data.length > stream.size) {
      await this.#drop(stream);
      throw refused("too_large");
    }
    const wrote = stream.work.then(() => this.#writeAll(stream.handle, data, stream.received));
    stream.work = wrote;
    stream.writing = true;
    const written = await wrote.then(
      () => !stream.dropped,
      () => false,
    );
    stream.writing = false;
    if (!written) {
      const late = stream.dropped;
      await this.#drop(stream);
      throw late ? refused("out_of_order") : failed("failed");
    }
    stream.received += data.length;
    stream.part = Number(call.args.part);
    if (stream.part < stream.parts) {
      this.#wait(stream);
      return JSON.stringify({ part: stream.part, parts: stream.parts, ...(stream.part === 1 ? { stream: stream.id } : {}) });
    }
    return this.#place(stream);
  }

  /** Writes every byte of `data` at `at`, a write that wrote fewer going on from where it stopped; one that writes none, or fails, throws. */
  async #writeAll(handle: FileHandle, data: Uint8Array, at: number): Promise<void> {
    let done = 0;
    // Each write moves on by one byte at least, so there are never more writes than bytes: the loop ends whatever a write answers.
    for (let writes = 0; done < data.length; writes++) {
      if (writes >= data.length) {
        throw new Error("short write");
      }
      const wrote = await this.#partWrite(handle, data, done, data.length - done, at + done);
      if (!Number.isSafeInteger(wrote) || wrote <= 0 || wrote > data.length - done) {
        throw new Error("short write");
      }
      done += wrote;
    }
  }

  // The commit point (rule 205): what is on the disk is checked whole, read back through the descriptor that wrote it, then the file is moved over
  // its name, which replaces a link of that name itself and never what it points to, as rule 164's put does. Anything wrong leaves no file of the
  // stream's under its name or its staged name.
  async #place(stream: Stream): Promise<string> {
    this.#open.delete(stream.id);
    clearTimeout(stream.timer);
    stream.dropped = true;
    try {
      const kept = await stream.handle
        .sync()
        .then(() => onDisk(stream.handle))
        .catch(() => undefined);
      if (kept?.size !== stream.size) {
        throw failed("failed", "size");
      }
      if (kept.sha256 !== stream.sha256) {
        throw failed("failed", "digest");
      }
      const held = await stream.handle
        .chmod(0o644)
        .then(() => stream.handle.stat())
        .catch(() => undefined);
      const folder = await this.#hold().catch(() => undefined);
      if (held === undefined || folder === undefined) {
        await folder?.close();
        throw failed("failed");
      }
      await this.#move(stream, held, folder).finally(() => folder.close());
      return JSON.stringify({ put: stream.size });
    } finally {
      await this.#discard(stream);
    }
  }

  // Only the file checked (`held`) is placed: the staged name must still be it before the move, and the name in ~/Sylo must be it after. What a run put
  // under either meanwhile fails the stream, and what was moved over the name is taken away again.
  async #move(stream: Stream, held: Stats, folder: HeldFolder): Promise<void> {
    const isHeld = async (path: Buffer): Promise<boolean> => {
      const stat = await lstat(path).catch(() => undefined);
      return stat?.isFile() === true && stat.ino === held.ino && stat.dev === held.dev;
    };
    const staged = stream.folder.at(stream.staged);
    const target = folder.at(stream.name);
    const moved =
      (await isHeld(staged)) &&
      (await rename(staged, target).then(
        () => true,
        () => false,
      ));
    if (!moved) {
      throw failed("failed");
    }
    await this.#moved?.();
    const now = await this.#hold().catch(() => undefined);
    const isThere = now !== undefined && (await isHeld(now.at(stream.name)));
    await now?.close();
    if (!isThere) {
      await unlink(target).catch(() => undefined);
      throw failed("failed");
    }
  }

  #wait(stream: Stream): void {
    clearTimeout(stream.timer);
    stream.timer = setTimeout(() => void this.#drop(stream), this.#idleMs);
    stream.timer.unref?.();
  }

  /** A stream ends unfinished: dropped from what is open, its write let end, its file closed and removed. */
  async #drop(stream: Stream): Promise<void> {
    if (stream.dropped) {
      return;
    }
    stream.dropped = true;
    this.#open.delete(stream.id);
    clearTimeout(stream.timer);
    await this.#discard(stream);
  }

  /** The file closed and its staged name removed from the folder it was made in, wherever that is by now, which is then let go. */
  async #discard(stream: Stream): Promise<void> {
    await stream.work.catch(() => undefined);
    await stream.handle.close().catch(() => undefined);
    await unlink(stream.folder.at(stream.staged)).catch(() => undefined);
    await stream.folder.close();
  }
}

/** The size and SHA-256 of what the descriptor's file holds now, read from its start in bounded pieces. */
async function onDisk(handle: FileHandle): Promise<{ readonly size: number; readonly sha256: string }> {
  const hash = createHash("sha256");
  const piece = Buffer.alloc(READ_BACK_BYTES);
  let at = 0;
  for (;;) {
    const { bytesRead } = await handle.read(piece, 0, piece.length, at);
    if (bytesRead === 0) {
      break;
    }
    hash.update(piece.subarray(0, bytesRead));
    at += bytesRead;
  }
  return { size: at, sha256: hash.digest("hex") };
}

/** The bytes free to the box's user on the disk `folder` is on; undefined when the system can't say. */
async function freeBytes(folder: string): Promise<number | undefined> {
  const stats = await statfs(folder).catch(() => undefined);
  return stats === undefined ? undefined : Number(stats.bavail) * Number(stats.bsize);
}
