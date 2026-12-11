/**
 * What the Journal says when a read of it comes to nothing: calm, first person, never a code or a blame. Every reason leaves the journal as it
 * was, and all but `unsupported` can be asked again, so a line says what it is and the screen gives the way to try once more.
 */

import { t } from "@lingui/core/macro";
import type { JournalWhy } from "./types";

export type Calm = {
  title: string;
  line: string;
  /** Whether asking again can help. */
  again: boolean;
};

/** Where there is nothing to show: the journal's first page didn't come. */
export function listCalm(why: JournalWhy): Calm {
  switch (why) {
    case "offline":
      return { title: t`You’re offline`, line: t`My journal shows here once you’re back.`, again: true };
    case "locked":
      return { title: t`My journal is sealed`, line: t`It shows here once I open.`, again: true };
    case "busy":
      return { title: t`I’m busy for a moment`, line: t`My journal shows here as soon as I’m free.`, again: true };
    case "unsupported":
      return { title: t`My journal isn’t here yet`, line: t`It shows up once I’m updated.`, again: false };
    case "unknown":
    case "unavailable":
      return { title: t`I can’t open my journal right now`, line: t`Try again in a moment.`, again: true };
  }
}

/** Under a day that couldn't list its entries, or under the list when the next days didn't come: one muted line. */
export function partCalm(why: JournalWhy, part: "day" | "earlier"): string {
  const what = part === "day" ? t`this day` : t`earlier days`;
  switch (why) {
    case "offline":
      return t`You’re offline. I’ll show ${what} once you’re back.`;
    case "locked":
      return t`I’m sealed for now, so I can’t show ${what} yet.`;
    case "busy":
      return t`I’m busy for a moment. Try ${what} again soon.`;
    case "unsupported":
    case "unknown":
    case "unavailable":
      return t`I couldn’t open ${what}. Try again in a moment.`;
  }
}

/** A run that couldn't be shown. */
export function runCalm(why: JournalWhy): Calm {
  switch (why) {
    case "unknown":
      return { title: t`I can’t find that any more`, line: t`It’s past the days I keep.`, again: false };
    case "offline":
      return { title: t`You’re offline`, line: t`What I did shows here once you’re back.`, again: true };
    case "locked":
      return { title: t`I’m sealed for now`, line: t`What I did shows here once I open.`, again: true };
    case "busy":
      return { title: t`I’m busy for a moment`, line: t`What I did shows here as soon as I’m free.`, again: true };
    case "unsupported":
      return { title: t`This isn’t here yet`, line: t`It shows up once I’m updated.`, again: false };
    case "unavailable":
      return { title: t`I can’t show that right now`, line: t`Try again in a moment.`, again: true };
  }
}
