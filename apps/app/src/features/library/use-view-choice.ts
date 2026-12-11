/**
 * The grid or the list as a screen shows it: the one kept with the person's preferences (./drive-view.ts), except that a dev render can name one with `?view=`
 * (until the first flip, so a render can reach either by address).
 */
import { useState } from "react";

import type { DriveView } from "./drive-view";
import { useDriveView } from "./drive-view";

export function useViewChoice(params: { view?: string }): { view: DriveView; onView: (v: DriveView) => void } {
  const { view, setView } = useDriveView();
  const [named, setNamed] = useState<DriveView | undefined>(() => (__DEV__ && (params.view === "list" || params.view === "grid") ? params.view : undefined));
  return {
    view: named ?? view,
    onView: (next) => {
      setNamed(undefined);
      setView(next);
    },
  };
}
