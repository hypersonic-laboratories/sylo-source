/**
 * The pages that count (./counted) as a hook: `usePages` without the pages whose every line is a sensitive fact, for what counts or draws pages
 * (the full-screen graph, Watch it grow, the import's record and live view). `keep` is a page a screen is about, which stays. A page's own screen,
 * search and links read `usePages`: a page of hidden facts only still opens there.
 */
import { useMemo } from "react";
import type { MepediaSource } from "../noted/source";
import { useHeldLines } from "../noted/use-held";

import { countedPages, hiddenLines } from "./counted";
import { usePages } from "./use-pages";

export function useCountedPages(mepedia: MepediaSource, keep?: string): ReturnType<typeof usePages> {
  const all = usePages(mepedia.pages);
  // the notes say which facts are hidden where the pages are a list's (the pages do not carry the mark); else the pages' own lines do
  const lines = useHeldLines(mepedia.pages.notes === undefined ? undefined : mepedia.noted);
  const hidden = useMemo(() => hiddenLines(lines), [lines]);
  const pages = useMemo(() => countedPages(all.pages, hidden, keep), [all.pages, hidden, keep]);
  return pages === all.pages ? all : { ...all, pages };
}
