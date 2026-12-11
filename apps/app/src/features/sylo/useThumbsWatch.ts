// A screen that shows the stills of browser tasks says so while it is on screen (core/browser/thumbs.ts): the Computers tab, the task list, a task's
// detail call `useThumbsWatch()`. It counts only while the screen is the focused one; the app being in front is the link's.
import { useEffect } from "react";

import { holdThumbs } from "@/core/browser/thumbs";
import { useScreenFocused } from "@/design";

/** Asks for the stills of the tasks while this screen shows them (`on` false: it has none to show). */
export function useThumbsWatch(on = true): void {
  const focused = useScreenFocused();
  const want = on && focused;
  useEffect(() => (want ? holdThumbs() : undefined), [want]);
}
