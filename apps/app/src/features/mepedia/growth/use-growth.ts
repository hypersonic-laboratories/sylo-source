/**
 * The growth screen's state: which period is picked, where the timeline's cursor stands, and play. The cursor is the moment the graph shows
 * Mepedia as it stood at; it rests at the end of the picked period (or now, while the period is going) and moves when the timeline is dragged
 * or played. Resting is a state of its own, not a moment, so a fact that arrives while it is open is in the picture.
 *
 *   arrows        the period before or after; the cursor goes to its end
 *   Day … Year    the same date in a period of another size; the cursor goes to its end
 *   drag          the cursor follows the finger and the period is the one it is in
 *   play          the cursor runs from the first fact to the end of the picked period, which stays the picked one
 *
 * Reduce Motion: play jumps to the end.
 *
 * Play moves the cursor, and the screen draws, a day at a time; `glide` is the run itself (from, to, when it started, how long), so the timeline's
 * playhead can travel between those draws on its own at the play's speed.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { i18n } from "@/i18n";
import { useLanguageUpdates } from "@/i18n/Provider";

import { DAY } from "../../things/time";
import { type GrowthIndex, momentAt } from "./aggregate";
import { DEFAULT_MODE, type Mode, type Period, periodAt, reachOf, stepPeriod } from "./periods";

/** How long a play takes (ms): a short history in a few seconds, a long one a little longer. */
export function playMs(spanDays: number): number {
  return Math.round(3500 + Math.min(1, spanDays / 365) * 2500);
}

export type GrowthStart = { mode?: Mode; at?: number };

/** A play's run: the moments it goes from and to, and when it started and how long it takes (performance.now ms). */
export type Glide = { from: number; to: number; start: number; length: number };

export function useGrowth(index: GrowthIndex, start: GrowthStart | undefined, reduced: boolean) {
  useLanguageUpdates();
  const locale = i18n.locale;
  const [mode, setModeState] = useState<Mode>(start?.mode ?? DEFAULT_MODE);
  const [anchor, setAnchor] = useState<number>(() => start?.at ?? index.now);
  // the period carries its words, so a change of language makes it again
  const period: Period = useMemo(() => periodAt(mode, Math.min(anchor, index.now), index.now), [mode, anchor, index.now, locale]);
  // none: resting at the period's end
  const [moved, setCursor] = useState<number | undefined>(undefined);
  const cursor = moved ?? reachOf(period, index.now);
  const [playing, setPlaying] = useState(false);
  const [glide, setGlide] = useState<Glide | null>(null);
  const raf = useRef<number | undefined>(undefined);
  // where the run is on this frame (the cursor itself moves a day at a time): a pause stands exactly here
  const live = useRef(0);
  const stopLoop = useCallback(() => {
    if (raf.current !== undefined) cancelAnimationFrame(raf.current);
    raf.current = undefined;
    setPlaying(false);
    setGlide(null);
  }, []);
  useEffect(() => () => (raf.current === undefined ? undefined : cancelAnimationFrame(raf.current)), []);

  const pick = useCallback((next: Period) => {
    setAnchor(next.start);
    setCursor(undefined);
  }, []);
  const setMode = useCallback(
    (m: Mode) => {
      stopLoop();
      setModeState(m);
      pick(periodAt(m, cursor, index.now));
    },
    [cursor, index.now, pick, stopLoop],
  );
  const step = useCallback(
    (k: number) => {
      stopLoop();
      pick(stepPeriod(period, k, index.now));
    },
    [period, index.now, pick, stopLoop],
  );
  const scrub = useCallback(
    (f: number) => {
      if (raf.current !== undefined) stopLoop();
      const t = momentAt(index, f);
      setAnchor(periodAt(mode, t, index.now).start);
      setCursor(t);
    },
    [index, mode, stopLoop],
  );
  const play = useCallback(() => {
    if (raf.current !== undefined) {
      stopLoop();
      setCursor(live.current);
      return;
    }
    const end = reachOf(period, index.now);
    if (reduced || end <= index.begin) {
      setCursor(undefined);
      return;
    }
    setPlaying(true);
    const t0 = performance.now();
    const length = playMs((end - index.begin) / 86_400_000);
    live.current = index.begin;
    setCursor(index.begin);
    setGlide({ from: index.begin, to: end, start: t0, length });
    // what the cursor shows changes a day at a time (the pages and facts as they stood, the day's words): it moves, and the screen draws, as it
    // crosses into the next day, not on every frame
    let day = 0;
    const tick = () => {
      const k = Math.min(1, (performance.now() - t0) / length);
      const at = index.begin + k * (end - index.begin);
      live.current = at;
      const d = Math.floor((at - index.begin) / DAY);
      if (d !== day) {
        day = d;
        setCursor(at);
      }
      if (k < 1) raf.current = requestAnimationFrame(tick);
      else {
        raf.current = undefined;
        setCursor(undefined);
        setPlaying(false);
        setGlide(null);
      }
    };
    raf.current = requestAnimationFrame(tick);
  }, [period, index, reduced, stopLoop]);

  return { mode, period, cursor, playing, glide, setMode, step, scrub, play, canBack: period.start > index.begin, canNext: !period.current };
}
