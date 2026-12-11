/**
 * Where "Download your data" writes its archive on the web (the desktop window too), and how it hands it over: the page gathers the
 * archive into a Blob a chunk at a time (a browser keeps a large Blob on disk, not in the page's memory), then downloads it, or on a phone
 * that can share files offers the share sheet, as Mepedia's notes export does (../../mepedia/noted/hand-over.web.ts). The same shape as
 * ./export-files.ts.
 *
 * Nothing is written anywhere on the web until the person saves the file themselves: emptying lets go of the parts and of the link made
 * for the download, a moment after it is used.
 */
import { tauriInvoke } from "@/core/desktop/hands.web";
import type { ExportFile, ExportFiles, HandOver, SavedAt } from "@/core/export/export-core";

/** Writes are gathered to this many bytes before they become a part of the Blob. */
const CHUNK = 1024 * 1024;

/** The files made since the last emptying: let go of when it comes. */
let made: WebFile[] = [];

export class WebFile implements ExportFile {
  #parts: Blob[] = [];
  #pending: Uint8Array[] = [];
  #pendingSize = 0;
  #blob: Blob | undefined;

  readonly sink = {
    append: async (bytes: Uint8Array): Promise<void> => {
      this.#pending.push(bytes.slice());
      this.#pendingSize += bytes.length;
      if (this.#pendingSize >= CHUNK) this.#flush();
    },
    read: async (offset: number, length: number): Promise<Uint8Array> => {
      this.#flush();
      return new Uint8Array(await new Blob(this.#parts).slice(offset, offset + length).arrayBuffer());
    },
  };

  async close(): Promise<void> {
    this.#flush();
    this.#blob = new Blob(this.#parts, { type: "application/zip" });
    this.#parts = [];
  }

  /** The whole file, once closed. */
  get blob(): Blob | undefined {
    return this.#blob;
  }

  drop(): void {
    this.#parts = [];
    this.#pending = [];
    this.#blob = undefined;
  }

  #flush(): void {
    if (this.#pendingSize === 0) return;
    this.#parts.push(new Blob(this.#pending as BlobPart[]));
    this.#pending = [];
    this.#pendingSize = 0;
  }
}

/** Lets go of every file made: nothing of them is kept in the page. */
export function clearExports(): void {
  for (const file of made) file.drop();
  made = [];
}

export const exportFiles: ExportFiles = {
  create: async () => {
    const file = new WebFile();
    made.push(file);
    return file;
  },
  handOver: async (file, name, mime): Promise<HandOver> => {
    const blob = (file as WebFile).blob;
    if (blob === undefined) throw new Error("the file isn't closed");
    const doc = new File([blob], name, { type: mime });
    // a desktop browser may have navigator.share too, but there a download is what "download" means
    const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
    if (touch && typeof navigator.canShare === "function" && navigator.canShare({ files: [doc] })) {
      try {
        await navigator.share({ files: [doc], title: name });
        return "shared";
      } catch (e) {
        // the person closed the sheet: nothing to do. Anything else falls through to a download
        if (e instanceof DOMException && e.name === "AbortError") return "dismissed";
      }
    }
    const url = URL.createObjectURL(doc);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return "downloaded";
  },
  // Only the desktop app's window can say where its web view put the file, and show it: its two commands take no path (src-tauri/src/saved_download.rs).
  saved: async (since): Promise<SavedAt | undefined> => {
    const answer = await tauriInvoke()?.("saved_file", { since });
    if (typeof answer !== "object" || answer === null || Reflect.get(answer, "ok") !== true) return undefined;
    const [name, folder, manager] = ["name", "folder", "manager"].map((key) => Reflect.get(answer, key));
    return typeof name === "string" && typeof folder === "string" && typeof manager === "string" ? { name, folder, manager } : undefined;
  },
  reveal: async (): Promise<boolean> => {
    const answer = await tauriInvoke()?.("saved_reveal", {});
    return typeof answer === "object" && answer !== null && Reflect.get(answer, "ok") === true;
  },
  clear: clearExports,
  clearLater: clearExports,
};
