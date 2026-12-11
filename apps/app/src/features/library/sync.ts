/**
 * Keeping the Library and the storage bar at what your Sylo says (client protocol rules 767 to 780), for as long as a screen that shows them is on.
 *
 *   useStorageRead()    // `usage_get` when the screen opens, and again until it answers
 *   useLibrarySync()    // that, and the Library's read: Files and documents on open, again until they answer (./reader.ts)
 *   useLibraryPull()    // a pull to refresh: the list read again now, its spinner turning until the read answers
 *
 * The list is also read before any screen asks, as soon as the connection takes Files, and a file or a document your Sylo keeps, writes or deletes lands in
 * it as it comes (./link.ts, linked by the chat). The sample-data build asks nobody over a connection: it keeps its samples, and reads its sample storage once.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { MOCK } from "@/api";
import { useStorage } from "@/core/files/storage";
import { libraryReader, refreshNow, storageRead, storageReader } from "./warm";

/** Whether the storage the plan shows is a reading (your Sylo's own) or, in the sample-data build, the sample: a screen draws no bar from the plan's sample before one. */
export const useStorageKnown = (): boolean => useStorage((s) => s.usage !== undefined) || MOCK;

export function useStorageRead(): void {
  useEffect(() => {
    if (!MOCK) return storageReader.hold();
    // the sample-data build asks nobody over a connection: its samples answer the same ask once (./sample-source.ts)
    void storageRead();
    return undefined;
  }, []);
}

export function useLibrarySync(): void {
  useEffect(() => {
    if (MOCK) {
      void storageRead();
      return;
    }
    const releaseStorage = storageReader.hold();
    const releaseList = libraryReader.hold();
    return () => {
      releaseStorage();
      releaseList();
    };
  }, []);
}

/** A pull to refresh on the list: `refreshing` for a RefreshControl, and `onRefresh` that reads the list and the storage again now. One pull at a time. */
export function useLibraryPull(): { refreshing: boolean; onRefresh: () => void } {
  const [refreshing, setRefreshing] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const onRefresh = useCallback(() => {
    if (busy.current) return;
    busy.current = true;
    setRefreshing(true);
    void refreshNow().finally(() => {
      busy.current = false;
      if (mounted.current) setRefreshing(false);
    });
  }, []);
  return { refreshing, onRefresh };
}
