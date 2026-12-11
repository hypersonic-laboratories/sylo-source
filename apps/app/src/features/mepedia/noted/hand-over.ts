/**
 * Hands an exported file to the person (iOS and Android): the system share sheet, with the file written to this app's cache first so
 * Files, Mail and the rest get a real file. The web twin downloads it (./hand-over.web.ts).
 *
 *   const how = await handOver(exportFile(lines, "markdown", now));
 *
 * The file holds the person's notes, so it doesn't stay behind: it is written to a folder of its own in the cache, and that folder is
 * emptied before each export and once the sheet has closed. On Android the sheet reports closed as soon as an app is picked, while that
 * app may still be reading the file, so there the folder is emptied a while later instead (and before the next export, whichever comes
 * first). That wait is a timer of this app's: it runs while the app is in front, so with the app behind another the folder is emptied
 * when it next comes forward. Whatever is left when a session starts or ends goes then (./live-link). Nothing here is logged.
 */
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { Platform, Share } from "react-native";

import type { ExportFile } from "./export";

/**
 * How it went. `shared`: the person sent or saved it from the sheet. `offered`: the sheet was shown with the file, and the system doesn't say
 * what the person did there (Android). `dismissed`: the sheet was closed with nothing done.
 */
export type HandOver = "shared" | "offered" | "downloaded" | "dismissed";

/** The cache folder exports are written to, and nothing else is. */
const FOLDER = "mepedia-export";
/** Android: how long the app picked in the sheet gets to read the file before it goes. */
const ANDROID_READ_MS = 2 * 60_000;

function folder(): Directory {
  return new Directory(Paths.cache, FOLDER);
}

/** Empties the export folder: whatever an earlier export left goes. */
export function clearHandOvers(): void {
  try {
    const dir = folder();
    if (dir.exists) dir.delete();
  } catch {
    // nothing to clear, or the system holds a file open: the next export tries again
  }
}

export async function handOver(file: ExportFile): Promise<HandOver> {
  clearHandOvers();
  const dir = folder();
  dir.create({ intermediates: true, idempotent: true });
  const out = new File(dir, file.name);
  out.create({ overwrite: true });
  out.write(new TextEncoder().encode(file.text));
  if (Platform.OS === "android") {
    try {
      await Sharing.shareAsync(out.uri, { mimeType: file.mime, dialogTitle: file.name });
    } finally {
      setTimeout(clearHandOvers, ANDROID_READ_MS);
    }
    // Android's sheet resolves the same whether an app was picked or the sheet was closed: all that is known is that it was shown
    return "offered";
  }
  try {
    const result = await Share.share({ url: out.uri, title: file.name });
    return result.action === Share.dismissedAction ? "dismissed" : "shared";
  } finally {
    clearHandOvers();
  }
}
