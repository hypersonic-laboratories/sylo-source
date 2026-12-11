import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { createReveals } from "./revealed";

/** The one set of shown sensitive facts for this visit, shared by every row, sheet and card that draws a fact. */
const visit = createReveals(AppState);

/**
 * The sensitive facts shown so far, and the way to show one (the person's tap on its words or on Show). The same answer wherever a fact is
 * drawn: a row and the sheet it opens agree, and everything hides again when the screens are gone or the app leaves the foreground.
 */
export function useRevealed(): { shown: ReadonlySet<string>; reveal: (id: string) => void } {
  const shown = useSyncExternalStore(visit.subscribe, visit.read, visit.read);
  useEffect(() => visit.use(), []);
  return { shown, reveal: visit.reveal };
}
