/** The hooks the sources screens read a `SourcesSource` with (./source). */

import type { ListedSource } from "@sylo/protocol/client/frames";
import type { Href } from "expo-router";
import { useEffect, useSyncExternalStore } from "react";

import { useSideChats } from "@/features/sidechats/store";

import type { SourcesSource, SourcesState } from "./source";
import type { ThreadTitle } from "./view";

const NOTHING: SourcesState = { status: "idle", sources: [], more: false, loadingMore: false, standing: new Map(), imports: false };
const never = () => () => undefined;
const nothing = () => NOTHING;

/** The screen of one source, by its id. */
export const sourceScreen = (id: string): Href => `/mepedia/sources/${id}` as Href;

/** The sources as they stand; nothing at all where the build has none. */
export function useSourcesState(source: SourcesSource | undefined): SourcesState {
  return useSyncExternalStore(source?.subscribe ?? never, source?.getState ?? nothing, source?.getState ?? nothing);
}

/** The sources are listed, and kept current, for as long as the screen is. */
export function useWatchSources(source: SourcesSource | undefined): void {
  useEffect(() => source?.watch(), [source]);
}

/**
 * A finder for the sources a screen names by id: the list as it stands, else one read whole (and, for an id the list doesn't hold yet, read
 * once, so a name can be said). `undefined` while a source is on its way, and for one that doesn't exist.
 */
export function useSourceFinder(source: SourcesSource | undefined, ids: readonly string[]): (id: string) => ListedSource | undefined {
  const state = useSourcesState(source);
  const find = (id: string): ListedSource | undefined => {
    const listed = state.sources.find((each) => each.source === id);
    if (listed !== undefined) return listed;
    const standing = state.standing.get(id);
    return standing?.kind === "read" ? standing.source : undefined;
  };
  const unknown = ids.filter((id) => find(id) === undefined && !state.standing.has(id));
  const ask = state.status === "ready" || state.status === "stale" ? unknown.join(",") : "";
  useEffect(() => {
    if (ask !== "") for (const id of ask.split(",")) source?.read(id);
  }, [ask, source]);
  return find;
}

/** The source the list holds for the person's message `seq` of the main chat: where a `[^t<seq>]` citation of an article lands. */
export function useMessageSource(source: SourcesSource | undefined): (seq: number) => ListedSource | undefined {
  const { sources } = useSourcesState(source);
  return (seq) =>
    sources.find(
      (each) => each.kind === "message" && each.anchor !== undefined && "seq" in each.anchor && each.anchor.thread === undefined && each.anchor.seq === seq,
    );
}

/** The titles of the side chats this device holds, by thread id: what a source from a side chat is named by. */
export function useThreadTitle(): ThreadTitle {
  const threads = useSideChats((state) => state.threads);
  return (thread) => threads.find((each) => each.id === thread)?.title;
}
