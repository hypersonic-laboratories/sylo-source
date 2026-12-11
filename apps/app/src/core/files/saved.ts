// Which of the files a chat hears of are new downloads, for the line "Saved <name> to your Library" under the conversation. Local to this device:
// it reads the `file` frames the chat already gets (client protocol rule 770) and sends nothing.
//
//   const saved = newSavedFiles();
//   chat.onFiles((event) => { const note = saved.see(event, Date.now()); if (note) show(note); });
import type { FileRef } from "@sylo/protocol/client/files";

import type { FilesEvent } from "../chat/store.ts";

/**
 * What the line says: the file's id (it opens in the Library), its name, and whether it is saved yet: a file waiting for a key is lost with your Sylo's
 * storage until it is sealed (rule 773), so the line says it is not saved yet. The record is what the Library opens the file from before it has read its list.
 */
export type SavedFile = { readonly id: string; readonly name: string; readonly waiting: boolean; readonly file: FileRef };

/** A file kept longer ago than this is not news: a `file` frame also comes when an old file changes (its key arrives), or when this device first hears of it. */
export const SAVED_FRESH_MS = 5 * 60_000;

export type SavedFiles = {
  /** The note an event makes, if any: a download this device has not heard of that was kept just now. */
  see(event: FilesEvent, now: number): SavedFile | undefined;
};

export function newSavedFiles(): SavedFiles {
  const heard = new Set<string>();
  /** The files first heard while they waited for their key: when it comes, the line is said again, as saved. */
  const waiting = new Set<string>();

  /** Whether `file` is news: a file not heard of, or one heard waiting that is stored now. Remembers it either way. */
  const isNews = (file: FileRef): boolean => {
    const sealed = waiting.has(file.id) && !file.waiting;
    const news = !heard.has(file.id) || sealed;
    heard.add(file.id);
    if (file.waiting) {
      waiting.add(file.id);
    } else {
      waiting.delete(file.id);
    }
    return news;
  };

  return {
    see(event, now) {
      if (event.kind === "files_page") {
        for (const file of event.files ?? []) {
          heard.add(file.id);
        }
        return undefined;
      }
      if (event.kind !== "file" || !isNews(event.file)) {
        return undefined;
      }
      const { file } = event;
      const fresh = Date.parse(file.at) >= now - SAVED_FRESH_MS;
      return file.source.kind === "download" && fresh ? { id: file.id, name: file.name, waiting: file.waiting, file } : undefined;
    },
  };
}
