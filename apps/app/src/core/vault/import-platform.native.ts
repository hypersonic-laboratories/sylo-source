// The phone's own chooser for an export file (expo-document-picker), which copies the pick into the app's cache, and deleting that copy
// (expo-file-system) once the crypto core has read it. The web build takes import-platform.ts: Metro picks this file on iOS and Android.
import { getDocumentAsync } from "expo-document-picker";
import { File } from "expo-file-system";
import type { ImportPlatform } from "./import-file.ts";

/** The CSV types the managers' exports come as; some systems name none, so any file may be picked and the core reads its header. */
const CSV_TYPES = ["text/csv", "text/comma-separated-values", "application/csv", "text/plain", "*/*"];

export function phoneImportPlatform(): ImportPlatform {
  return {
    pick: async () => {
      const result = await getDocumentAsync({ type: CSV_TYPES, copyToCacheDirectory: true, multiple: false });
      const [asset] = result.canceled ? [] : result.assets;
      return asset === undefined ? undefined : { uri: asset.uri };
    },
    discard: async (uri) => {
      const copy = new File(uri);
      if (copy.exists) {
        copy.delete();
      }
    },
  };
}
