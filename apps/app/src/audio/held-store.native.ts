import { Directory, File, Paths } from "expo-file-system";

import type { HeldStore } from "./window";

const folder = (): Directory => new Directory(Paths.cache, "music");

let counter = 0;

/** Held songs on a phone: files in the app's cache, each deleted when it leaves the window; the folder is swept at launch. */
export const heldStore: HeldStore = {
  put: (_track, bytes) => {
    const dir = folder();
    if (!dir.exists) {
      dir.create({ intermediates: true, idempotent: true });
    }
    counter += 1;
    const file = new File(dir, `${Date.now()}-${counter}.mp3`);
    file.create({ overwrite: true });
    file.write(bytes);
    return file.uri;
  },
  remove: (address) => {
    try {
      const file = new File(address);
      if (file.exists) {
        file.delete();
      }
    } catch {
      // already gone: nothing of it is left to leak
    }
  },
  removeAll: () => {
    try {
      const dir = folder();
      if (dir.exists) {
        dir.delete();
      }
    } catch {
      // an unreadable cache is the platform's to clear
    }
  },
};
