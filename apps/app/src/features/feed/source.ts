/**
 * Where the Feed gets what it shows: one screen, two sources. A signed-in build reads your Sylo's feed (./live.ts); the sample-data build reads
 * its samples (./sample.ts). The choice is made here, once, so no component asks which build it is in. `MOCK` is never true in a shipped app
 * (api/config.ts), so nothing sample is reachable there.
 */
import { MOCK } from "@/api";

import { useLiveFeed } from "./live";
import type { FeedSource } from "./shape";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const sample = __DEV__ && MOCK ? (require("./sample") as typeof import("./sample")) : undefined;

export const useFeedSource: () => FeedSource = sample?.useSampleFeed ?? useLiveFeed;
