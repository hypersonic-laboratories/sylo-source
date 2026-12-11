/** The folder of sealed files on a phone: the app's own cache folder, one `.sealed` envelope a file (data/blobs.ts). Nothing in it is a picture or a document in the clear. */
import { Directory, File, Paths } from "expo-file-system";

import type { BlobDisk } from "./blobs";

const FOLDER = "remote-sealed";

const dir = (): Directory => new Directory(Paths.cache, FOLDER);

export function makeBlobDisk(): BlobDisk | undefined {
  // the disk has no way to set a modification time: a read in this launch counts as use over the file's own
  const used = new Map<string, number>();
  return {
    read: (name) => {
      try {
        const f = new File(dir(), name);
        return f.exists ? f.bytesSync() : undefined;
      } catch {
        return undefined;
      }
    },
    write: (name, bytes) => {
      try {
        dir().create({ intermediates: true, idempotent: true });
        const f = new File(dir(), name);
        f.create({ overwrite: true });
        f.write(bytes);
        return true;
      } catch {
        return false;
      }
    },
    remove: (name) => {
      used.delete(name);
      try {
        new File(dir(), name).delete();
      } catch {
        // already gone
      }
    },
    list: () => {
      try {
        const d = dir();
        if (!d.exists) return [];
        return d
          .list()
          .filter((e): e is File => e instanceof File)
          .map((f) => ({ name: f.name, bytes: f.size ?? 0, at: used.get(f.name) ?? f.modificationTime ?? 0 }));
      } catch {
        return [];
      }
    },
    touch: (name, at) => void used.set(name, at),
  };
}
