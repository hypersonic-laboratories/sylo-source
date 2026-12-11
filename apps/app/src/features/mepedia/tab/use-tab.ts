/**
 * The tab's state: which pill (mode) and period, which bar is picked or played, which list is showing, and what each part reads from them.
 * It builds on growth/ (the index, the periods, the sentence); what the tab adds is that the bars are the period's own (./buckets) and that a
 * picked or played bar narrows what the graph and the lists show:
 *
 *   graph    the pages that existed at the end of the bar played or picked (else the period's end, or now)
 *   lists    the facts of the picked bar, else of the whole period, newest first; the pages they touch, new ones first; their sources
 *   about    how those facts split by kind
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useLocale } from "@/i18n/Provider";

import { buildIndex, countUpTo, pagesAsOf } from "../growth/aggregate";
import { type Mode, type Period, reachOf } from "../growth/periods";
import { storyOf } from "../growth/story";
import { type BarSet, barsOf, lastBar } from "./buckets";
import type { TabData } from "./data";
import { scopeOf } from "./scope";
import { type Place, periodOf, placeAt, playFrame, stepped, toMode, toPick, toPlay } from "./transitions";

export type List = "facts" | "pages" | "sources";

export type Init = { mode?: Mode; list?: List; pick?: number; play?: number; back?: number };

/** How long a play takes (ms): the bars each fill in turn, 160 ms apiece, never under 2.6 s or over 5.2 s. */
export function playLength(bars: number): number {
  return Math.max(2600, Math.min(5200, bars * 160));
}

export function useTab(data: TabData, init: Init = {}, reduced = false) {
  const index = useMemo(() => buildIndex(data.facts, data.pages, data.now), [data.facts, data.pages, data.now]);
  const [place, setPlace] = useState<Place>(() => placeAt(init, index.now));
  const { mode, anchor, picked, played } = place;
  // the period's and the bars' words are made in the language on screen, so a language change makes them again. Made from the place's mode and anchor
  // alone: a pick or a play changes the place, never the period, so the bars and the period's facts are not worked out again for either
  const locale = useLocale();
  const period: Period = useMemo(() => periodOf({ mode, anchor, picked: null, played: -1 }, index.now), [mode, anchor, index.now, locale]);
  const set: BarSet = useMemo(() => barsOf(index, period), [index, period, locale]);
  const [playing, setPlaying] = useState(false);
  const [list, setList] = useState<List>(init.list ?? "facts");
  const raf = useRef<number | undefined>(undefined);
  const stop = useCallback(() => {
    if (raf.current !== undefined) cancelAnimationFrame(raf.current);
    raf.current = undefined;
    setPlaying(false);
  }, []);
  useEffect(() => () => (raf.current === undefined ? undefined : cancelAnimationFrame(raf.current)), []);

  const setMode = useCallback(
    (m: Mode) => {
      stop();
      setPlace((was) => toMode(was, m, index.now));
    },
    [index.now, stop],
  );
  const step = useCallback(
    (k: number) => {
      stop();
      setPlace((was) => stepped(was, k, index.now));
    },
    [index.now, stop],
  );
  const pick = useCallback(
    (i: number | null) => {
      stop();
      setPlace((was) => toPick(was, i));
    },
    [stop],
  );
  const play = useCallback(() => {
    if (raf.current !== undefined) return stop();
    // Reduce Motion: no run of frames, the picture is the period's end
    if (reduced) return;
    const last = lastBar(set);
    setPlace(toPlay);
    setPlaying(true);
    const t0 = performance.now();
    const length = playLength(set.bars.length);
    // the place changes only when the play reaches the next bar (one every ~160 ms), not on every frame between: React draws nothing in between
    let reached = -1;
    const tick = () => {
      const frame = playFrame(performance.now() - t0, length, last);
      if (frame.played !== reached) {
        reached = frame.played;
        setPlace((was) => ({ ...was, played: frame.played }));
      }
      if (!frame.done) raf.current = requestAnimationFrame(tick);
      else {
        raf.current = undefined;
        setPlaying(false);
      }
    };
    raf.current = requestAnimationFrame(tick);
  }, [set, stop, reduced]);

  const waitingAll = useMemo(() => data.facts.reduce((n, f) => n + (f.state === "waiting" ? 1 : 0), 0), [data.facts]);
  const bar = picked !== null ? set.bars[picked] : undefined;
  const periodScope = useMemo(() => scopeOf(index, period.start, period.end), [index, period]);
  const barScope = useMemo(() => (bar ? scopeOf(index, bar.start, bar.end) : undefined), [index, bar]);
  const scope = barScope ?? periodScope;
  const playedBar = played >= 0 ? set.bars[played] : undefined;
  const asOf = bar ? Math.min(bar.end - 1, index.now) : playedBar ? Math.min(playedBar.end - 1, index.now) : reachOf(period, index.now);
  const shown = pagesAsOf(index, asOf);
  const story = useMemo(
    () =>
      storyOf({
        period,
        now: index.now,
        facts: periodScope.facts.length,
        top: periodScope.top.map((e) => ({ name: e.page.name, n: e.n })),
        newPages: periodScope.fresh.length,
      }),
    [period, index.now, periodScope],
  );
  return {
    index,
    mode,
    period,
    set,
    picked,
    played,
    playing,
    list,
    setList,
    setMode,
    step,
    pick,
    play,
    canBack: period.start > index.begin,
    canNext: !period.current,
    bar,
    scope,
    periodScope,
    asOf,
    shown,
    waitingAll,
    factsThen: countUpTo(index.times, asOf),
    story,
  };
}

export type Tab = ReturnType<typeof useTab>;
