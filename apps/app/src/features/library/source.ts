/**
 * Where the Library gets what your Sylo keeps and what it can do to it: one Library, two sources. A signed-in build asks your Sylo over the connection
 * (./live-source.ts: files_list, file_get, file_delete, usage_get, and the documents' own asks); the sample-data build answers from samples
 * (./sample-source.ts). The choice is made here, once. `MOCK` is never true in a shipped app (api/config.ts), so nothing sample is reachable there.
 */
import { MOCK } from "@/api";
import type { BodyAnswer } from "@/core/chat/documents";
import type { ThumbWire } from "@/core/chat/thumb-wire";
import type { DriveUsage } from "@/core/files/drive-usage";
import type { BytesAnswer, Expected } from "@/core/files/files";
import type { LibrarySourceApi } from "./library-store";
import { liveSource } from "./live-source";
import type { AppFolder } from "./storage/folder";

export type LibrarySource = LibrarySourceApi & {
  /** The storage in use and the plan's limit, with the five parts and the apps when your Sylo sends them, or undefined when it cannot be read now. */
  usage: () => Promise<DriveUsage | undefined>;
  /** An app's sealed folder: its biggest files and how many it keeps; undefined where this Sylo cannot list them (the app's size is still told from `usage`). */
  appFolder: (app: string, now: number) => Promise<AppFolder | undefined>;
  /** Clears an app's data (its files, saved items and settings). Absent where this Sylo cannot, and the screens then offer no Clear. Resolves the bytes it freed (your Sylo's own count, never a guess from the screen), or undefined when it was not done. */
  clearApp?: (app: string) => Promise<{ freed: number } | undefined>;
  /** A stored file's bytes, whole: checked against `expect` (the size and hash the list gave), and let go of when `signal` aborts. */
  bytes: (id: string, options?: { expect?: Expected; signal?: AbortSignal }) => Promise<BytesAnswer>;
  /** A file past 10 MiB as one `Blob` of the browser's own store, read by piece and checked against its size and SHA-256 before it is handed on (the web's Save and Share; absent elsewhere). */
  blob?: (
    id: string,
    ref: { size: number; sha256: string },
    options?: { signal?: AbortSignal; onProgress?: (read: number, total: number) => void },
  ) => Promise<{ kind: "blob"; blob: Blob } | Extract<BytesAnswer, { kind: "refused" }>>;
  /** The Library's stored thumbnails on the open connection, or undefined when there is none (the samples; signed out). */
  thumbWire: () => ThumbWire | undefined;
  /** A document's words. */
  documentBody: (id: string) => Promise<BodyAnswer>;
  /** Calls `opened` each time the connection opens again to documents or to Files (rule 444: what couldn't be had then is asked for again). Returns the stop. */
  onOpen: (kind: "documents" | "files", opened: () => void) => () => void;
};

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const sample = __DEV__ && MOCK ? (require("./sample-source") as typeof import("./sample-source")) : undefined;
export const librarySource: LibrarySource = sample?.sampleSource ?? liveSource;
