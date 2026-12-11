/**
 * The Library kept warm for as long as the connection lives (features/chat/link.ts calls `linkLibrary`): the list is read when the connection says it
 * takes Files, so the first tap on the Library finds it, and a file or a document kept, written or deleted on any device lands in it whether or not the
 * screen is open. The Library is a tab that stays mounted: it is fed by what your Sylo says, never only by the read its first open began.
 *
 * What the first read asks of your Sylo: Files are sealed under a key the device hands over when asked (a sub-intent for the `files` scope, which
 * the device signs without asking the person). Your Sylo asks for it only when something reads Files, so the read is what sets the hand-over going, and
 * it answers `no_keys` (and the reader asks again) until the key is in. Asking at connect rather than at the first tap moves that wait out of the way.
 */
import type { ChatStore } from "@/core/chat/store";
import { onFilesKeysAnswered } from "../../core/files/files";

import type { LibraryEvent } from "./library-store";
import type { Reader } from "./reader";

/** The part of the chat the Library listens to. */
export type LibraryChat = Pick<ChatStore, "takesFiles" | "subscribe" | "onFiles" | "onDocuments" | "onAccounts">;

/** How long after the connection takes Files the prefetch waits: the chat's own first draw comes first. */
export const PREFETCH_MS = 1_200;

export type LinkDeps = {
  reader: Reader;
  storage: Reader;
  apply: (event: LibraryEvent) => void;
  after: (ms: number, run: () => void) => () => void;
};

/** Starts keeping the Library at what your Sylo says, on `chat`. Returns how to stop. */
export function linkLibrary(chat: LibraryChat, deps: LinkDeps): () => void {
  let was = false;
  let wait: (() => void) | undefined;
  const check = () => {
    const now = chat.takesFiles;
    if (now && !was) {
      // the connection came (or came again): read now when a screen waits for it, a moment later when none does
      wait?.();
      const go = () => {
        wait = undefined;
        deps.reader.poke();
        deps.storage.poke();
      };
      if (deps.reader.held()) go();
      else wait = deps.after(PREFETCH_MS, go);
    }
    was = now;
  };
  const stopSub = chat.subscribe(check);
  const stopEvents = chat.onFiles((event) => {
    // a file kept or deleted, on this device or another, changes the list and the bytes in use
    const heard: LibraryEvent | undefined =
      event.kind === "file"
        ? { kind: "file", file: event.file }
        : event.kind === "file_gone"
          ? { kind: "file_gone", id: event.id }
          : event.kind === "folder"
            ? { kind: "folder", folder: event.folder }
            : event.kind === "folder_gone"
              ? { kind: "folder_gone", id: event.id }
              : undefined;
    if (heard === undefined) return;
    deps.apply(heard);
    deps.storage.poke();
  });
  // a document your Sylo wrote, changed or deleted (the chat's `sylo doc`, a routine, a task): the same, for the documents the list holds
  const stopDocuments = chat.onDocuments((event) => {
    const heard: LibraryEvent | undefined =
      event.kind === "artifact"
        ? { kind: "document", artifact: event.artifact }
        : event.kind === "artifact_gone"
          ? { kind: "document_gone", id: event.id }
          : undefined;
    if (heard !== undefined) deps.apply(heard);
  });
  // the request for the Files key closes, a yes or a no (rule 104): a read refused for want of it goes again now, not at the next of its tries
  const stopKeys = onFilesKeysAnswered(chat, () => {
    deps.reader.poke();
    deps.storage.poke();
  });
  check();
  return () => {
    stopSub();
    stopEvents();
    stopDocuments();
    stopKeys();
    wait?.();
    deps.reader.stop();
    deps.storage.stop();
  };
}
