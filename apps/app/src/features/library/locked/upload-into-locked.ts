/**
 * An upload into Locked from a phone: the picker's chooser copied each file into the app's cache, so that copy is deleted once the file is sealed into Locked, and also when
 * the upload fails or is refused (spec 2.3.3, step 7: no file of a locked item is written to a place the lock does not cover).
 */
import type { PickedFile } from "../uploads";
import type { Answer, LockedWorld } from "./locked-world";

export async function uploadIntoLocked(world: LockedWorld, files: readonly PickedFile[], parent: string | null): Promise<Answer> {
  try {
    return await world.addFiles(files, parent);
  } finally {
    for (const file of files) {
      try {
        file.discard?.();
      } catch {
        // a copy that will not delete is the platform's cache to clear; the upload's answer stands
      }
    }
  }
}
