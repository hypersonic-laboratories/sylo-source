/**
 * The sample-data build's lines: every line on the sample pages (../store), as the list of lines draws them. Nothing here is reachable
 * from a build with a backend (./use-noted picks by `MOCK`, which is never true in a shipped app).
 *
 * A sample line is a page's fact: who wrote it comes from its source (your own words and corrections are yours, a line brought in from
 * another app says which, the rest your Sylo kept), and when from the source's time. Who or what it is about is its page: the page's
 * name and kind, as one subject (a line on your own page is about nothing but you, so names none). Sensitive lines stay out, as they
 * stay hidden on their pages until you choose to see them. The lines come a page at a time, as a real source's will.
 */
import { IMPORTED } from "../refs";
import { type Fact, type Page, YOU } from "../types";

import type { NotedLine, NotedSource, NotedState, NotedSubject } from "./source";
import { aboutProblem } from "./subjects";

/** The page a line is on, as the one subject it names; none on your own page (every line is about you already), or for a name a note's subject can't have. */
function aboutOf(page: Page): { about?: readonly NotedSubject[] } {
  if (page.id === YOU) return {};
  const about = [{ name: page.name.trim(), kind: page.kind }];
  return aboutProblem(about) === undefined ? { about } : {};
}

/** Lines shown at first, and added by each "older" step. */
export const SAMPLE_PAGE = 20;

function lineOf(page: Page, fact: Fact): NotedLine {
  const { source } = fact;
  const id = `${page.id}/${fact.id}`;
  const about = aboutOf(page);
  if (source.kind === "you") {
    return { id, text: fact.text, at: source.at, by: "you", ...(source.was === undefined ? {} : { changed: source.at }), ...about };
  }
  if (source.kind === "app" && source.item === IMPORTED) {
    return { id, text: fact.text, at: source.at, by: "import", from: source.app, batch: `${source.app}-${source.at}`, ...about };
  }
  return { id, text: fact.text, at: source.at, by: "sylo", ...about };
}

/** Every line on the pages that isn't sensitive, newest first; lines of one moment keep the order of their ids, so two reads agree. */
export function sampleLines(pages: readonly Page[]): NotedLine[] {
  return pages
    .flatMap((page) => page.facts.filter((fact) => !fact.sensitive).map((fact) => lineOf(page, fact)))
    .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The sample pages, as the source reads them: the sample store, or a stand-in for it. */
export interface SamplePages {
  subscribe(listener: () => void): () => void;
  getPages(): readonly Page[];
}

/** The sample store's lines as a source: always read, a page at a time, and changed whenever the sample pages are. */
export class SampleNoted implements NotedSource {
  readonly #pages: SamplePages;
  readonly #listeners = new Set<() => void>();
  #shown = SAMPLE_PAGE;
  #from: readonly Page[] | undefined;
  #all: readonly NotedLine[] = [];
  #state: NotedState | undefined;

  constructor(pages: SamplePages) {
    this.#pages = pages;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    const leave = this.#pages.subscribe(listener);
    return () => {
      this.#listeners.delete(listener);
      leave();
    };
  };

  readonly getState = (): NotedState => {
    const pages = this.#pages.getPages();
    if (pages !== this.#from) {
      this.#from = pages;
      this.#all = sampleLines(pages);
      this.#state = undefined;
    }
    this.#state ??= { status: "ready", lines: this.#all.slice(0, this.#shown), more: this.#all.length > this.#shown };
    return this.#state;
  };

  readonly loadMore = (): void => {
    if (!this.getState().more) return;
    this.#shown += SAMPLE_PAGE;
    this.#state = undefined;
    for (const listener of [...this.#listeners]) listener();
  };

  /** The samples are on the device: there is nothing to read again. */
  readonly refresh = (): Promise<void> => Promise.resolve();
}
