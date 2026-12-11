/**
 * What both renderers do on the JS side: work the graph out of the pages, and send the simulation only what changed.
 *
 *   const { feed, growth } = useGrow(props, deliver, pick);
 *
 * `deliver(load)` takes what is new (the native renderer sends it to the UI thread, the web applies it at once); `pick(i)` takes the picked
 * page's place in the simulation (-1 for none). Neither is called when nothing the graph draws has changed, so a list of pages that is new
 * but alike costs a comparison and no more.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { factsGrowthOf } from "./facts-growth";
import { type Feed, makeFeed } from "./feed";
import type { Load } from "./force";
import type { GrowGraphProps } from "./GrowGraph.types";
import { type Growth, growthOf } from "./growth";

export const DEFAULT_REPLAY_MS = 8000;

export function useGrow(props: GrowGraphProps, deliver: (load: Load) => void, pick: (i: number) => void): { feed: Feed; growth: Growth } {
  const { pages, mode, replayKey = 0, durationMs = DEFAULT_REPLAY_MS, scope, reduced, selected = null, onStats, keep, view = "pages", facts } = props;
  const asFacts = view === "facts" && facts !== undefined && scope === undefined;
  const [feed] = useState(makeFeed);
  const pageId = scope?.pageId;
  const hops = scope?.hops;
  const growth = useMemo(
    () => (asFacts ? factsGrowthOf(pages, facts ?? []) : growthOf(pages, pageId === undefined ? undefined : { pageId, hops: hops ?? 2 }, undefined, keep)),
    [asFacts, pages, facts, pageId, hops, keep],
  );
  const key = `${asFacts ? "facts" : "pages"}|${mode}|${pageId ?? ""}|${hops ?? 0}|${replayKey}|${durationMs}|${reduced ? 1 : 0}`;
  // the latest of the hands, read when the effect runs (a screen makes new ones every render)
  const hands = useRef({ deliver, pick, onStats });
  useEffect(() => {
    hands.current = { deliver, pick, onStats };
  });
  useEffect(() => {
    const load = feed.next(growth, { mode, durationMs, reduced, selected }, key);
    if (load !== null) hands.current.deliver(load);
    hands.current.pick(selected === null ? -1 : feed.indexOf(selected));
  }, [feed, growth, mode, durationMs, reduced, selected, key]);
  const nodes = growth.nodes.length;
  const edges = growth.edges.length;
  useEffect(() => {
    hands.current.onStats?.({ nodes, edges });
  }, [nodes, edges]);
  return { feed, growth };
}
