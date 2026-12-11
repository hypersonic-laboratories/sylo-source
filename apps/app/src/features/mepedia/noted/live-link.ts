/**
 * The app's one live source for Mepedia, and its link to the session's chat.
 *
 *   const unlink = linkNotes(chat);   // session/SessionBridge.tsx, beside the chat's own link and the runs'
 *   liveMepedia                       // ./use-noted.ts hands it to the screens wherever the build isn't the sample-data one
 *   livePages                         // the pages the notes make (../pages/noted), on the same list, each with its article where it has one
 *   liveArticles                      // the pages your Sylo keeps, their articles (../pages/live), beside the notes
 *   liveWritten                       // the two met: each page your Sylo keeps found among the pages the notes make (../pages/articles)
 *
 * The notes and the pages your Sylo keeps open on what the last launch kept, sealed (../cached), until their own read is whole: `KeptNoted` and
 * `KeptArticles` are a `LiveNoted` and a `LivePages` in every other respect.
 *
 * It outlives the screens, as the chat's connection does: a correction sent just before the tab is left is still answered, and the
 * words kept for a put-back are still let go on time. Unlinking (a sign-out, another account) lets go of everything it holds.
 */
import { newId } from "@/core/platform/random";

import { KeptArticles } from "../cached-articles";
import { KeptNoted } from "../cached-noted";
import { liveDreams } from "../dreams/live-link";
import { liveKeeping } from "../keeping/live-link";
import { ArticlePages } from "../pages/articles";
import { DRAWN, keyedPageIds } from "../pages/derive";
import { pageKey } from "../pages/key";
import type { PagesLink } from "../pages/live";
import { NotedPages } from "../pages/noted";
import { liveRebuild } from "../rebuild/live-link";
import { LiveSources, type SourcesLink } from "../sources/live";
import { factsSaidBy } from "../words";

import { clearHandOvers, handOver } from "./hand-over";
import type { NotesLink } from "./live";
import type { MepediaSource } from "./source";

export const liveNoted = new KeptNoted({ newId, handOver });

/** The sources the notes cite, beside them, over the same chat (../sources/live). */
export const liveSources = new LiveSources({ newId });

let keyed: ((key: string) => string) | undefined;
/** A page's id, keyed with this device's own key (../pages/key), read once, when the first page is worked out. */
export const livePageId = (key: string): string => {
  keyed ??= keyedPageIds(pageKey());
  return keyed(key);
};

/** The pages your Sylo keeps (their articles), beside the notes, over the same chat (../pages/live). */
export const liveArticles = new KeptArticles({ newId });

/**
 * Each page your Sylo keeps, found among the pages your notes make by its subject: read when a page is shown, edited, removed, and the
 * latest changed read ahead, as many as the globe draws, so a page with an article shows its lead on the globe and in the index before it
 * is opened, and one your Sylo writes in the background shows without a restart.
 */
export const liveWritten = new ArticlePages(liveArticles, { idOf: livePageId, readAhead: DRAWN });

/** What the person would like to be called (set by `linkNotes`): a fact said of them by it is read as theirs. */
let personNow: (() => string | undefined) | undefined;

/**
 * The pages your notes make, over the same list: worked out on the device, with the list for what is done to a note (../pages/noted), and
 * each with the article your Sylo keeps for its subject, where it keeps one.
 */
export const livePages = new NotedPages(liveNoted, {
  idOf: livePageId,
  articles: liveWritten,
  unreadable: (error) => unreadArticles?.(error),
  person: () => personNow?.(),
});

/** Where an article this device couldn't read is told (the session's error reporting, set by `linkNotes`): its page is drawn from its notes. */
let unreadArticles: ((error: unknown) => void) | undefined;

/**
 * A build with a backend: the list of notes, the pages worked out from who or what they are about (no sample encyclopedia: `hasPages`
 * is the samples'), lines brought in as notes your Sylo keeps, and the person's own setting for what it keeps (../keeping/live-link).
 */
export const liveMepedia: MepediaSource = {
  noted: liveNoted,
  hasPages: false,
  pages: livePages,
  brings: liveNoted,
  keeping: liveKeeping,
  rebuild: liveRebuild,
  dreams: liveDreams,
  articles: liveArticles,
  sources: liveSources,
};

/**
 * Links `chat`'s notes for as long as it is the session's. Returns the unlink.
 *
 * An exported file holds a person's notes. One left in the cache (the app closed with the share sheet up, or before Android's wait was
 * over) goes when a session starts and when it ends, so it never outlasts the session that made it by more than the app's next start.
 * `unread`: where an article this device couldn't read is told, content-free (the session's error reporting).
 */
export function linkNotes(chat: NotesLink & PagesLink & SourcesLink, unread?: (error: unknown) => void, person?: () => string | undefined): () => void {
  unreadArticles = unread;
  personNow = person;
  factsSaidBy(person);
  clearHandOvers();
  liveNoted.link(chat);
  liveArticles.link(chat);
  liveSources.link(chat);
  return () => {
    liveNoted.unlink(chat);
    liveArticles.unlink(chat);
    liveSources.unlink(chat);
    liveWritten.letGo();
    clearHandOvers();
    unreadArticles = undefined;
    personNow = undefined;
    factsSaidBy(undefined);
  };
}
