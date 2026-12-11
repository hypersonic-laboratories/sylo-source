// Which view the Mepedia graph opens in, as the person's account keeps it (client protocol, rule 1000): the pure part of `useGraphView`. The device's copy is only
// a cache, so the graph opens in the last view before the first sync has said anything; what your Sylo says wins, except for a change this device made that
// your Sylo has not shown back yet, which goes on being shown (and sent) until it does.
import { DEFAULT_MEPEDIA_GRAPH, type MepediaGraphView } from "@sylo/protocol/client/prefs";

/** The two views of the graph: the pages, or the facts the pages hold. */
export type GraphView = MepediaGraphView;

/** The view of a person who never chose one. */
export const DEFAULT_GRAPH_VIEW: GraphView = DEFAULT_MEPEDIA_GRAPH;

/** What this device keeps: the last view it knew, and whether a change of the person's still waits for your Sylo to show it back. */
export interface GraphViewCache {
  readonly view: GraphView | undefined;
  readonly owed: boolean;
}

export interface GraphViewInput {
  /** The view as the session shows it: your Sylo's word with this device's own change over it. */
  readonly shown: GraphView | undefined;
  /** The view as your Sylo last said it, without this device's own change over it. */
  readonly held: GraphView | undefined;
  readonly cache: GraphViewCache;
  /** Whether the first sync of a connection that carries the preferences is over, so that no word from your Sylo means it holds none. */
  readonly synced: boolean;
  /** Whether this run of the app made the change the cache owes: then the session held it, so a session with no change pending and a different word from your Sylo means another device chose after. */
  readonly placed?: boolean;
}

export interface GraphViewState {
  readonly view: GraphView;
  /** Whether the screen may draw: your Sylo or the cache has said something, or the first sync is over with nothing to say (then `view` is the default). */
  readonly ready: boolean;
  /** What the cache should now hold, when that differs from what it holds. */
  readonly cache?: GraphViewCache;
  /** A change this device owes your Sylo that the session no longer holds (the app was closed before it was shown back): send it again. */
  readonly send?: GraphView;
}

/** Your Sylo's word, or none when its connection is one the person signed out of: a session being dropped still holds their view, and the cache must not take it back. */
export function liveWord<T>(word: T | undefined, live: boolean): T | undefined {
  return live ? word : undefined;
}

/** The view to show, whether to draw, and what the cache and the session should do about it. */
export function graphViewState({ shown, held, cache, synced, placed = false }: GraphViewInput): GraphViewState {
  // this run sent the change, your Sylo took it (nothing pending) and now says another view: a later choice elsewhere, which wins
  const overtaken = placed && synced && shown === held && held !== undefined && held !== cache.view;
  const owed = cache.owed && cache.view !== undefined && !overtaken;
  const view = owed ? cache.view : (shown ?? cache.view);
  const taken = owed && held === cache.view;
  const stillOwed = owed && !taken;
  // the cache follows your Sylo, except while it holds a change your Sylo hasn't taken
  const next: GraphViewCache = { view: owed ? cache.view : (held ?? cache.view), owed: stillOwed };
  const changed = next.view !== cache.view || next.owed !== cache.owed;
  const send = stillOwed && synced && shown !== cache.view ? cache.view : undefined;
  return {
    view: view ?? DEFAULT_GRAPH_VIEW,
    ready: view !== undefined || synced,
    ...(changed ? { cache: next } : {}),
    ...(send === undefined ? {} : { send }),
  };
}
