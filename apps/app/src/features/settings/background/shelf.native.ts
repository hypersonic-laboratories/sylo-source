/**
 * Where a phone keeps a person's backgrounds: a folder of the app's own, one `.sealed` envelope a file (design/backdrop/keeper.ts seals each
 * with this device's keys before it comes here). Nothing in it is a picture in the clear. In the app's documents, not its cache: the system empties
 * a cache when the phone runs short, and a background that vanished would be a surprise. The web takes ./shelf.ts.
 */
import { Directory, File, Paths } from "expo-file-system";

import type { PictureSeal, PictureShelf } from "@/design/backdrop/keeper";

const FOLDER = "backgrounds-kept";
const END = ".sealed";
/** A file being written over one that is there: written whole under this ending first, then moved into its place. Not an ending `list` reports. */
const PART = ".part";

/** The most one envelope may be: a bound far above what a background comes to (./shelf.ts says why), so nothing else can fill the disk from here. */
export const MOST_BYTES = 6 * 1024 * 1024;

export type OpenedShelf = {
  shelf: PictureShelf;
  /** What is kept here is still there at the next launch. */
  lasting: boolean;
  /** A browser's shelf is shared by this app's tabs (./shelf.ts): telling them of a change, and hearing theirs. A phone has one app, and neither. */
  changed?: () => void;
  elsewhere?: (listener: () => void) => () => void;
};

const dir = (): Directory => new Directory(Paths.document, FOLDER);
// a name is the keeper's own (`list`, `<id>.shown`): only plain characters reach the path all the same
const fileOf = (name: string): File => new File(dir(), `${name.replace(/[^a-z0-9.]/g, "_").slice(0, 60)}${END}`);
const partOf = (name: string): File => new File(dir(), `${name.replace(/[^a-z0-9.]/g, "_").slice(0, 60)}${END}${PART}`);
const drop = (file: File): void => {
  try {
    if (file.exists) file.delete();
  } catch {
    // gone already, or the next write takes it
  }
};

function makeShelf(): PictureShelf {
  return {
    read: (name) => {
      const file = fileOf(name);
      if (!file.exists) {
        // the phone stopped between taking the old file away and moving the new one in: the new one, written whole, is the file
        const part = partOf(name);
        if (!part.exists) return undefined;
        part.moveSync(file);
      }
      return file.bytesSync();
    },
    write: (name, bytes) => {
      if (bytes.length > MOST_BYTES) return false;
      const file = fileOf(name);
      try {
        dir().create({ intermediates: true, idempotent: true });
        if (!file.exists) {
          // a new name (a picture's file): nothing is there to lose, and one that could not be written whole is taken away again
          file.create();
          file.write(bytes);
          return true;
        }
      } catch {
        drop(file);
        return false;
      }
      // over a file that is there (the list): never emptied first. With no room on the phone, emptying it and then failing to write left a list
      // of nothing, and the next launch took a list that does not open as not this person's and deleted every picture kept
      const part = partOf(name);
      try {
        drop(part);
        part.create();
        part.write(bytes);
        part.moveSync(file, { overwrite: true });
        return true;
      } catch {
        // where the old file is still there, the new one is let go and nothing has changed. Where it was already taken away (the move stopped
        // half-way), the new one, written whole, is all there is: it is kept, and moved into place now or when it is next read
        if (file.exists) {
          drop(part);
          return false;
        }
        try {
          if (part.exists) part.moveSync(file);
          return file.exists;
        } catch {
          return false;
        }
      }
    },
    remove: (name) => {
      const file = fileOf(name);
      if (file.exists) file.delete();
      drop(partOf(name));
    },
    list: () => {
      const folder = dir();
      if (!folder.exists) return [];
      return folder
        .list()
        .filter((entry): entry is File => entry instanceof File && entry.name.endsWith(END))
        .map((file) => file.name.slice(0, -END.length));
    },
    clear: () => {
      const folder = dir();
      if (folder.exists) folder.delete();
    },
  };
}

/** The shelf for backgrounds sealed with `seal`: the folder, whichever seal it is (the keeper drops what does not open). */
export function openShelf(_seal: PictureSeal): Promise<OpenedShelf> {
  return Promise.resolve({ shelf: makeShelf(), lasting: true });
}

/** Clears what an earlier run kept, where this one never opened it (signing out before the keys came). */
export function clearShelf(): void {
  try {
    makeShelf().clear();
  } catch {
    // nothing to clear
  }
}
