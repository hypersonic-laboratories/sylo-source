import { Directory, Paths } from "expo-file-system";
import { Platform } from "react-native";

import { sweepFolders } from "./discard-copy";

/** The folders the system pickers copy into under the app's cache (expo-document-picker and expo-image-picker name them). */
const PICKER_FOLDERS = ["DocumentPicker", "ImagePicker"] as const;

/** Deletes the picker copies earlier launches left behind (see `sweepFolders`). Nothing on the web, where no copy is made. */
export function sweepPickerCache(): void {
  if (Platform.OS === "web") return;
  sweepFolders(() => PICKER_FOLDERS.map((name) => new Directory(Paths.cache, name)));
}
