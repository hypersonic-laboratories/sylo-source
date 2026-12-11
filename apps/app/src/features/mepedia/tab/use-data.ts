/**
 * The tab's data, read from the sources the app holds: the pages, the facts (the list's notes where the pages are a list's, else the lines the
 * pages hold), the sources the facts rest on and the update job. What no source says yet is left out, so a build without it shows nothing for it
 * (a fact on a page is on it, a fact with no page is kept; none waits, no job runs).
 */
import { useMemo, useSyncExternalStore } from "react";

import { sentenceCase, useAgentName } from "@/state/onboarding";

import { useNow } from "../../things/useNow";
import { factsOfNotes, factsOfPages, learned } from "../front/new-view";
import type { MepediaSource, NotedLine } from "../noted/source";
import { useStarterIds } from "../noted/starter";
import { usePages } from "../pages/use-pages";
import { useGoToSource } from "../sources/go";
import { useSourceQuotes } from "../sources/use-source-quotes";
import { useSourcesState, useThreadTitle, useWatchSources } from "../sources/use-sources";
import { sourceLabel, sourceRow } from "../sources/view";
import type { TabData } from "./data";
import { withState } from "./pipeline";

const never = () => () => undefined;
const NONE: ReadonlySet<string> = new Set();
const NO_LINES: readonly NotedLine[] = [];

/** `undefined` while the pages' first read is on its way. */
export function useTabData(mepedia: MepediaSource): { data: TabData | undefined; loading: boolean; lines: readonly NotedLine[] | undefined } {
  const pagesSource = mepedia.pages;
  const notes = pagesSource.notes === undefined ? undefined : mepedia.noted;
  const { pages, loading } = usePages(pagesSource);
  const now = useNow();
  const name = useAgentName();
  const getLines = () => notes?.getState().lines;
  const lines = useSyncExternalStore(notes?.subscribe ?? never, getLines, getLines);
  useWatchSources(mepedia.sources);
  const listed = useSourcesState(mepedia.sources);
  const threadTitle = useThreadTitle();
  const go = useGoToSource();
  // the person's own words lead a message source's row: read for the newest few, as the sources list reads its first screen
  const recent = useMemo(() => listed.sources.slice(0, 40), [listed.sources]);
  const quotes = useSourceQuotes(recent);

  const starters = useStarterIds(lines ?? NO_LINES, listed.sources);
  const facts = useMemo(
    () =>
      learned(
        lines === undefined
          ? factsOfPages(pages, pagesSource.has)
          : factsOfNotes(
              lines.filter((line) => !starters.has(line.id)),
              pages,
            ),
      ).map(withState),
    [lines, pages, pagesSource.has, starters],
  );
  const byId = useMemo(() => new Map(listed.sources.map((each) => [each.source, each])), [listed.sources]);
  const hasSources = mepedia.sources !== undefined;
  const data = useMemo<TabData>(
    () => ({
      name: sentenceCase(name),
      now,
      pages,
      facts,
      unwritten: NONE,
      job: null,
      hasSources,
      sourceTitle: (id) => {
        const found = byId.get(id);
        return found === undefined ? undefined : sourceLabel(found, threadTitle);
      },
      sourceRow: (id, count, last) => {
        const found = byId.get(id);
        if (found === undefined || !hasSources) return undefined;
        const row = sourceRow(found, now, { count: { facts: count, where: "" }, threadTitle, quotes });
        return {
          id,
          emoji: row.emoji,
          ...(row.quote === undefined ? {} : { quote: row.quote }),
          title: row.title,
          pieces: row.pieces,
          label: row.label,
          ...(row.deleted ? {} : { onPress: () => go(found) }),
        };
      },
    }),
    // `last` is part of the row's words only through the source's own time
    [name, now, pages, facts, byId, threadTitle, quotes, go, hasSources],
  );
  return { data: loading && facts.length === 0 ? undefined : data, loading, lines };
}
