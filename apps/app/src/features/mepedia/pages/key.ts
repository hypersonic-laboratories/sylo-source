/**
 * This device's own key for a page's id (./derive `keyedPageIds`): made at random the first time a page is worked out, kept on the device,
 * and never sent. With it a page keeps one route on this device across reloads; without it nobody can match a route that reaches a
 * report or a browser's history against a list of names.
 *
 * It sits beside the app's other settings on the device, not in the keychain: anyone who can read this device's storage can open the page
 * itself, and the key guards only routes that leave the device.
 */
import { newId } from "@/core/platform/random";
import { kv } from "@/state/storage";

const KEY = "sylo.mepedia.pageKey";

/** The key made this session, where none could be read: the same one for the rest of it, kept or not. */
let made: string | undefined;

/**
 * The key: the one kept, or one made now and kept. Storage cleared since makes a new one, and the routes made before lead to no page
 * ("This page isn't here anymore"). Storage that can't be read or written (a browser that blocks it) doesn't stop the pages: they get a
 * key for this session alone, and their routes last as long as it does.
 */
export function pageKey(): string {
  try {
    const kept = kv.getString(KEY);
    if (kept !== undefined && kept !== "") return kept;
  } catch {
    // unreadable: the session's own key, below
  }
  made ??= `${newId()}${newId()}`;
  try {
    kv.set(KEY, made);
  } catch {
    // unwritable: the session's key still holds for the session
  }
  return made;
}
