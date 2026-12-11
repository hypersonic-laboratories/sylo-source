import { useCallback, useState } from "react";

import { knownTaskRow } from "./task-sizes";

/**
 * The heights a task's rows were drawn at, given to the list for its FIRST frame only (./task-sizes.ts). Legend List trusts a fixed size (`getFixedItemSize`): it neither
 * measures that row nor reads its layout again, so a height kept as one would be the row's for good, and a row that grows (a ledger opened, a call added to the last run)
 * or was drawn at another text size would overlap the rows below. So a hint is given only for the shelf the page opened on, until the list is shown (`onShown`), and not after:
 * the transcript then measures every drawn row (features/chat/useRemeasureOnHintsGone.ts).
 *
 * `shelf` is undefined where the list measures before it paints (the web): no hint is ever given there.
 */
export function useRowHints(shelf: string | undefined): {
  /** The hint for a row (its key in the list), or undefined: for the list's `getFixedItemSize`, ahead of any other source of a height. */
  hint: (key: string) => number | undefined;
  /** Whether hints are being given. */
  hinting: boolean;
  /** The list is shown: the hints are let go. */
  onShown: () => void;
} {
  const [openedOn] = useState(shelf);
  const [shown, setShown] = useState(false);
  const hinting = shelf !== undefined && shelf === openedOn && !shown;
  const hint = useCallback((key: string) => (hinting ? knownTaskRow(shelf, key) : undefined), [shelf, hinting]);
  const onShown = useCallback(() => setShown(true), []);
  return { hint, hinting, onShown };
}
