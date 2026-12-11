/**
 * Which pages count: the one rule every count and picture of pages reads (the Pages tab, the headline's "N new pages", the graph's caption and
 * nodes, the full-screen graph, the import's record). A sensitive fact "names no page" (growth/aggregate): a page whose every line is a sensitive
 * fact has its name only through hidden facts, so nothing that counts or draws pages names it, and a fact marked sensitive takes its page out of all
 * of them at once. The page itself is still there for its own screen, which says "One sensitive line stays out" (./view); this is about counting.
 *
 * Which lines are sensitive is the NOTES' word (`hiddenLines`): a build with a backend draws its pages without the sensitive mark on their lines
 * (`NotedPages.has.sensitive` is off, ./noted), so the page cannot say it itself. A line the page does mark counts too.
 *
 * Pure.
 */
import { YOU } from "../types";

import type { PageEntry } from "./source";

/** The ids of the lines (facts) marked sensitive, from whatever lists them: the notes, or the facts the tab reads off them. */
export type HiddenLines = ReadonlySet<string>;

export const NO_HIDDEN: HiddenLines = new Set();

/** The ids of the sensitive ones among `lines`. */
export function hiddenLines(lines: readonly { id: string; sensitive?: boolean }[] | undefined): HiddenLines {
  if (lines === undefined) return NO_HIDDEN;
  const ids = lines.filter((line) => line.sensitive === true).map((line) => line.id);
  return ids.length === 0 ? NO_HIDDEN : new Set(ids);
}

/** A page that holds lines, all of them hidden until shown. A page with no lines (an article alone) is not one; neither is yours. */
export function isHiddenPage(page: Pick<PageEntry, "id" | "lines">, hidden: HiddenLines = NO_HIDDEN): boolean {
  return page.id !== YOU && page.lines.length > 0 && page.lines.every((line) => line.sensitive === true || hidden.has(line.id));
}

/** The pages that count, in their order: the same list back where none is hidden. `keep` is a page that stays whatever it holds (the one a screen is about). */
export function countedPages(pages: readonly PageEntry[], hidden: HiddenLines = NO_HIDDEN, keep?: string): readonly PageEntry[] {
  return pages.some((page) => page.id !== keep && isHiddenPage(page, hidden)) ? pages.filter((page) => page.id === keep || !isHiddenPage(page, hidden)) : pages;
}
