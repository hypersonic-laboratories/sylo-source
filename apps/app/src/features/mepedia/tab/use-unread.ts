/**
 * The words for a list of notes that could not be read (../pages/view `frontUnread`), as a hook that draws again only when those words change:
 * the host reads the notes' status and count, not the notes, so a line added or changed does not draw the whole tab again.
 */
import { useSyncExternalStore } from "react";

import type { NotedSource } from "../noted/source";
import { frontUnread } from "../pages/view";

export function useUnread(source: NotedSource, name: string): string | undefined {
  const read = () => {
    const noted = source.getState();
    return frontUnread(noted.status, noted.lines.length, name);
  };
  return useSyncExternalStore(source.subscribe, read, read);
}
