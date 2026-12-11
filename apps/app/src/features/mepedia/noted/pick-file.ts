/**
 * Lets the person choose one file to bring lines in from, and reads its text: the system's own file chooser (expo-document-picker;
 * on the web, the browser's).
 *
 *   if (CAN_PICK_FILE) const picked = await pickText();   // { kind: "text", text, data } · { kind: "cancelled" } · { kind: "failed", why }
 *
 * - One file, the one the person chose. Nothing else is listed, opened or read, and no folder is asked for.
 * - A phone hands this app a copy of the chosen file in the app's cache: that is how the system's chooser gives access to it. The copy
 *   is read once and deleted before this returns, whatever came of the reading. On the web the browser hands over the file itself,
 *   nothing is written, and the address made for it is let go.
 * - The text goes back to the caller and is kept nowhere here. Nothing is logged: not the text, not the file's name.
 * - A file larger than `FILE_MAX_BYTES`, or one that isn't text, is refused whole, in words (./import-view), never cut to fit. How
 *   large it is is asked before any of it is read: the chooser's word for it, the browser's, and on a phone the copy's own size, since
 *   some places a file can come from give the chooser no size at all. Whichever is largest counts.
 * - `data` says the file was handed over as a data file (JSON, by its type or the end of its name): the reading then takes it as this
 *   app's own export or as nothing (./import-lines). The name is looked at for that and kept nowhere.
 * - The chooser offers text, Markdown and JSON files (JSON for this app's own "Export notes" file); what a phone's chooser lets
 *   through by those names varies, so what counts is the reading: bytes that aren't text are refused whatever the file is called.
 * - The chooser's module is required inside the call, so a binary without it never fails to load the screen, and `CAN_PICK_FILE` says
 *   whether this one has it: where it doesn't, the screen offers no file (features/chat/cards/requests/FileCard does the same).
 */
import { requireOptionalNativeModule } from "expo";
import { File } from "expo-file-system";
import { Platform } from "react-native";

export type PickedText =
  | { kind: "text"; text: string; data: boolean }
  | { kind: "cancelled" }
  | { kind: "failed"; why: "file_too_big" | "file_not_text" | "file_unreadable" };

/** The chooser: the one call this file makes of it. */
type Chooser = Pick<typeof import("expo-document-picker"), "getDocumentAsync">;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const theChooser = (): Chooser => require("expo-document-picker") as typeof import("expo-document-picker");

/** Whether this build can open a file chooser at all. */
export const CAN_PICK_FILE = Platform.OS === "web" || !!requireOptionalNativeModule("ExpoDocumentPicker");

/** The largest file read: far more than the most lines an import takes could fill. */
export const FILE_MAX_BYTES = 1024 * 1024;

const TYPES = ["text/plain", "text/markdown", "text/x-markdown", "application/json"];
// a browser goes by the file's ending as well, which is how it knows a Markdown file
const WEB_TYPES = [".txt", ".md", ".markdown", ".json", ...TYPES];

/** Whether what was read is text: no byte that isn't, and nothing that couldn't be read as UTF-8. */
export function isText(text: string): boolean {
  return !text.includes("\u0000") && !text.includes("\ufffd");
}

/** `chooser` loads the system's chooser; it is given only by a test, which hands in its own. */
export async function pickText(chooser: () => Chooser = theChooser): Promise<PickedText> {
  let copy: File | undefined;
  let address: string | undefined;
  try {
    const result = await chooser().getDocumentAsync({
      type: Platform.OS === "web" ? WEB_TYPES : TYPES,
      multiple: false,
      copyToCacheDirectory: true,
      base64: false,
    });
    const asset = result.canceled ? undefined : result.assets[0];
    if (asset === undefined) return { kind: "cancelled" };
    if (Platform.OS === "web") address = asset.uri;
    else copy = new File(asset.uri);
    if (Math.max(asset.size ?? 0, asset.file?.size ?? 0, copy?.size ?? 0) > FILE_MAX_BYTES) return { kind: "failed", why: "file_too_big" };
    const data = asset.mimeType === "application/json" || /\.json$/i.test(asset.name ?? "");
    let text: string;
    if (asset.file !== undefined) text = await asset.file.text();
    else if (copy !== undefined) {
      const bytes = await copy.bytes();
      if (bytes.byteLength > FILE_MAX_BYTES) return { kind: "failed", why: "file_too_big" };
      text = new TextDecoder().decode(bytes);
    } else return { kind: "failed", why: "file_unreadable" };
    if (text.length > FILE_MAX_BYTES) return { kind: "failed", why: "file_too_big" };
    return isText(text) ? { kind: "text", text, data } : { kind: "failed", why: "file_not_text" };
  } catch {
    return { kind: "failed", why: "file_unreadable" };
  } finally {
    if (address !== undefined && address.startsWith("blob:")) URL.revokeObjectURL(address);
    try {
      if (copy?.exists) copy.delete();
    } catch {
      // the system holds it open, or it is already gone: the cache is the system's to clear, and nothing more is written to it here
    }
  }
}
