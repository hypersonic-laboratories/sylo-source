// How the start writes what it keeps on the volume: each folder and file its one reader's, a key file written whole or not at all and synced to the
// disk before and after it takes its name, so a crash leaves the old file or the new one and never a part of either.
import {
  chmodSync,
  chownSync,
  closeSync,
  constants,
  fchmodSync,
  fchownSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";
import type { User } from "./layout.ts";

// Windows has neither, and only the tests run there.
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const NON_BLOCKING = constants.O_NONBLOCK ?? 0;

/** Something the person must change before the server can start, said in plain words; the start exits 2 on one. */
export class Refusal extends Error {
  override readonly name = "Refusal";
}

/** A folder that is there, its owner's, with the mode given: only the top is set, as its contents keep their owners. */
export function folder(path: string, owner: User, mode: number): void {
  mkdirSync(path, { recursive: true });
  chownSync(path, owner.uid, owner.gid);
  chmodSync(path, mode);
}

/** Syncs a folder's entries, so a rename in it outlives a crash; a system whose folders open no handle (Windows) has nothing here to sync. */
function syncFolder(path: string): void {
  let handle: number | undefined;
  try {
    handle = openSync(path, "r");
    fsyncSync(handle);
  } catch (error) {
    if (process.platform !== "win32") {
      throw error;
    }
  } finally {
    if (handle !== undefined) {
      closeSync(handle);
    }
  }
}

/**
 * A file readable by its owner alone (by default), written whole beside its name, given its owner and mode, synced, then renamed into place. The file
 * beside is made new and set by its handle alone: whatever was at that name (a link another user planted in a folder of theirs) is removed, never followed.
 */
export function writeOwned(path: string, text: string, owner: User, mode = 0o600): void {
  const next = `${path}.new`;
  rmSync(next, { force: true });
  const handle = openSync(next, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW, mode);
  try {
    writeSync(handle, text);
    fchownSync(handle, owner.uid, owner.gid);
    fchmodSync(handle, mode);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  renameSync(next, path);
  syncFolder(dirname(path));
}

/**
 * A kept file given its owner and mode again, as a restored or copied volume may have changed either: by its handle, opened refusing a link in the
 * file's place (it would hand its target to the file's reader) and anything but a file.
 */
export function secureOwned(path: string, owner: User, mode = 0o600): void {
  let handle: number;
  try {
    handle = openSync(path, constants.O_RDONLY | NO_FOLLOW | NON_BLOCKING);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ELOOP") {
      throw new Refusal(`${path} is a link, not a file: put the file itself in its place.`, { cause: error });
    }
    throw error;
  }
  try {
    if (!fstatSync(handle).isFile()) {
      throw new Refusal(`${path} is not a file: put the file itself in its place.`);
    }
    fchownSync(handle, owner.uid, owner.gid);
    fchmodSync(handle, mode);
  } finally {
    closeSync(handle);
  }
}

export function isEmptyFile(path: string): boolean {
  return statSync(path).size === 0;
}
