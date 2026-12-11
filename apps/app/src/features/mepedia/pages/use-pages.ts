/**
 * The hooks Mepedia's pages screens read a `PagesSource` with (./source):
 *
 *   const { pages, loading, undoable, partial } = usePages(source);   // every page, held to the parts the source has (./view `held`)
 *   const things = usePageThings(source);                    // the things its pages' open loops are; none where it has no loops
 *
 * The pages a screen reads here are the only pages it reads: a field of a part the source says it hasn't never reaches a screen.
 */
import { useEffect, useMemo, useSyncExternalStore } from "react";

import { liveChat } from "@/features/chat/live-chat";
import type { Thing } from "@/features/things/types";

import { namedPages } from "../own-names";
import { sendPending } from "../pictures";
import { useOwnNames } from "../use-own-names";
import type { PageEntry, PagesArticles, PagesSource, PagesState, PagesUndo, WrittenStanding } from "./source";
import { held, pageThings } from "./view";

export function usePages(source: PagesSource): {
  pages: readonly PageEntry[];
  loading: boolean;
  undoable: PagesUndo | undefined;
  partial: PagesState["partial"];
} {
  const state = useSyncExternalStore(source.subscribe, source.getState, source.getState);
  const names = useOwnNames();
  // your own two pages are drawn under the names held now, so a rename redraws them at once
  const pages = useMemo(() => namedPages(held(state.pages, source.has), names), [state.pages, source.has, names]);
  // a picture chosen for a page your Sylo had not written yet goes to it once the page has its id
  useEffect(() => {
    sendPending(liveChat()?.chat ?? null, pages);
  }, [pages]);
  return { pages, loading: state.loading, undoable: state.undoable, partial: state.partial };
}

/** One page by its id, held as `usePages` holds them. */
export function usePage(source: PagesSource, id: string | undefined): PageEntry | undefined {
  return usePages(source).pages.find((page) => page.id === id);
}

const NO_THINGS: readonly Thing[] = [];
const never = () => () => undefined;
const none = () => NO_THINGS;

export function usePageThings(source: PagesSource): readonly Thing[] {
  const things = pageThings(source);
  return useSyncExternalStore(things?.subscribe ?? never, things?.getThings ?? none, things?.getThings ?? none);
}

const NONE: WrittenStanding = { kind: "none" };
const nothing = () => 0;

/** How a page's article stands at `version`: a plain call, so a memoising compiler works it out again whenever the version moves. */
export function standingAt(articles: PagesArticles | undefined, page: string | undefined, version: number): WrittenStanding {
  return articles === undefined || page === undefined || version < 0 ? NONE : articles.standing(page);
}

/**
 * A page's written article, where the source's pages have them (`articles`): shown while the screen is, so it is read and kept current,
 * and how it stands now, with the version of what the articles hold (it moves whenever anything of them changes). Nothing where the
 * source has no articles, or for no page.
 */
export function useWritten(source: PagesSource, page: string | undefined): { articles: PagesArticles | undefined; standing: WrittenStanding; version: number } {
  const articles = source.articles;
  const version = useSyncExternalStore(articles?.subscribe ?? never, articles?.version ?? nothing, articles?.version ?? nothing);
  useEffect(() => (page === undefined ? undefined : articles?.show(page)), [articles, page]);
  return { articles, standing: standingAt(articles, page, version), version };
}
