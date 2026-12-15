// How the start writes what it keeps on the volume: each folder and file its one reader's, a key file written whole or not at all and synced to the
// disk before and after it takes its name, so a crash leaves the old file or the new one and never a part of either.
import { chmodSync, chownSync, closeSync, fsyncSync, mkdirSync, openSync, renameSync, statSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { User } from "./layout.ts";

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

/** A file readable by its owner alone (by default), written whole beside its name, synced, given its owner and mode, then renamed into place. */
export function writeOwned(path: string, text: string, owner: User, mode = 0o600): void {
  const next = `${path}.new`;
  const handle = openSync(next, "w", mode);
  try {
    writeSync(handle, text);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  chownSync(next, owner.uid, owner.gid);
  chmodSync(next, mode);
  renameSync(next, path);
  syncFolder(dirname(path));
}

/** A kept file given its owner and mode again, as a restored or copied volume may have changed either. */
export function secureOwned(path: string, owner: User, mode = 0o600): void {
  chownSync(path, owner.uid, owner.gid);
  chmodSync(path, mode);
}

export function isEmptyFile(path: string): boolean {
  return statSync(path).size === 0;
}
