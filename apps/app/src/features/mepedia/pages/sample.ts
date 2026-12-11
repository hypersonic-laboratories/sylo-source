/**
 * The sample-data build's pages: the sample store's encyclopedia (../store) as a `PagesSource`, with every part a page can have and
 * everything the sample pages let you do to them. Nothing here is reachable from a build with a backend (../noted/use-noted picks by
 * `MOCK`, which is never true in a shipped app).
 *
 * A sample page is handed over as it is kept: its facts are its lines (each dated by its source), its links carry what the other page
 * is to it, and its lead, picture, infobox rows, loops, relevance and draft come with it. Two things are worked out here because every
 * source says them its own way: when anything last happened with the page, and the two lines a card shows under its name.
 */
import type { Thing } from "@/features/things/types";

import type { Page } from "../types";
import { factCount } from "../words";

import type { PageEntry, PagesDoes, PagesHas, PagesSource, PagesState, PagesThings } from "./source";

/** The sample store, as the source reads and changes it: the store itself, or a stand-in for it. */
export interface SampleStore {
  subscribe(listener: () => void): () => void;
  get(): { pages: readonly Page[]; loading: boolean; undoable: { id: number; pageId: string; message: string } | null };
  forget(pageId: string, factId: string): void;
  forgetPage(pageId: string): void;
  undo(): void;
  dismissUndo(): void;
  /** Dev: stands the store on another set of sample pages. */
  load(set: string): void;
}

/** The sample things, as the source reads them. */
export interface SampleThings {
  subscribe(listener: () => void): () => void;
  getThings(): readonly Thing[];
}

/** The sample pages have every part. */
export const SAMPLE_HAS: PagesHas = Object.freeze({
  lead: true,
  infobox: true,
  photos: true,
  roles: true,
  relationLabels: true,
  sources: true,
  // a written article's references: the sample pages have none (no `article`), so this draws nothing for them
  citations: true,
  history: true,
  sensitive: true,
  relevance: true,
  loops: true,
  talk: true,
  export: true,
});

/** When anything last happened with a sample page: a line learned or changed, a line used, its picture kept. */
function lastInteraction(page: Page): number {
  let at = page.updatedAt;
  for (const fact of page.facts) {
    at = Math.max(at, fact.source.at);
    for (const use of fact.used ?? []) at = Math.max(at, use.at);
  }
  if (page.photo) at = Math.max(at, page.photo.source.at);
  return at;
}

/** A sample page as the screens read it. The card's last line is the lead's news: its second sentence when the first only says who it is. */
export function sampleEntry(page: Page): PageEntry {
  const { facts, ...rest } = page;
  return {
    ...rest,
    lines: facts.map((fact) => ({ ...fact, at: fact.source.at })),
    at: lastInteraction(page),
    // the sample has no weighing of its own, so how much a page matters is how relevant its lines are: the globe dims what matters little
    importance: Math.round(page.relevance * 100),
    second: `${page.role} · ${factCount(facts.length)}`,
    preview: (page.lead[1] ?? page.lead[0])?.text ?? "",
  };
}

export class SamplePages implements PagesSource {
  readonly has = SAMPLE_HAS;
  readonly noun = "line" as const;
  readonly samples = true;
  readonly things: PagesThings;
  readonly does: PagesDoes;
  readonly devLoad: (set: string) => void;
  readonly #store: SampleStore;
  /** A page that didn't change keeps the entry it was given, so a change to one page redraws that page's rows and no other's. */
  readonly #entries = new WeakMap<Page, PageEntry>();
  #from: ReturnType<SampleStore["get"]> | undefined;
  #state: PagesState | undefined;

  constructor(store: SampleStore, things: SampleThings) {
    this.#store = store;
    this.things = things;
    this.does = {
      forget: (pageId, lineId) => store.forget(pageId, lineId),
      forgetPage: (pageId) => store.forgetPage(pageId),
      undo: () => store.undo(),
      dismissUndo: () => store.dismissUndo(),
    };
    this.devLoad = (set) => store.load(set);
  }

  readonly subscribe = (listener: () => void): (() => void) => this.#store.subscribe(listener);

  readonly getState = (): PagesState => {
    const from = this.#store.get();
    if (this.#state !== undefined && this.#from !== undefined) {
      const was = this.#from;
      if (was.pages === from.pages && was.loading === from.loading && was.undoable === from.undoable) return this.#state;
    }
    this.#from = from;
    const pages = from.pages.map((page) => {
      let entry = this.#entries.get(page);
      if (entry === undefined) {
        entry = sampleEntry(page);
        this.#entries.set(page, entry);
      }
      return entry;
    });
    // the list keeps its identity while only the Undo changes, as the store's own list does
    const kept = this.#state !== undefined && same(this.#state.pages, pages) ? this.#state.pages : pages;
    this.#state = { pages: kept, loading: from.loading, ...(from.undoable ? { undoable: from.undoable } : {}) };
    return this.#state;
  };
}

function same(one: readonly PageEntry[], other: readonly PageEntry[]): boolean {
  return one.length === other.length && one.every((entry, at) => entry === other[at]);
}
