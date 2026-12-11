/**
 * The Journal view's one store for the app: the pure steps (./create.ts) wired to a source (the live frames, or the sample) and to the device's cache
 * (./cached.ts). One per app session.
 */
import { MOCK } from "@/api";
import { newId } from "@/core/platform/random";
import { clockNow } from "@/features/things/time";

import { keepItems } from "./cached";
import { createItems } from "./create";
import { LiveItems } from "./live";
import type { SampleState } from "./sample";
import type { ItemsSource } from "./types";

export const liveItems = new LiveItems({ newId });

// The sample-data build keeps the made-up year; every other build reads what its Sylo says. The sample is required only where `__DEV__` is true, so a
// production bundle never holds its 366 lines or its app names (as Chat's pickers are required where they run).
// (dev only: `?journal=empty` on the address spoils it from the first read, so nothing is in flight from the whole one)
const sample = __DEV__ && MOCK ? (require("./sample") as typeof import("./sample")) : undefined;
const devState =
  sample !== undefined && typeof window !== "undefined" ? (new URLSearchParams(window.location?.search ?? "").get("journal") ?? undefined) : undefined;
let source: ItemsSource = sample ? sample.sampleItems(clockNow, devState as SampleState | undefined) : liveItems;

/** The names the sample build knows each hub app by (none in any other build: a signed-in build reads them from the Hub's catalogue). */
export const SAMPLE_APP_NAMES: Readonly<Record<string, string>> = sample?.SAMPLE_APP_NAMES ?? {};

/** Where the Journal's items come from, for a test or a dev state that wants a source of its own. */
export function useItemsSource(next: ItemsSource) {
  source = next;
}

export const useJournalItems = createItems(() => source, clockNow);

// The store follows what its Sylo changes for as long as the app runs, not while the Journal tab is on screen: an import's line, or a forgotten one, changes a day
// that is held, and a tab opened later must draw it, never the day as it was last read.
useJournalItems.getState().listen();

/** Dev only: the sample, spoiled as `?journal=` says, and everything read again from nothing. */
export function installDevItems(state: string | undefined) {
  if (sample === undefined || !state || state === devState) return;
  source = sample.sampleItems(clockNow, state as SampleState);
  useJournalItems.getState().reset();
}

// a signed-in build keeps what it last read in the device's sealed cache and draws it at once on the next launch (the sample build never does)
if (!MOCK) keepItems(useJournalItems);
