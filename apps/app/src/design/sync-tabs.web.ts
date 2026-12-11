/**
 * Another tab or window of the app (the web, and the desktop app's windows, one origin) changed what is chosen about the look: this one reads it again.
 * The two stores are kept whole on every change, so a tab that had not heard of another's choice wrote its own old values back over it at its next
 * change (a mode, a highlight or a panel setting chosen in one tab came back as it was after a reload), while the pictures kept beside them were already
 * shared (features/settings/background/keep.ts): the two halves disagreed.
 *
 * Read again, a store writes what it read back unchanged, and the browser tells other tabs only of a value that changed: no echo between them.
 */
import { useLook } from "../state/look";
import { useThemePreference } from "./theme";

/** The keys the stores are kept under (react-native-mmkv's web build: `<instance>\<key>` in localStorage, state/storage.ts). */
export const TAB_KEYS = { theme: "sylo\\sylo.theme", look: "sylo\\sylo.look" } as const;

type Followed = { persist: { rehydrate: () => Promise<void> | void; getOptions: () => { version?: number } } };

/** What a storage event for `key` reads again, or nothing for a key that is not the look's. */
export function storeFor(key: string | null): Followed | null {
  if (key === TAB_KEYS.theme) return useThemePreference;
  if (key === TAB_KEYS.look) return useLook;
  return null;
}

/**
 * Written by this bundle's version of the store. A tab still on an older bundle (or a newer one) keeps its own: reading the other's would migrate and
 * write it back, and the two would answer each other for ever. Its choices reach this tab at its next start.
 */
export function sameVersion(written: string | null, version: number | undefined): boolean {
  try {
    return (JSON.parse(written ?? "null") as { version?: number } | null)?.version === (version ?? 0);
  } catch {
    return false;
  }
}

export function followOtherTabs(): () => void {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return () => undefined;
  const heard = (e: StorageEvent) => {
    // (null: another tab cleared the whole storage, as a sign-out wipe does; that tab reloads, and this one reads it at its own next start)
    const store = storeFor(e.key);
    if (store === null || !sameVersion(e.newValue, store.persist.getOptions().version)) return;
    void store.persist.rehydrate();
  };
  window.addEventListener("storage", heard);
  return () => window.removeEventListener("storage", heard);
}
