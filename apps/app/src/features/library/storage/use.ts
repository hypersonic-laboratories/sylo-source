/** The storage screens' reads of the app's own stores: the reading as a view, the library's items, an app's folder. */
import { useEffect, useMemo, useState } from "react";
import { MOCK } from "@/api";
import { useAppsRecord } from "@/apps/record";
import { useStorage } from "@/core/files/storage";
import { liveChat } from "@/features/chat/live-chat";
import { usePlan, usePlanStorage } from "@/features/settings/sparks";

import { useAppNames } from "../../hub/use-app-faces";
import { SLOW_AFTER } from "../library-store";
import { librarySource } from "../source";
import { useDriveItems } from "../store";
import type { LibraryItem } from "../types";
import { storageSilent } from "./dev";
import type { AppFolder } from "./folder";
import { type AppRow, appRowOf, canClear, installedIn, offersClear, readingView, type StorageView, unreadable } from "./model";

/** The storage as the screens draw it, or undefined before any reading (a signed-in build draws nothing from a number nobody read). */
export function useStorageView(): StorageView | undefined {
  const usage = useStorage((s) => s.usage);
  const sample = usePlanStorage();
  const plan = usePlan();
  const nameOf = useAppNames();
  return useMemo(() => readingView({ usage, sample, plan: plan?.name, mock: MOCK && !storageSilent(), nameOf }), [usage, sample, plan?.name, nameOf]);
}

/** Whether the reading has missed as often as the Library list does before it says it is slow, and there is still nothing to draw: the "couldn't read" state. */
export function useStorageUnreadable(view: StorageView | undefined): boolean {
  const misses = useStorage((s) => s.misses);
  return unreadable(view, misses, SLOW_AFTER);
}

/** The library's items, for the make-room list. */
export const useLibraryItems = (): readonly LibraryItem[] => useDriveItems();

/** Whether this Sylo can clear an app's data: where it cannot, no screen offers Clear. */
// the live build clears only where the connection takes app folders (change `app_folders`); the samples always can
export const canClearApps = (): boolean => canClear(librarySource) && (MOCK || liveChat()?.chat.takesAppFolders === true);

/** Whether to offer Clear on an app's folder. */
export const clearOffered = (row: Pick<AppRow, "total"> | undefined): boolean => canClearApps() && offersClear(row, librarySource);

/** An app's folder as this Sylo lists it, or undefined while it is read and where it cannot be (the app's size is still told from the reading). */
export function useAppFolder(app: string, now: number, readAgain?: unknown): AppFolder | undefined {
  const [folder, setFolder] = useState<AppFolder | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void librarySource.appFolder(app, now).then((f) => live && setFolder(f));
    return () => {
      live = false;
    };
    // `now` moves every minute and the folder's own words are not worth a read for it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app, readAgain]);
  return folder;
}

/**
 * The app page's folder for `id`: its row, an empty folder, or undefined for an app that is none of the person's (the page then says so). The person's apps
 * are their own record (apps/record.ts): a Hub app they added has a page though it keeps nothing, and one this build ships but they never added has none.
 * Once the page has seen the app keep something it stays a folder, so clearing it leaves it empty and not gone.
 */
export function useAppRow(view: StorageView | undefined, id: string): AppRow | undefined {
  const { entries } = useAppsRecord();
  const nameOf = useAppNames();
  const [seen, setSeen] = useState<string | undefined>(undefined);
  const listed = view?.apps.some((a) => a.id === id) === true;
  useEffect(() => {
    if (listed) setSeen(id);
  }, [listed, id]);
  return view ? appRowOf(view, id, (app) => installedIn(entries, app), seen === id, nameOf) : undefined;
}
