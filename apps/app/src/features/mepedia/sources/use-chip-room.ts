import type { SourcesStatus } from "@sylo/protocol/client/sources";
import { useEffect, useRef, useState } from "react";

import { CHIPS_WAIT_MS, chipRoom, chipsAnswered, chipsWaited } from "./view";

/** When the first place was kept for a list on its way, shared by every row so they give their places up together; cleared when the list is ready. */
let since: number | undefined;

/**
 * Whether a fact whose source the list doesn't hold keeps an empty place for its chip (see `chipRoom`). The wait for a list that never answers is
 * CHIPS_WAIT_MS, counted once for the screen and not per row. `missing`: the row cites a source the list doesn't hold.
 */
export function useChipRoom(status: SourcesStatus, missing: boolean): boolean {
  const held = useRef(false);
  const [waited, setWaited] = useState(() => chipsWaited(since, Date.now()));
  useEffect(() => {
    if (!missing) return;
    if (status === "ready") {
      since = undefined;
      setWaited(false);
      return;
    }
    if (chipsAnswered(status)) return;
    since ??= Date.now();
    const left = CHIPS_WAIT_MS - (Date.now() - since);
    if (left <= 0) {
      setWaited(true);
      return;
    }
    const timer = setTimeout(() => setWaited(true), left);
    return () => clearTimeout(timer);
  }, [status, missing]);
  const room = missing && chipRoom(status, held.current, waited);
  held.current = room;
  return room;
}
