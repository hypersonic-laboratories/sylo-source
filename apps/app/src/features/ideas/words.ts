/** The words Ideas says around the list, in your Sylo's own voice, as the cards are. */

import { plural, t } from "@lingui/core/macro";
import type { IdeasPhase } from "./shape";

export type IdeasStateWords = { title: string; lede?: string; action?: string };

/** What a phase says when it has no ideas to show. */
export function stateWords(phase: IdeasPhase, soon?: string): IdeasStateWords | null {
  switch (phase) {
    case "empty":
      // `soon`: when the next look is hours away at most (a round that came to nothing is tried again), so "tomorrow" would be wrong
      if (soon !== undefined) return { title: t`Nothing yet`, lede: t`I'll look for ideas again ${soon}.` };
      return { title: t`Nothing new today`, lede: t`I look for new ideas each morning. The next ones will be here tomorrow.` };
    case "offline":
      return { title: t`You're offline`, lede: t`Your ideas show again when you're back online.`, action: t`Try again` };
    default:
      return null;
  }
}

/** What the list says while your Sylo writes ideas, with none to show yet and with some already there. */
export const WRITING = {
  get first() {
    return t`Thinking of ideas for you…`;
  },
  get more() {
    return t`Thinking of more ideas for you…`;
  },
};

/** How soon the next look for ideas counts as "soon" rather than tomorrow: hours, in ms. */
export const SOON_MS = 6 * 3_600_000;

/** "in about 10 minutes" or "in about 2 hours": how long until the next look for ideas, from `nextAt` and now (both in ms). */
export function inAbout(nextAt: number, now: number): string {
  const minutes = Math.max(1, Math.ceil((nextAt - now) / 60_000));
  if (minutes < 60) return plural(minutes, { one: "in about # minute", other: "in about # minutes" });
  const hours = Math.round(minutes / 60);
  return plural(hours, { one: "in about # hour", other: "in about # hours" });
}

/** The line over the list while offline with ideas from earlier. */
export const offlineLine = (when: string) => t`You're offline. These ideas were read ${when}.`;

/** The card a new person sees over the list: where ideas come from, and one way to make them better. */
export const SHARPER = {
  get title() {
    return t`I'll get sharper as I learn about you`;
  },
  get lede() {
    return t`Tell me what you're working on and the ideas here start to fit.`;
  },
  get action() {
    return t`Tell me about a project`;
  },
};

/** What that button puts in the composer. */
export const sharperDraft = () => t`I've got a project I'd like help with.`;

/** What a thumb or a turn down on a starter says. Starters are the app's own and nothing of them reaches your Sylo, so these promise nothing about later ideas. */
export const STARTER_WORDS = {
  get dismissed() {
    return t`Gone from your list.`;
  },
  get liked() {
    return t`Got it.`;
  },
};

/** What each way of leaving the list says, once. */
export const WORDS = {
  get took() {
    return t`Moved to Chat.`;
  },
  get dismissed() {
    return t`Got it. I'll suggest fewer like this.`;
  },
  get liked() {
    return t`Got it. I'll suggest more like this.`;
  },
};
