/** A fetched file held for a viewer, on a phone: a file in a folder of the app's cache that only these copies are in, deleted with the file. */
import { Directory, File, Paths } from "expo-file-system";

import type { Held } from "./held";

/** The cache folder the copies are in, and nothing else is. */
const FOLDER = "remote-files";

let counter = 0;
let swept = false;

function folder(): Directory {
  return new Directory(Paths.cache, FOLDER);
}

/**
 * Lets go of every copy: one a kill left behind mid-preview is the person's file, unmasked, so this runs when Remote first opens in a launch (CodeApp),
 * before the first copy is written, and when Remote is turned off.
 */
export function sweepHeld(): void {
  swept = true;
  try {
    const dir = folder();
    if (dir.exists) dir.delete();
  } catch {
    // nothing to clear, or the system holds a file open: the next sweep tries again
  }
}

export async function hold(bytes: Uint8Array, name: string, _mime: string): Promise<Held> {
  if (!swept) sweepHeld();
  counter += 1;
  // the name is the host's: only plain characters reach the path
  const safe = name.replace(/[^A-Za-z0-9._-]/g, "_").slice(-60);
  const dir = folder();
  dir.create({ intermediates: true, idempotent: true });
  const file = new File(dir, `${counter}-${safe}`);
  file.create({ overwrite: true });
  file.write(bytes);
  return {
    source: file.uri,
    uri: file.uri,
    release: () => {
      try {
        file.delete();
      } catch {
        // already gone
      }
    },
  };
}
