/**
 * The Library's readers and their link to the app (features/chat/link.ts calls `linkLibraryToApp`): the parts ./link.ts and ./sync.ts take, made of the
 * app's stores.
 */

import type { ChatStore } from "@/core/chat/store";
import { refreshStorage, useStorage } from "@/core/files/storage";

import { type LinkDeps, linkLibrary } from "./link";
import { createReader, type Reader } from "./reader";
import { librarySource } from "./source";
import { useLibrary } from "./store";

/** Reads the storage into the plan (core/files/storage): true when it has a reading. */
export async function storageRead(): Promise<boolean> {
  await refreshStorage(() => librarySource.usage());
  return useStorage.getState().usage !== undefined;
}

const after = (ms: number, run: () => void) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/** The list's reader and the storage's: shared by the prefetch and by every screen that shows them (./sync.ts `useLibrarySync`). */
export const libraryReader: Reader = createReader({ after, now: Date.now, read: () => useLibrary.getState().refresh() });
export const storageReader: Reader = createReader({ after, now: Date.now, read: storageRead });

/**
 * Reads the list again now, and the storage bar with it, for a pull to refresh: true when the list was read. A read that did not answer (the connection is
 * not open) goes on being tried by the reader, as a screen's first one is, so the pull is never the only thing that heals it.
 */
export async function refreshNow(): Promise<boolean> {
  storageReader.poke();
  const read = await useLibrary.getState().refresh();
  if (!read) libraryReader.poke();
  return read;
}

const app: LinkDeps = { reader: libraryReader, storage: storageReader, apply: (event) => useLibrary.getState().apply(event), after };

/** Keeps the Library at what your Sylo says on `chat`, for as long as the connection lives. Returns how to stop. */
export function linkLibraryToApp(chat: ChatStore): () => void {
  return linkLibrary(chat, app);
}
