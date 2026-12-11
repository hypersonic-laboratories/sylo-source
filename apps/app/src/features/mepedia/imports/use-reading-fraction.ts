/** The reading fraction of the run going now for a source's import, as its percent says (./run-progress); undefined while it has said nothing. */
import { useRuns } from "@/features/things/run-link";

import { readFraction, runOf } from "./run-progress";

export function useReadingFraction(source: string | undefined): number | undefined {
  const percent = useRuns((state) => (source === undefined ? undefined : runOf(state.book.going, source)?.progress));
  return readFraction(percent);
}
