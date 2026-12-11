/**
 * The sticker book in this build: which of the features a sticker's source names this build has (release.ts), the places a locked
 * sticker's action can take the person, the dev states' loader, and which source the book reads (the pretend or the live one). Kept apart from ./book.ts, which is pure and takes these as
 * arguments, so its tests choose any build.
 *
 *   loadDevStickers("new");     // /sylo?section=stickers&state=new: the pretend book, and this device's opened ones to match
 */
import { stickerFor } from "@sylo/protocol/client/stickers";

import { MOCK } from "@/api/config";
import { RELEASE } from "@/release";

import { type BuildHas, bookView, buildShows, type GoHas, openedWith } from "./book";
import { useBookSeen } from "./book-seen";
import { loadPretend, PRETEND_STATES, type PretendState, pretendSource } from "./pretend";
import { seenCountsOf } from "./progress";
import { useProgressSeen } from "./progress-seen";

/** What this build has, for the locked stickers it shows and their actions. */
export const BUILD_HAS: BuildHas & GoHas = Object.freeze({
  connectors: RELEASE.settings.connectors,
  autonomy: true,
  wallet: true,
  computerUse: RELEASE.computerUse,
  mepedia: RELEASE.tabs.mepedia,
  feed: RELEASE.tabs.feed,
  // the sample-data build has no account to make words for (Settings hides the row there too)
  recoveryWords: !MOCK && RELEASE.settings.recoveryWords,
});

/** Whether this build shows sticker `id` when it is locked. */
export function shownHere(id: string): boolean {
  const sticker = stickerFor(id);
  return !!sticker && buildShows(sticker.source, BUILD_HAS);
}

/** Whether a pretend book has been loaded (the sample-data build's start, or a dev state). */
let started = false;

/** Dev: whether `state` names a pretend book. */
export function isPretendState(state: string | undefined): state is PretendState {
  return !!state && (PRETEND_STATES as readonly string[]).includes(state);
}

/** A dev state was loaded: the book reads the pretend source from then on, in any build (`?state=` on the Stickers section). */
let devState = false;

/**
 * Dev: load a pretend book (`?state=empty|some|all|new`), with this device's opened ones to match, and where its progress fills from: the
 * book as it was before the stickers not yet opened here (`new`: the ring and two shelves climb by the two earned today; the others still).
 */
export function loadDevStickers(state: PretendState) {
  started = true; // a dev state wins over the sample-data build's own start
  devState = true;
  const opened = loadPretend(state, shownHere);
  useBookSeen.getState().set(opened);
  const book = pretendSource.read();
  const before = { ...book, earned: book.earned.filter((each) => opened.includes(each.id)) };
  useProgressSeen.getState().set(seenCountsOf(bookView(before, new Set(), BUILD_HAS)));
}

/** Whether the book reads the pretend source: the sample-data build, or a dev build once a dev state was loaded. Any other reads the live one. */
export function readsPretend(): boolean {
  return MOCK || (__DEV__ && devState);
}

/**
 * The sample-data build opens on a pretend book of its own, once. What this device opened stays as it was, and the stickers the book was
 * looked through for are added to it (./book.ts openedWith): a fresh device dotted every sticker, where the book has none to show.
 */
export function startPretendOnce() {
  if (started || !MOCK) return;
  started = true;
  const opened = loadPretend("some", shownHere);
  const seen = useBookSeen.getState();
  seen.set(openedWith(seen.opened, opened));
}
