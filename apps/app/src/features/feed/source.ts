/**
 * Where the Feed gets what it shows: one screen, two sources. A signed-in build reads your Sylo's feed (./live.ts); the sample-data build reads
 * its samples (./sample.ts). The choice is made here, once, so no component asks which build it is in. `MOCK` is never true in a shipped app
 * (api/config.ts), so nothing sample is reachable there.
 */
import { MOCK } from "@/api";

import { useLiveFeed } from "./live";
import { useSampleFeed } from "./sample";
import type { FeedSource } from "./shape";

export const useFeedSource: () => FeedSource = MOCK ? useSampleFeed : useLiveFeed;
