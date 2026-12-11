/**
 * What the tab draws, as plain data: the facts and pages the app holds (use-data.ts reads them from the sources; a dev world and the tests
 * make them up), where each fact stands (./pipeline), the sources the facts came from, and the update job, if one runs. Everything else in
 * the tab is a function of this and of what the person has picked.
 */
import type { PageEntry } from "../pages/source";
import type { TabFact, UpdateJob } from "./pipeline";

/** One row of the Sources list: the shared row's words (sources/view `sourceRow`) and where a press goes. */
export type TabSourceRow = { id: string; emoji: string; quote?: string; title: string; pieces: string[]; label: string; onPress?: () => void };

export type TabData = {
  /** What your Sylo is called, for the sentence ("Pip learned 143 facts about you …"). */
  name: string;
  now: number;
  pages: readonly PageEntry[];
  facts: readonly TabFact[];
  /** Pages with no article yet: the next update writes them. Empty where the source does not say. */
  unwritten: ReadonlySet<string>;
  /** A source's row for the facts of the period that rest on it; none for a source the list does not hold. */
  sourceRow: (id: string, facts: number, last: number) => TabSourceRow | undefined;
  /** The build lists its sources: the Sources list is there. */
  hasSources: boolean;
  /** A source's name, for a fact's small print. */
  sourceTitle: (id: string) => string | undefined;
  /** The update now running (or just done), where the source reports one. */
  job: UpdateJob | null;
  /** Writes one page's waiting facts onto it now (the page's Update), where the source can. */
  updatePage?: (id: string) => void;
};

/**
 * Nothing yet: what the tab stands on while it says something instead of drawing (the first read on its way, an empty Mepedia), so the same
 * list is on screen before and after the data comes, and iOS's large title keeps the scroll view it found when the screen first drew.
 */
export function emptyTabData(now: number): TabData {
  return {
    name: "",
    now,
    pages: [],
    facts: [],
    unwritten: new Set(),
    sourceRow: () => undefined,
    hasSources: false,
    sourceTitle: () => undefined,
    job: null,
  };
}
