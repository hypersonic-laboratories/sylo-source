/** Deletes the cache copy a phone's picker made; a copy already gone is not an error. */
export function discardCopy(copy: { delete: () => void }): void {
  try {
    copy.delete();
  } catch {
    // already gone: nothing of it is left to leak
  }
}

export interface PickerFolder {
  readonly exists: boolean;
  list: () => readonly { delete: () => void }[];
}

/**
 * Deletes what earlier launches left in the pickers' cache folders: a crash between a pick and the seal into Locked leaves the plain copy there, outside the lock.
 * A folder that cannot be read is the system's to clear.
 */
export function sweepFolders(folders: () => readonly PickerFolder[]): void {
  try {
    for (const folder of folders()) {
      if (!folder.exists) continue;
      for (const entry of folder.list()) discardCopy(entry);
    }
  } catch {
    // an unreadable cache is the platform's to clear
  }
}
