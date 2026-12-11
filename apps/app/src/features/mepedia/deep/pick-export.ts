/**
 * Lets the person choose their export: the system's file chooser (expo-document-picker; on the web, the browser's), one file or several (the
 * Claude export comes as a few zips), and hands each back as a random-access source (./sources), never read whole here.
 *
 *   if (CAN_PICK_EXPORT) const picked = await pickExport();   // { kind: "files", files, done } · { kind: "cancelled" } · { kind: "failed" }
 *
 * - Nothing is listed, opened or read beyond what the person chose; no folder is asked for, and nothing is logged: not a name, not a size.
 * - A phone hands this app a copy of each chosen file in the app's cache; `done()` closes the handles and deletes those copies, and is to be
 *   called once the reading is over, whatever came of it. On the web the browser hands over the files themselves and `done` has nothing to do.
 * - The chooser's module is required inside the call, so a binary without it never fails to load the screen; `CAN_PICK_EXPORT` says whether
 *   this one has it.
 */
import { requireOptionalNativeModule } from "expo";
import { File } from "expo-file-system";
import { Platform } from "react-native";

import { fromBrowserFile, fromHandle } from "./sources";
import type { ByteSource } from "./zip";

export type PickedExport = { kind: "files"; files: ByteSource[]; done: () => void } | { kind: "cancelled" } | { kind: "failed" };

type Chooser = Pick<typeof import("expo-document-picker"), "getDocumentAsync">;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const theChooser = (): Chooser => require("expo-document-picker") as typeof import("expo-document-picker");

export const CAN_PICK_EXPORT = Platform.OS === "web" || !!requireOptionalNativeModule("ExpoDocumentPicker");

/** What a browser's chooser lists: the zip, the JSON, a Hermes session file. A phone's lists everything, the reading says what it can't use. */
export const EXPORT_ACCEPT = ".zip,.json,.jsonl,application/zip,application/json";

export async function pickExport(chooser: () => Chooser = theChooser): Promise<PickedExport> {
  const copies: File[] = [];
  const handles: { close(): void }[] = [];
  const done = () => {
    for (const handle of handles.splice(0)) {
      try {
        handle.close();
      } catch {
        // already closed
      }
    }
    for (const copy of copies.splice(0)) {
      try {
        if (copy.exists) copy.delete();
      } catch {
        // the system holds it open, or it is already gone: the cache is the system's to clear
      }
    }
  };
  try {
    const result = await chooser().getDocumentAsync({
      type: Platform.OS === "web" ? EXPORT_ACCEPT.split(",") : "*/*",
      multiple: true,
      copyToCacheDirectory: true,
      base64: false,
    });
    if (result.canceled || result.assets.length === 0) return { kind: "cancelled" };
    const files: ByteSource[] = [];
    for (const asset of result.assets) {
      if (Platform.OS === "web") {
        if (asset.file === undefined) {
          done();
          return { kind: "failed" };
        }
        files.push(fromBrowserFile(asset.file));
        continue;
      }
      const copy = new File(asset.uri);
      copies.push(copy);
      const handle = copy.open();
      handles.push(handle);
      files.push(fromHandle(asset.name ?? "export", copy.size, handle));
    }
    return { kind: "files", files, done };
  } catch {
    done();
    return { kind: "failed" };
  }
}
