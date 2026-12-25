/**
 * The Library on this phone, as the app holds it: ./library-store.ts with the app's parts. The sample-data build starts from the samples (mock.ts) and
 * reads nothing; a signed-in build starts empty with its first read on its way, and reads what your Sylo keeps (./source.ts).
 *
 *   useLibrary.getState().remove(['f…'])    // moved to Trash at once, with Undo in the Toast
 *   useLibrary.getState().undo()            // every one back exactly where it was
 *   useLibrary.getState().keep(item)        // Save to Library (a chat card's), at the top
 */

import { useMemo } from "react";
import { useStore } from "zustand";

import { MOCK } from "@/api";
import { clockNow } from "@/features/things/time";

import { keepLibrary } from "./cached";
import { buildTree, type DriveTree } from "./drive-tree";
import { createLibraryStore, type LibraryState } from "./library-store";
import { librarySource } from "./source";
import { dropThumb } from "./thumb/thumbs";
import type { LibraryItem } from "./types";

export type { LibraryUndo } from "./library-store";
export { trashedLine } from "./trash";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const buildLibrary = __DEV__ ? (require("./mock") as typeof import("./mock")).buildLibrary : () => [];
const buildSampleFolders = __DEV__ ? (require("./sample-folders") as typeof import("./sample-folders")).buildSampleFolders : () => [];

const library = createLibraryStore({
  initial: MOCK ? buildLibrary(clockNow()) : [],
  initialFolders: MOCK ? buildSampleFolders("default") : [],
  folders: buildSampleFolders,
  loading: !MOCK,
  samples: MOCK,
  source: librarySource,
  build: (set, now) => buildLibrary(now, set),
  now: clockNow,
  gone: dropThumb,
});

/** The store as a hook, with the vanilla store's `getState` and `setState` beside it, as the app's other stores have. */
export const useLibrary = Object.assign(<T>(select: (state: LibraryState) => T): T => useStore(library, select), {
  getState: library.getState,
  setState: library.setState,
  subscribe: library.subscribe,
  isGone: library.isGone,
});

// a signed-in build keeps the list your Sylo sent in the device's sealed cache, and draws it at once on the next launch (the sample build never does)
if (!MOCK) keepLibrary(useLibrary);

// dev: the store on the web's window, so a headless film can delete and undo on a known frame
if (__DEV__ && typeof window !== "undefined") (window as unknown as { __library?: typeof useLibrary }).__library = useLibrary;

/** The Drive's own items: what an app keeps in its own folder is looked at there (Storage, Apps), never listed with the person's files. */
export function useDriveItems(): readonly LibraryItem[] {
  const all = useLibrary((s) => s.items);
  return useMemo(() => all.filter((i) => i.remote?.app === undefined), [all]);
}

/** The person's folders read as a tree: rebuilt only when the list changes. */
export function useDriveTree(): DriveTree {
  const folders = useLibrary((s) => s.folders);
  return useMemo(() => buildTree(folders), [folders]);
}

/** One item by id (its page). */
export function useLibraryItem(id: string | undefined): LibraryItem | undefined {
  return useLibrary((s) => s.items.find((i) => i.id === id) ?? s.trash.files.find((i) => i.id === id));
}
