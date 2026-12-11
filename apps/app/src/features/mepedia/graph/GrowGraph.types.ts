/**
 * The growing graph's props, shared by its two renderers: GrowGraph.native.tsx (Skia on the UI thread, Gesture Handler) and
 * GrowGraph.web.tsx (a 2D canvas, pointer and wheel). Import `./GrowGraph`; Metro picks.
 */
import type { FrontFact } from "../front/new-view";
import type { PageEntry } from "../pages/source";

export type GrowGraphProps = {
  /** From `usePages()`: nodes, edges and births are worked out from these (./growth). Only names, kinds and weights are read. */
  pages: readonly PageEntry[];
  /**
   * live: every page it is given, and a page or connection that arrives grows in and warms the layout a little.
   * replay: starts empty and plays the formation of the pages, by rank, in `durationMs`.
   */
  mode: "live" | "playback";
  /** Change it to play a replay again. */
  replayKey?: number;
  /** A replay's length (ms); 8000 where not given. */
  durationMs?: number;
  /** Only this page's neighbourhood, within `hops` connections; the page is at the centre. */
  scope?: { pageId: string; hops: number };
  /** The stage (pt). Nothing draws until both are real. */
  width: number;
  height: number;
  /** The screen is in front: the frame loop runs only then. */
  focused: boolean;
  /** Reduce Motion: the final layout is worked out first and pages only fade in; no spring, no drifting. */
  reduced: boolean;
  /** The picked page, and a tap on a page (its id) or on empty space (null). */
  selected?: string | null;
  onPress: (id: string | null) => void;
  /** What a screen reader hears: the graph is a picture; the lists beside it hold every page. */
  accessibilityLabel: string;
  /** How many pages and connections are in the graph now (not those left out by the cap). */
  onStats?: (s: { nodes: number; edges: number }) => void;
  /** Pages the node cap never drops while there is room (the pages an import made, so a big Mepedia's graph still grows). */
  keep?: ReadonlySet<string>;
  /** A replay stands still while true. */
  paused?: boolean;
  /**
   * The graph sits in a page that scrolls (the import view): one finger scrolls the page, two move and zoom the graph. Where the graph
   * is the screen, one finger moves it.
   */
  sharesScroll?: boolean;
  /**
   * What a node is: a page (the default) or a fact (`facts` then holds every fact to draw, each hanging from its page or from you). A tap on a
   * fact's node says its id as `fact:<key>` (./facts-growth `isFactNode`).
   */
  view?: "pages" | "facts";
  facts?: readonly FrontFact[];
  /**
   * A touch that starts on a node holds it (haptics on a phone): it follows the finger, the nodes it is connected to follow it on their springs,
   * and letting go lets it settle. A touch on empty space is the page's where the graph shares a scrolling page, else it moves the graph.
   * On by default; `false` leaves the graph tap and pan only.
   */
  grab?: boolean;
  /** Dev: a line every two seconds of where the UI thread's time goes (native; the web keeps its own in `window.__growCost`). */
  bench?: boolean;
};
