/** The notes held, as a hook: what a screen that counts an import's facts reads (./made-by). */
import { useSyncExternalStore } from "react";

import { heldLines } from "./made-by";
import type { NotedLine, NotedSource, NotedState } from "./source";

const NEVER = () => () => undefined;
const NO_STATE: NotedState = { status: "loading", lines: [], more: false };
const noState = (): NotedState => NO_STATE;

/** The notes held, or nothing until they have been read (a count made before then would be another number than the one the notes give). */
export function useHeldLines(source: NotedSource | undefined): readonly NotedLine[] | undefined {
  const state = useSyncExternalStore(source?.subscribe ?? NEVER, source?.getState ?? noState, source?.getState ?? noState);
  return heldLines(state);
}
