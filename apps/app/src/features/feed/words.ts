/** The words for a list that can't show posts, and for the empty one. `{name}` is the name the person gave their Sylo. */

import { t } from "@lingui/core/macro";
import { FEED_DEFAULT_BRIEF, feedWhyFallback } from "@sylo/protocol/client/feed";
import type { FeedPhase } from "./shape";

export type FeedStateWords = { title: string; lede?: string; action?: string };

/** What a phase says when it has no posts to show. Loading and ready say nothing (bones and posts do). */
export function stateWords(phase: FeedPhase, name: string, setup?: string): FeedStateWords | null {
  switch (phase) {
    case "empty":
      return { title: t`Nothing here yet`, lede: t`${name} writes new posts as the day goes. Ask for one now.`, action: t`Update now` };
    case "locked":
      return { title: t`Your feed is waiting`, lede: t`Your feed is locked until one of your devices opens ${name}. Open it and the posts will come.` };
    case "offline":
      return { title: t`You're offline`, lede: t`Your feed shows again when you're back online.` };
    case "unavailable":
      return { title: t`Your feed isn't here yet`, lede: t`${name} can't write you a feed on this connection yet. It will show up here when it can.` };
    case "busy":
      return { title: t`Couldn't load your feed right now.`, action: t`Try again` };
    case "ended":
      return {
        title: t`Your feed isn't available here`,
        lede: setup ?? t`This device can't reach your Sylo any more. Sign in again, or update Sylo, to see your feed.`,
      };
    default:
      return null;
  }
}

/** The one quiet line over the list while a pull to refresh looks for new posts, and over the first post's bones when the feed has none yet. */
export const REFRESHING = () => t`Refreshing…`;
/** The refresh button of the web build (the phones pull the page down). */
export const REFRESH_LABEL = () => t`Refresh feed`;
export const REFRESH_HINT = () => t`Looks for new posts now.`;
export const FIRST_POSTS = () => t`Getting your first posts…`;
/**
 * What a pull ends with over a feed that has posts and gained none. The app is not told whether your Sylo looked and found nothing or the update could not
 * finish, so this says no more than that: no "up to date", no time. It names no cadence: a pull may be asked again soon, and the app also looks by itself when it opens.
 */
export const NOTHING_NEW = () => t`Nothing new right now. Pull again in a little while.`;
/** What a pull ends with when the update never came back in time, with the one way to ask again (the line's action). */
export const REFRESH_TIMED_OUT = () => t`Couldn't finish refreshing.`;
export const TRY_AGAIN = () => t`Try again`;
/** What a pull answers when it found some new posts but fewer than a whole edition: the rest of what you follow has nothing new yet. */
export const EVERYTHING_NEW = () => t`That's everything new for now.`;
export const JUST_UPDATED = () => t`Just updated. Give it a moment, then pull again for more.`;
/** What a pull answers when the hour's or the day's pulls are used. */
export const TOO_MANY_PULLS = () => t`That's a lot of refreshes. Try again in a while.`;
/** What a pull answers when the person's Sparks, or the account's day, cannot pay for it. */
export const OUT_OF_SPARKS = () => t`Your Sylo has used what it can spend for now. Try again later.`;

/**
 * The lines of a post's body, one paragraph each: the inbox brief is a line a mail, and run together on a phone five mails read as one paragraph. A body of
 * one line (every written post) is one paragraph, so nothing else changes.
 */
export function bodyLines(body: string): string[] {
  const lines = body.split("\n").filter((line) => line.trim() !== "");
  return lines.length > 0 ? lines : [body];
}

/**
 * A post's reason as it is drawn: the three the feed writes itself when the planner gave none are English in the stored post, so they are drawn in the app's
 * language; any other reason (written by the model, in the person's language) is shown as it is.
 */
export function whyText(text: string): string {
  const fallback = feedWhyFallback(text);
  switch (fallback?.kind) {
    case "local":
      return t`I picked this because it is happening where you are.`;
    case "day":
      return t`I picked this to round out your feed with what is happening today.`;
    case "notes": {
      const subject = fallback.subject;
      return t`I picked this because ${subject} is in your notes.`;
    }
    default:
      return text;
  }
}

/** The brief a new feed starts with, as the sheet fills it: the starting words are drawn in the app's language; the person's own words are never changed. */
export function briefShown(text: string | undefined, edited: boolean): string | undefined {
  return text === FEED_DEFAULT_BRIEF && !edited ? t`Useful global or local news and areas of interest for me` : text;
}
