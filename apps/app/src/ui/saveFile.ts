/**
 * A file out of the app and into the person's own storage: Save to Files on iOS and Android (the system folder picker, the file written into the
 * folder they choose), Download on the web and the desktop app (the browser saves it).
 *
 *   const out = await saveFile({ name: "Report.pdf", mime: "application/pdf", bytes });   // { kind: "saved", where, name } | dismissed | failed
 *   savedLine(out)                                                                          // "Saved Report.pdf to Downloads"
 *
 * One home for it: the Library's items (features/library/files.ts) and a document's reader (features/chat/cards/artifacts/documentExport.ts) both
 * save through here, so a name that is taken, a folder that is the Files app's root and a cancelled picker are handled once.
 */
import { t } from "@lingui/core/macro";
import { Directory } from "expo-file-system";
import { Platform } from "react-native";

import { downloadType } from "@/core/files/kind";

import type { SharedFile } from "./shareFile";

const WEB = Platform.OS === "web";

export type SaveOutcome = { kind: "saved"; where: string; name: string } | { kind: "dismissed" } | { kind: "failed" };

/** What the button is called here: the web has no folder to pick, it downloads. */
export const SAVE_LABEL = WEB ? "Download" : "Save to Files";

/** The same in the person's language; the constant above is the English id, so a screen that draws it calls this (and `useLanguageUpdates()`). */
export const saveLabel = (): string => (WEB ? t`Download` : t`Save to Files`);

function splitName(name: string): [string, string] {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
}

/**
 * The folder's own name ("Downloads"), from its address (Android's tree addresses end "primary:Download").
 * The Files app's root on iOS lives in a folder called "File Provider Storage": it's "On My iPhone".
 */
function folderName(dir: Directory): string {
  const raw = decodeURIComponent(dir.uri.replace(/\/$/, ""));
  const last = raw.split(/[/:]/).filter(Boolean).pop();
  if (last === "File Provider Storage") return Platform.OS === "ios" && Platform.isPad ? t`On My iPad` : t`On My iPhone`;
  return last ?? t`the folder you chose`;
}

/** The web: the browser saves the file (its own download bar says where). A page or a drawing is saved as bytes, never typed as a document it would open. */
export function downloadFile(file: SharedFile): SaveOutcome {
  try {
    const url = URL.createObjectURL(new Blob([file.blob ?? (file.bytes as BlobPart)], { type: downloadType(file.mime) }));
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return { kind: "saved", where: t`Downloads`, name: file.name };
  } catch {
    return { kind: "failed" };
  }
}

/** Native: the folder picker, then the file written into the folder you chose (a new name if one's taken). `make` runs after the pick, so a closed picker costs nothing. */
export async function saveFile(file: SharedFile | (() => Promise<SharedFile | null>)): Promise<SaveOutcome> {
  if (WEB) {
    const made = typeof file === "function" ? await file().catch(() => null) : file;
    return made ? downloadFile(made) : { kind: "failed" };
  }
  let dir: Directory;
  try {
    dir = await Directory.pickDirectoryAsync();
  } catch {
    // closed without choosing a folder
    return { kind: "dismissed" };
  }
  try {
    const made = typeof file === "function" ? await file() : file;
    if (!made) return { kind: "failed" };
    const [stem, ext] = splitName(made.name);
    for (let n = 1; n <= 20; n++) {
      const name = n === 1 ? made.name : `${stem} ${n}${ext}`;
      try {
        const out = dir.createFile(name, made.mime);
        out.write(made.bytes);
        return { kind: "saved", where: folderName(dir), name };
      } catch (e) {
        // a file of that name is already there: try the next name; anything else is a failure
        if (!/exist/i.test(String(e))) throw e;
      }
    }
    return { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}

/** The toast line for a save: "Saved Montreal receipts.pdf to Downloads", "Couldn’t save it. Try again." */
export function savedLine(o: SaveOutcome): string | null {
  if (o.kind === "saved") {
    const { name, where } = o;
    return WEB ? t`Downloaded ${name}` : t`Saved ${name} to ${where}`;
  }
  if (o.kind === "failed") return t`Couldn’t save it. Try again.`;
  return null;
}
