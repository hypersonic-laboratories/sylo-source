/**
 * Locked's own Trash, read from the entries the device opened: a trash root carries `trashed`, and what is under a trashed folder is in Trash by its folder. The main Trash
 * never lists these (the server leaves a locked item out of it); only the open Locked view does, so closing Locked hides them with the rest.
 */
import type { LockedEntry } from "./lock-session";

/** The entries Locked shows (not in Trash) and the trash roots, newest trashed first. */
export function splitTrash(entries: readonly LockedEntry[]): { live: LockedEntry[]; roots: LockedEntry[] } {
  const roots = entries.filter((entry) => entry.trashed !== undefined).sort((a, b) => (b.trashed ?? 0) - (a.trashed ?? 0));
  const gone = new Set(roots.map((entry) => entry.id));
  // a folder's children are in Trash with it, at any depth
  for (let grew = true; grew; ) {
    grew = false;
    for (const entry of entries) {
      if (entry.parent !== undefined && gone.has(entry.parent) && !gone.has(entry.id)) {
        gone.add(entry.id);
        grew = true;
      }
    }
  }
  return { live: entries.filter((entry) => !gone.has(entry.id)), roots };
}
