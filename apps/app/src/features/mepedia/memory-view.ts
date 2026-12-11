/**
 * Memory (Mepedia → the settings button, and Settings → Data controls → Memory settings): the one page that holds a person's say over what
 * their Sylo keeps. This file is what the page shows of the facts themselves, worked out from Mepedia's source and its list's state: the
 * export, the way to forgetting them all, and how many are kept. Plain functions, so every row and every sentence can be read here and
 * checked without a screen. What the Sylo keeps from now on (the switches, the topics left out) is ./keeping/view.
 *
 *   hasMemory(source)                 // whether the page has anything to hold: its button and its row are drawn only then
 *   factsView(source, state, name)    // Your facts: Export your facts · Forget everything · how many are kept
 *
 * THE NUMBER is of the facts as your Sylo has them now (`keptCount`): the list as read on an open connection, every page of it or
 * your Sylo's own total. Anything else (a first read on its way, not connected, sealed, an older Sylo, a read that failed) is no number
 * at all: never one last read, never one counted from a part.
 *
 * WHAT THESE WORDS MAY SAY, and no more (each is what Mepedia's own pages already say):
 * - the facts are what your Sylo keeps about you;
 * - the export is a file of those facts, made on this device, and is not an export of the whole account;
 * - forgetting everything is of those facts, on a page of its own that asks first.
 * They never say that anything is exported, wiped or deleted but those facts; that a fact is gone everywhere, gone from backups, that
 * nothing of it is left or that it can't come back; anything about a pod, keys or sealing; or that the AI model never had a fact. What
 * forgetting does is said by the page that forgets, before its hold, and nowhere here.
 *
 * Every sentence is whole per case (no fragments glued round a number).
 */

import { plural, t } from "@lingui/core/macro";

import type { MepediaSource, NotedState } from "./noted/source";
import { atStart } from "./noted/view";

/** The page's address, in Mepedia's own stack. */
export const MEMORY_HREF = "/mepedia/memory" as const;
/** The page that forgets everything, which Memory's last row opens. */
export const FORGET_HREF = "/mepedia/forget" as const;

/** The page's name: the title it draws, and what a row that opens it is called from. */
export const memoryTitle = (): string => t`Memory`;

/** Whether a source has anything for the page to hold: the tab's own rule for its route (./noted/source), read from here by what opens the page. */
export { hasMemory } from "./noted/source";

/**
 * How many facts your Sylo keeps, where this device knows it now: the list as your Sylo has it, whole, or with older facts still to
 * load and your Sylo's own total for all of them. Undefined in every other case.
 */
export function keptCount(state: NotedState): number | undefined {
  if (state.status !== "ready" && state.status !== "loadingMore") return undefined;
  if (!state.more) return state.lines.length;
  return state.total !== undefined && state.total > state.lines.length ? state.total : undefined;
}

function keptWords(count: number, name: string): string {
  if (count === 0) return t`Nothing noted yet.`;
  const who = atStart(name);
  return plural(count, { one: `${who} keeps # fact about you.`, other: `${who} keeps # facts about you.` });
}

export type FactsView = {
  title: string;
  /** Mepedia's own export, under these words: what the file is, and isn't. */
  exports: { title: string; line: string };
  /** `disabled`: nothing is noted, so there is nothing to forget (its line says so). The row keeps its place either way. */
  forget: { href: typeof FORGET_HREF; title: string; line: string; hint: string; disabled: boolean };
  /** How many facts your Sylo keeps, in a sentence under the rows. Absent where this device doesn't know. */
  kept?: string;
};

/** Your facts, for a source that can forget (the export and the page that forgets belong to it, and to no other): undefined anywhere else. */
export function factsView(source: Pick<MepediaSource, "noted">, state: NotedState | undefined, name: string): FactsView | undefined {
  if (source.noted.does === undefined) return undefined;
  const count = state === undefined ? undefined : keptCount(state);
  const none = count === 0;
  return {
    title: t`Your facts`,
    exports: {
      title: t`Export your facts`,
      line: t`Your facts as a file, made on this device. Not your whole account.`,
    },
    forget: {
      href: FORGET_HREF,
      title: t`Forget everything ${name} noted`,
      line: none ? t`Nothing to forget.` : t`Every fact, after you confirm.`,
      hint: t`Opens a page that asks before forgetting every fact`,
      disabled: none,
    },
    ...(count === undefined ? {} : { kept: keptWords(count, name) }),
  };
}
