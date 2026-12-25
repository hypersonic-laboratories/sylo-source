/**
 * Where the routine card and Tasks' Routines get what they show: one screen, two sources. A signed-in build reads the routines core
 * (./live.ts); the sample-data build reads its samples (./sample.ts). The choice is made here, once, so no designed component asks which
 * build it is in. `MOCK` is never true in a shipped app (api/config.ts), so nothing sample is reachable there.
 */
import { MOCK } from "@/api";

import { type RoutineCardsSource, type RoutinesSource, useLiveCards, useLiveRoutines } from "./live";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const sample = __DEV__ && MOCK ? (require("./sample") as typeof import("./sample")) : undefined;

/** The routine cards waiting for the person, what became of the latest, and the answers. */
export const useRoutineCardsSource: () => RoutineCardsSource = sample?.useSampleCards ?? useLiveCards;

/** Tasks' Routines at `now`, with pause, resume and stop. */
export const useRoutinesSource: (now: number, name: string) => RoutinesSource = sample?.useSampleRoutines ?? useLiveRoutines;
