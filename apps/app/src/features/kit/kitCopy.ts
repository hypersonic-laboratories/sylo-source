/**
 * "Save a copy": the Kit's PDF through the system share sheet (Files, Notes, Passwords, print). The file holds the words, so it is written only
 * to the app's cache, under a random name, with complete file protection on iOS (readable only while the phone is unlocked), for the sheet to
 * read, and removed again as soon as it can be: at once on iOS, where the sheet has finished when the share resolves, and, on Android, whose
 * sheet resolves before a slow target has read it, after ten minutes (kitCopyLinger.ts), and not when the Kit screen closes. An app killed in between leaves it, and the next launch
 * sweeps it (`sweepKitCopy`). The person is warned before the sheet opens (COPY_WARNING in onboarding/kit/flow.ts).
 * The words are in the file and nowhere else: never logged, and nothing reports a failure with them in it.
 */
import { t } from "@lingui/core/macro";
import { Directory, Paths } from "expo-file-system";
import { Platform } from "react-native";

import { platformKit } from "@/core/device/platform-kit";
import { shareFile } from "@/ui/shareFile";
import { sweepAfterShare } from "./kitCopyLinger";
import { isKitCopy, kitCopyName } from "./kitCopyName";
import { kitPdf } from "./kitPdf";

/** Removes any copy this app left in its cache. */
export function sweepKitCopy(): void {
  try {
    for (const entry of new Directory(Paths.cache).list()) {
      if (!(entry instanceof Directory) && isKitCopy(entry.name)) entry.delete();
    }
  } catch {
    // nothing to remove, or nothing that can be: the cache is the system's to clear
  }
}

/** Shares the Kit as a PDF; false when the sheet could not be opened. */
export async function saveCopy(words: readonly string[]): Promise<boolean> {
  try {
    const protect = platformKit()?.protectFile;
    await shareFile(
      { name: kitCopyName(), mime: "application/pdf", bytes: kitPdf(words) },
      t`Sylo Emergency Kit`,
      protect === undefined ? undefined : (uri) => protect(uri),
    );
  } catch {
    sweepKitCopy();
    return false;
  }
  sweepAfterShare(Platform.OS, sweepKitCopy);
  return true;
}
