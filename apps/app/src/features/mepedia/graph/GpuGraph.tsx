/**
 * The graph on the video card, for a graph of thousands of pages and tens of thousands of connections (the full-screen graph). The same props
 * as the pages graph (./GrowGraph.types), so a screen swaps one for the other; where the card cannot run it (no WebGL 2 or float textures, or
 * the page failed to start) it is the pages graph that is drawn, so nothing is ever left blank.
 *
 *   <GpuGraph pages={pages} view="pages" mode="live" width={w} height={h} focused reduced selected={id} onPress={tap} accessibilityLabel="…" />
 *
 * Here is what the screen knows (the pages, their ids, haptics, the picked page); ./gpu/GpuGraph.dom is what draws, in a web view on a phone
 * and in the page on the web, and takes only numbers.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";

import { haptic, useTheme } from "@/design";

import { factsGrowthOf } from "./facts-growth";
import { GrowGraph } from "./GrowGraph";
import type { GrowGraphProps } from "./GrowGraph.types";
import { GpuDom } from "./gpu/GpuDom";
import { GPU_MAX_FACTS, GPU_MAX_NODES, type GpuLoad, gpuLoadOf, loadKeyOf } from "./gpu/model";
import type { GpuInk } from "./gpu/stage";
import { growthOf } from "./growth";
import { useGrowInk } from "./ink";

/** How long the page has to put the first graph on the video card before the pages graph takes over (a web view's cold start is a second or two). */
const START_MS = 12000;

export function GpuGraph(props: GrowGraphProps) {
  const { pages, view = "pages", facts, scope, mode, width, height, focused, reduced, selected = null, onPress, accessibilityLabel, onStats, keep } = props;
  const [failed, setFailed] = useState(false);
  const [up, setUp] = useState(false);
  const asFacts = view === "facts" && facts !== undefined && scope === undefined;
  const growth = useMemo(
    () => (asFacts ? factsGrowthOf(pages, facts ?? [], GPU_MAX_NODES, GPU_MAX_FACTS) : growthOf(pages, scope, GPU_MAX_NODES, keep)),
    [asFacts, pages, facts, scope, keep],
  );
  const load = useMemo(() => gpuLoadOf(growth), [growth]);
  const loadKey = useMemo(() => loadKeyOf(load), [load]);
  const ink = useGrowInk();
  const { colors } = useTheme();
  const gpuInk = useMemo<GpuInk>(
    () => ({
      kinds: ink.kinds,
      edge: ink.edge,
      edgeStrong: ink.edgeStrong,
      name: ink.name,
      halo: ink.halo,
      centre: ink.centre,
      glow: ink.glow,
      ring: ink.ring,
      bg: colors.bg.canvas,
    }),
    [ink, colors.bg.canvas],
  );
  // what a page asks for goes by a key (the load and the ink in it), and the load itself is fetched, so a prop never carries the graph
  const key = `${asFacts ? "f" : "p"}|${loadKey}|${JSON.stringify(gpuInk)}|${reduced ? 1 : 0}`;
  const now = useRef({ load, growth, onPress, gpuInk });
  now.current = { load, growth, onPress, gpuInk };
  const getLoad = useCallback(async (): Promise<GpuLoad> => now.current.load, []);
  const press = useCallback(async (i: number) => {
    const node = i < 0 ? undefined : now.current.growth.nodes[i];
    now.current.onPress(node === undefined ? null : node.id);
  }, []);
  const buzz = useCallback(async (kind: "arm" | "commit") => haptic(kind), []);
  const fail = useCallback(async () => setFailed(true), []);
  const ready = useCallback(async () => setUp(true), []);
  // a page that never says it drew (a web view that did not start, a lost context) is the pages graph's to replace, not a blank
  useEffect(() => {
    if (up || !focused || width <= 0 || height <= 0) return;
    const timer = setTimeout(() => setFailed(true), START_MS);
    return () => clearTimeout(timer);
  }, [up, focused, width, height]);
  const at = selected === null ? -1 : (growth.index.get(selected) ?? -1);
  const nodes = growth.nodes.length;
  const edges = growth.edges.length;
  useEffect(() => {
    onStats?.({ nodes, edges });
  }, [onStats, nodes, edges]);

  if (failed || mode !== "live") return <GrowGraph {...props} />;
  return (
    <View
      style={[styles.stage, { width, height, backgroundColor: colors.bg.canvas }]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
    >
      {width > 0 && height > 0 ? (
        <GpuDom
          dom={{
            style: { width, height, backgroundColor: "transparent" },
            scrollEnabled: false,
            bounces: false,
            overScrollMode: "never",
            hideKeyboardAccessoryView: true,
          }}
          fill={Platform.OS === "web" ? "parent" : "viewport"}
          loadKey={key}
          getLoad={getLoad}
          ink={gpuInk}
          selected={at}
          reduced={reduced}
          active={focused}
          press={press}
          haptic={buzz}
          ready={ready}
          failed={fail}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stage: { overflow: "hidden" },
});
