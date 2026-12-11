/**
 * A browser task's still (taskThumbs.ts) as a picture: cropped from the top to fill its box, which the caller fixes (so nothing moves when a still
 * arrives), and decorative, as the task's title and state say what the picture does. Never inverted with the screen's colours.
 *
 *   const still = useStill(row.runId, isOpen(row));      // { uri, stale }
 *   <StillImage uri={still.uri} stale={still.stale} />   // fills its parent
 *
 * A running task's still older than STALE_MS is drawn quieter (it no longer says "this is the page now"); a task that ended keeps its last frame as it
 * is. No words say how old a still is.
 */
import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { StyleSheet } from "react-native";

import { requestStill } from "@/core/browser/stills";

import { useKeepStill, useRunStill } from "./taskStills";
import { isStale, STALE_MS, STALE_OPACITY, STILL_IMAGE_PROPS, useTaskThumbs } from "./taskThumbs";

/**
 * A task's still, and whether it is stale: re-read as it changes and when it ages past the limit. A task that is over (`page`, by default whenever it is
 * not `running`) with no small still held, which the screens only get for the newest few, falls back on its page still, asked of your Sylo once per
 * connection (rule 890): a task listed has its last page, however far down the list it is. `staleMs`: how old a running task's still may be before it is
 * stale (taskThumbs.ts `staleAfter`: longer while several tasks take turns). `named`: the page still is wanted even where a small one is held,
 * for the host it was taken on (a small still has none), which names the site of a row that has none of its own.
 */
export function useStill(
  runId: string | undefined,
  running: boolean,
  page: boolean = !running,
  named = false,
  staleMs: number = STALE_MS,
): { readonly uri: string | undefined; readonly stale: boolean; readonly host: string | undefined } {
  const uri = useTaskThumbs((s) => (runId === undefined ? undefined : s.thumbs[runId]));
  const at = useTaskThumbs((s) => (runId === undefined ? undefined : s.meta[runId]?.at));
  const wanting = runId !== undefined && ((page && uri === undefined) || named);
  const held = useRunStill(wanting ? runId : undefined);
  const [, age] = useState(0);
  // kept while the row is up, so the answer let go over the cap is one no screen shows
  useKeepStill(wanting ? runId : undefined);
  // asked again when the answer held was let go (a list scrolled far): a row in view is never left blank
  useEffect(() => {
    if (wanting && held === undefined) requestStill(runId);
  }, [wanting, held, runId]);
  useEffect(() => {
    if (!running || at === undefined) return undefined;
    const left = at + staleMs - Date.now();
    if (left <= 0) return undefined;
    // read again once it passes the limit
    const timer = setTimeout(() => age((n) => n + 1), left + 50);
    return () => clearTimeout(timer);
  }, [running, at, staleMs]);
  const taken = held === undefined || held === "none" ? undefined : held;
  return { uri: uri ?? taken?.uri, stale: isStale(at, running, Date.now(), staleMs), host: taken === undefined || taken.host === "" ? undefined : taken.host };
}

/** `label` names it for a screen reader where it is the picture on offer (a task's detail); left out, it is decoration. `onLoad` hears the picture decoded. */
export function StillImage({ uri, stale = false, label, onLoad }: { uri: string; stale?: boolean; label?: string; onLoad?: () => void }) {
  return (
    <Image
      source={{ uri }}
      style={[StyleSheet.absoluteFill, stale ? styles.stale : null]}
      {...STILL_IMAGE_PROPS}
      accessibilityIgnoresInvertColors
      {...(onLoad === undefined ? {} : { onLoad })}
      {...(label === undefined ? {} : { accessibilityLabel: label })}
    />
  );
}

const styles = StyleSheet.create({
  stale: { opacity: STALE_OPACITY },
});
