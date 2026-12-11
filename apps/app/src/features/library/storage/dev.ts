import { useState } from "react";

import { MOCK } from "@/api";
import { useStorage } from "@/core/files/storage";

import { sampleScenarioFrom, setSampleScenario } from "./sample";

/**
 * Dev (headless, the sample-data build only): `?storage=near|full|pod` stands the sample storage on that situation from the screen's first frame
 * (nearly full, full, a Pod giving 1 TB of its disk). The default is the sample plan's own 1.2 GB of 5 GB. `?storage=silent`: your Sylo never answers, so the
 * screens show their "taking longer than usual" state.
 */
let silent = false;

/** Dev only: the sample storage stays unread (the plan's sample is not drawn in its place). */
export const storageSilent = (): boolean => __DEV__ && silent;

export function useStorageDev(word: string | undefined): void {
  useState(() => {
    if (!__DEV__ || !MOCK) return;
    silent = word === "silent";
    if (silent) useStorage.setState({ usage: undefined, misses: 3 });
    const scenario = sampleScenarioFrom(word);
    if (!scenario) return;
    setSampleScenario(scenario);
    // the next read answers for the new situation; what was read before is not it
    useStorage.getState().clear();
  });
}
