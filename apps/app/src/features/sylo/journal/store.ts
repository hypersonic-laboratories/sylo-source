/**
 * The Journal list as a store: the pure steps (model.ts) wired to a source (the live frames, or the sample), made in ./create.ts. One list per
 * app session; which days are open lasts the session and is not saved.
 */
import { MOCK } from "@/api";
import { clockNow } from "@/features/things/time";

import { keepJournal } from "./cached";
import { createJournal } from "./create";
import { devJournal } from "./dev";
import { liveJournal } from "./live-link";
import { dayKey, initial } from "./model";
import type { JournalSource } from "./types";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const sample = __DEV__ && MOCK ? (require("./sample") as typeof import("./sample")) : undefined;

// The sample-data build keeps the made-up month; every other build reads what its Sylo says.
let source: JournalSource = sample?.sampleSource(clockNow) ?? liveJournal;

/** Where the journal comes from, for a test or a dev state that wants a source of its own. */
export function useJournalSource(next: JournalSource) {
  source = next;
}

/** Dev only: the sample, spoiled as `?journal=` says (./dev.ts), and the list read again from nothing. */
export function installDevJournal(state: string | undefined) {
  if (!sample || !state) return;
  source = devJournal(sample.sampleSource(clockNow), state);
  useJournal.setState({ ...initial(dayKey(clockNow())), loading: false, fetching: [], failed: null, moreFailed: null, dayFailed: {} });
}

/** What a run did, read from where the journal is: its latest steps, or the ones just older than the step `before` names. */
export function readRun(runId: string, before?: string) {
  return source.run(runId, before);
}

export const useJournal = createJournal(() => source, clockNow);

// a signed-in build keeps the first days in the device's sealed cache and draws them at once on the next launch (the sample build never does)
if (!MOCK) keepJournal(useJournal, clockNow);
