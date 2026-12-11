// The home's archive (the browser-box spec, rule 171): GNU tar's pax archive of the names at the top of the home that a backup keeps, and its
// extraction into a restore's folder. Behind `Archiver`, so a test can stand in for tar where GNU tar isn't the `tar` it finds. A tar that
// fails says why in its own words, read in the C locale: the box's disk, the tar itself killed, or the archive (rule 177's codes).
import { spawn } from "node:child_process";
import { PassThrough, type Readable, Writable } from "node:stream";

/** An archive being written: its bytes, and whether the archiver ended well. */
export interface Packing {
  readonly output: Readable;
  readonly ended: Promise<void>;
  kill(): void;
}

/** An archive being extracted: where its bytes go, and whether the archiver ended well. */
export interface Unpacking {
  readonly input: Writable;
  readonly ended: Promise<void>;
  kill(): void;
}

export interface Archiver {
  /** The archive of `names`, each a name at the top of `home`, leaving out the paths `excluded`, each from the home. */
  pack(home: string, names: readonly Buffer[], excluded: readonly string[]): Packing;
  /** Extracts an archive into `folder`, leaving out the paths and patterns `excluded`. */
  unpack(folder: string, excluded: readonly string[]): Unpacking;
}

/**
 * Why tar failed: `disk`, a write or a folder of the box's own it couldn't make (out of space, over a quota, or another filesystem error);
 * `killed`, ended by a signal it wasn't sent, out of memory, or never started; `archive`, it refused the archive's bytes themselves.
 */
export type ArchiveFault = "disk" | "killed" | "archive";

export class ArchiveFailed extends Error {
  readonly fault: ArchiveFault;

  constructor(why: string, fault: ArchiveFault) {
    super(`the archive failed: ${why}`);
    this.name = "ArchiveFailed";
    this.fault = fault;
  }
}

/** How much of tar's error output is kept to read its failure from: its last lines, which hold the first error's and the summary. */
const KEPT_ERRORS = 8192;

/**
 * GNU tar's words for a failure of the box's own, in the C locale: a call on a file that failed (`a/b: Cannot write: No space left on
 * device`), a short write on a full disk (`a/b: Wrote only 7168 of 10240 bytes`), or its memory running out. Any other failure of a tar that
 * exited is the archive's (`This does not look like a tar archive`, a member name with `..`).
 */
const DISK_WORDS = /: Cannot [a-z][a-z ]*: |Wrote only \d+ of \d+ bytes|No space left on device|Disk quota exceeded/;
const MEMORY_WORDS = /memory exhausted|Cannot allocate memory/;

/** What tar's exit and its last error output say failed. */
export function archiveFault(code: number | null, errors: string): ArchiveFault {
  if (code === null || MEMORY_WORDS.test(errors)) {
    return "killed";
  }
  return DISK_WORDS.test(errors) ? "disk" : "archive";
}

/**
 * GNU tar. A backup's tar reads its names from standard input, NUL-separated and verbatim, so no name reads as a switch; a file that changes
 * or goes while it is read is no failure (its exit status 1), as the home changes while it is backed up (rule 172). Excludes are anchored at
 * the home, so `.config/pulse` leaves out that folder alone. A sparse file is archived as its data and a map of its holes (`--sparse`), which
 * extraction makes holes again: a file of 200 GB that holds nothing costs a few bytes both ways, where read whole it would take hours to
 * archive and fill the disk at the restore. Kept rather than left out, as a disk image or a database may well be sparse.
 */
export function tarArchiver(program = "tar"): Archiver {
  return {
    pack: (home, names, excluded) => {
      const args = [
        "--create",
        "--file=-",
        "--format=pax",
        "--sparse",
        "--directory",
        home,
        "--anchored",
        ...excluded.map((path) => `--exclude=${path}`),
        "--warning=no-file-changed",
        "--warning=no-file-removed",
        "--ignore-failed-read",
        "--null",
        "--verbatim-files-from",
        "--files-from=-",
      ];
      const child = spawn(program, args, { stdio: ["pipe", "pipe", "pipe"], env: inC() });
      child.stdin.on("error", () => undefined);
      child.stdin.end(Buffer.concat(names.flatMap((name) => [name, Buffer.of(0)])));
      return { output: heldOutput(child.stdout), ended: exited(child, [0, 1]), kill: () => child.kill("SIGKILL") };
    },
    unpack: (folder, excluded) => {
      const args = [
        "--extract",
        "--file=-",
        "--directory",
        folder,
        "--no-same-owner",
        "--delay-directory-restore",
        "--anchored",
        ...excluded.map((path) => `--exclude=${path}`),
      ];
      const child = spawn(program, args, { stdio: ["pipe", "ignore", "pipe"], env: inC() });
      return { input: standardInput(child.stdin), ended: exited(child, [0]), kill: () => child.kill("SIGKILL") };
    },
  };
}

/**
 * A tar's standard output, held from the moment it is spawned. A child's output nobody reads yet is dropped once the child has exited (Node
 * resumes the pipes of an exited child to let it close), so a tar that is quick, with a small archive, loses it all if the reader comes a tick
 * late. Piping it at once into a stream of our own keeps what the tar wrote until the reader takes it, and holds back a slow reader as before.
 */
function heldOutput(stdout: Readable): Readable {
  const held = new PassThrough();
  stdout.pipe(held);
  return held;
}

/**
 * An extracting tar's standard input as a stream that outlives the tar. GNU tar stops reading at the archive's end marker and exits, which can
 * be before the last bytes written to it have gone out or the stream has ended; the pipe closing under the writer is then no failure, so bytes
 * written after it are dropped and `ended`, tar's exit status, says whether the archive went well.
 */
function standardInput(stdin: Writable): Writable {
  stdin.on("error", () => undefined);
  const closed = (): boolean => stdin.destroyed || stdin.writableEnded;
  return new Writable({
    write(chunk: Buffer, _encoding, callback) {
      if (closed()) {
        callback();
        return;
      }
      stdin.write(chunk, () => callback());
    },
    final(callback) {
      if (closed()) {
        callback();
        return;
      }
      stdin.once("close", () => callback());
      stdin.end();
    },
    destroy(error, callback) {
      stdin.destroy();
      callback(error);
    },
  });
}

/** The broker's environment with tar's messages in the C locale, the words `archiveFault` reads. */
function inC(): NodeJS.ProcessEnv {
  // biome-ignore lint/style/noProcessEnv: tar runs with the broker's own environment, its PATH included, but for the locale of its messages.
  return { ...process.env, LC_ALL: "C", LANGUAGE: "" };
}

/** Tar's end: well for a status of `fine`, else why it failed, read from its exit and the last of what it wrote to its error output. */
function exited(child: ReturnType<typeof spawn>, fine: readonly number[]): Promise<void> {
  let errors = Buffer.alloc(0);
  child.stderr?.on("data", (chunk: Buffer) => {
    errors = Buffer.concat([errors, chunk]);
    errors = errors.length > KEPT_ERRORS ? errors.subarray(errors.length - KEPT_ERRORS) : errors;
  });
  return new Promise((resolve, reject) => {
    child.once("error", () => reject(new ArchiveFailed("start", "killed")));
    child.once("close", (code) => {
      if (code !== null && fine.includes(code)) {
        resolve();
        return;
      }
      reject(new ArchiveFailed(`exit ${code ?? "signal"}`, archiveFault(code, errors.toString("latin1"))));
    });
  });
}
