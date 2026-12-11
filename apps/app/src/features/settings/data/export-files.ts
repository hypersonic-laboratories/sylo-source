/**
 * Where "Download your data" writes its archive on a phone, and how it hands it over: a file in a folder of the app's cache that holds
 * nothing else, written as the archive is assembled (a little at a time, through one handle, so the account is never held whole), then
 * the system share sheet with it, as Mepedia's notes export does (../../mepedia/noted/hand-over.ts). The web twin is ./export-files.web.ts.
 *
 *   const core = new ExportCore(exportFiles);
 *
 * The file holds the whole account in the clear, so it doesn't stay: the folder is emptied before each export, after the sheet closes, on a
 * cancel or a failure, and when a session starts or ends (./live-download `linkDownload`). On Android the sheet says closed as soon as an
 * app is picked, while that app may still be reading the file, so there the folder is emptied a while later (`clearLater`), or before the
 * next export, whichever comes first; that wait is a timer of the app's, so with the app behind another it runs when the app is next in front,
 * and a session's start or end empties it whatever. Nothing here is logged.
 */
import { Directory, File, type FileHandle, FileMode, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { Platform, Share } from "react-native";

import type { ExportFile, ExportFiles, HandOver } from "@/core/export/export-core";

/** The cache folder the archive is written to, and nothing else is. */
const FOLDER = "account-export";
/** Android: how long the app picked in the sheet gets to read the file before it goes. */
const ANDROID_READ_MS = 2 * 60_000;
/** Writes are gathered to this many bytes before they go to the file: one call to the file system per chunk, not per message. */
const CHUNK = 256 * 1024;

function folder(): Directory {
  return new Directory(Paths.cache, FOLDER);
}

/** The files open now: emptying the folder closes each first, and drops what it hadn't written yet. */
const open = new Set<NativeFile>();
/** Android's wait for the app picked to read the last export: the next emptying, or the next export, ends it. */
let waiting: ReturnType<typeof setTimeout> | undefined;

/** Empties the export folder: whatever an earlier export left goes, and a handle a cancel or a failure left open is closed. */
export function clearExports(): void {
  if (waiting !== undefined) {
    clearTimeout(waiting);
    waiting = undefined;
  }
  for (const file of open) file.discard();
  open.clear();
  try {
    const dir = folder();
    if (dir.exists) dir.delete();
  } catch {
    // nothing to clear, or the system holds the file open: the next export, or the next session, tries again
  }
}

/** A file being written through one handle: appends gathered into chunks, and read back from where they lie. */
class NativeFile implements ExportFile {
  readonly file: File;
  readonly #handle: FileHandle;
  #pending: Uint8Array[] = [];
  #pendingSize = 0;
  /** What the file holds so far, the pending chunk not counted. */
  #written = 0;
  #closed = false;

  constructor(file: File) {
    this.file = file;
    this.#handle = file.open(FileMode.ReadWrite);
    open.add(this);
  }

  readonly sink = {
    append: async (bytes: Uint8Array): Promise<void> => {
      if (this.#closed) throw new Error("the export's file is gone");
      this.#pending.push(bytes.slice());
      this.#pendingSize += bytes.length;
      if (this.#pendingSize >= CHUNK) this.#flush();
    },
    read: async (offset: number, length: number): Promise<Uint8Array> => {
      if (this.#closed) throw new Error("the export's file is gone");
      this.#flush();
      this.#handle.offset = offset;
      return this.#handle.readBytes(length);
    },
  };

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#flush();
    this.#closed = true;
    open.delete(this);
    this.#handle.close();
  }

  /** Lets go of the file without writing what is still gathered: the folder is about to be emptied. */
  discard(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#pending = [];
    this.#pendingSize = 0;
    try {
      this.#handle.close();
    } catch {
      // closed already: the emptying goes on
    }
  }

  #flush(): void {
    if (this.#pendingSize === 0) return;
    const chunk = new Uint8Array(this.#pendingSize);
    let at = 0;
    for (const part of this.#pending) {
      chunk.set(part, at);
      at += part.length;
    }
    this.#handle.offset = this.#written;
    this.#handle.writeBytes(chunk);
    this.#written += chunk.length;
    this.#pending = [];
    this.#pendingSize = 0;
  }
}

export const exportFiles: ExportFiles = {
  create: async (name) => {
    // an earlier export's wait ends here: the folder was emptied before this one began, and must not be under it
    if (waiting !== undefined) {
      clearTimeout(waiting);
      waiting = undefined;
    }
    const dir = folder();
    dir.create({ intermediates: true, idempotent: true });
    const file = new File(dir, name);
    file.create({ overwrite: true });
    return new NativeFile(file);
  },
  handOver: async (file, name, mime): Promise<HandOver> => {
    const { uri } = (file as NativeFile).file;
    if (Platform.OS === "android") {
      await Sharing.shareAsync(uri, { mimeType: mime, dialogTitle: name });
      // Android's sheet resolves the same whether an app was picked or the sheet was closed: all that is known is that it was shown
      return "offered";
    }
    const result = await Share.share({ url: uri, title: name });
    return result.action === Share.dismissedAction ? "dismissed" : "shared";
  },
  clear: clearExports,
  clearLater: () => {
    if (waiting !== undefined) clearTimeout(waiting);
    waiting = setTimeout(clearExports, ANDROID_READ_MS);
  },
};
