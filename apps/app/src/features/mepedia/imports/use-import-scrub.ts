/**
 * Where the Importing view's timeline cursor stands: resting at the end (the graph is the import as it is now, and grows as facts land), or moved
 * by a drag, or running from the first fact to the end under play. The moment is the import's own clock (./import-track). Reduce Motion: play
 * jumps to the end.
 *
 * Play moves the cursor, and the screen draws, a bar at a time (the timeline's BARS); `glide` is the run itself (0 to 1 on the timeline, when it
 * started and how long it takes), so the timeline's playhead travels between those draws on its own at the play's speed.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { momentAt, type Track } from "./import-track";

/** How long a play takes (ms). */
export const PLAY_MS = 5000;

/** The bars the timeline draws (a long import shares them): what the cursor shows changes as the playhead crosses into the next. */
export const BARS = 72;

/** A play's run on the timeline, 0 to 1, with when it started and how long it takes (performance.now ms). */
export type Glide = { from: number; to: number; start: number; length: number };

export function useImportScrub(track: Track, reduced: boolean) {
  // none: resting at the end
  const [moved, setMoved] = useState<number | undefined>(undefined);
  const [playing, setPlaying] = useState(false);
  const [glide, setGlide] = useState<Glide | null>(null);
  const raf = useRef<number | undefined>(undefined);
  // where the run is on this frame (the cursor itself moves a bar at a time): a pause stands exactly here
  const live = useRef(0);
  // a running import's track grows as facts land: the run reads the one the timeline's glide is drawn on now, not the one Play was pressed on
  const latest = useRef(track);
  useLayoutEffect(() => {
    latest.current = track;
  });
  const stop = useCallback(() => {
    if (raf.current !== undefined) cancelAnimationFrame(raf.current);
    raf.current = undefined;
    setPlaying(false);
    setGlide(null);
  }, []);
  useEffect(() => () => (raf.current === undefined ? undefined : cancelAnimationFrame(raf.current)), []);
  const scrub = useCallback(
    (f: number) => {
      if (raf.current !== undefined) stop();
      setMoved(f >= 0.999 ? undefined : momentAt(track, f));
    },
    [track, stop],
  );
  const play = useCallback(() => {
    if (raf.current !== undefined) {
      stop();
      setMoved(live.current);
      return;
    }
    if (reduced) {
      setMoved(undefined);
      return;
    }
    setPlaying(true);
    const t0 = performance.now();
    live.current = track.begin;
    setMoved(track.begin);
    setGlide({ from: 0, to: 1, start: t0, length: PLAY_MS });
    // what the cursor shows (the facts and pages as they stood, the moment's words) changes a bar at a time: it moves, and the screen draws, as the
    // playhead crosses into the next bar, not on every frame
    let bar = 0;
    const tick = () => {
      const k = Math.min(1, (performance.now() - t0) / PLAY_MS);
      const at = momentAt(latest.current, k);
      live.current = at;
      const b = Math.min(BARS - 1, Math.floor(k * BARS));
      if (b !== bar) {
        bar = b;
        setMoved(at);
      }
      if (k < 1) raf.current = requestAnimationFrame(tick);
      else {
        raf.current = undefined;
        setMoved(undefined);
        setPlaying(false);
        setGlide(null);
      }
    };
    raf.current = requestAnimationFrame(tick);
  }, [track, reduced, stop]);
  const cursor = moved ?? track.end;
  return { cursor, atEnd: moved === undefined, playing, glide, scrub, play };
}
