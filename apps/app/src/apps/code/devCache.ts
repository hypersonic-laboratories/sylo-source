/**
 * Dev only: a web launch with a scripted host (`?fixture=`, which has no sign-in) opens the app's cache over an encrypted shelf of its own (the web login's: a
 * non-extractable AES-GCM key kept in IndexedDB, core/companion/companion-cache.ts), so a headless picture of Remote can show the cache at work: the lines
 * painted before a read, the place kept across a reload. The shelf and its seal are the real ones; nothing else about a launch changes, and no build but a
 * development one on the web ever calls it.
 */
import { Platform } from "react-native";

import { openCacheSealedAtRest } from "@/core/cache/cache";
import { atRestUnder, indexedDbCacheKeys } from "@/core/companion/companion-cache";
import { browserIndexedDb, browserSubtle } from "@/core/companion/session-key";

/** Once per page: a second open under a codec of its own would let go of the shelf the first one loaded (core/cache/shelf.ts), and with it the writes. */
let opening: Promise<void> | undefined;
export function openDevCache(): Promise<void> {
  opening ??= openOnce();
  return opening;
}

async function openOnce(): Promise<void> {
  if (!__DEV__ || Platform.OS !== "web") return;
  const subtle = browserSubtle();
  if (subtle === undefined) return;
  const key = await indexedDbCacheKeys(browserIndexedDb()).ensure({ account: "dev", grant: "dev" }, subtle, Date.now());
  await openCacheSealedAtRest({ owner: "web.dev.dev", atRest: atRestUnder(subtle, key) });
}
