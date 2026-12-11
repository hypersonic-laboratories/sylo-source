/**
 * Mepedia: the encyclopedia of you, as a tab. The graph of your pages first, how it grew under it (the period, the sentence, the bars you can
 * play), then what it was about, and the facts, pages and sources of the period. The route file (screens/(app)/mepedia/index.tsx) only renders this.
 *
 * The tab itself is ./tab (TabView: the layouts, the fold; MepediaTab: the host and the data it reads from the sources). This file is the part of
 * the tab that stands the sample-data build's dev states up:
 *
 * Dev (headless, in the sample-data build only): ?world=tab|tab-scale (the tab on made-up data in any state: see ./tab/dev) ·
 * ?state=default|empty|imported (a set of sample pages) · ?at=9:41 (the clock) ·
 * ?noted=listed|one|empty|more|grows|slow|silent|changed|full|tight|leaves|refuses|offline|unread|loading|busy|sealed|older|filed|history|picker|refusal|filing (a
 * pretend session in that state, until another is asked for: noted/dev-notes) · ?world=one|two|three|eight|sixty|over|none (pages worked out from made-up notes that
 * name subjects: pages/dev-worlds) · ?world=live-one|apart|few|many|none|slow|long (the same notes on a pretend session) · `off` puts the samples back
 * (noted/use-noted). Memory: /mepedia/memory. Page: /mepedia/<id> (see PageScreen). The full-screen graph: /mepedia/grow. Lab: src/features/mepedia/devRoutes.ts.
 */
import { useLocalSearchParams } from "expo-router";
import { useEffect, useLayoutEffect, useState } from "react";

import { setDevClock } from "@/features/things/time";

import { setDevNoted, setDevPages, useMepediaSource } from "./noted/use-noted";
import type { PagesSource } from "./pages/source";
import { MepediaTab } from "./tab/MepediaTab";

/** The sample pages' dev sets (`?state=`), where the source has them. */
const DEV_SETS: readonly string[] = ["default", "empty", "imported"];

export function MepediaScreen() {
  const params = useLocalSearchParams<Record<string, string>>();
  const { noted, world } = params;
  // dev, in the sample-data build only: `?noted=<state>` stands the tab on a pretend session in that state (noted/use-noted)
  useLayoutEffect(() => setDevNoted(noted), [noted]);
  // and `?world=<world>` on pages worked out from made-up notes (pages/dev-worlds)
  useLayoutEffect(() => setDevPages(world), [world]);
  const source = useMepediaSource();
  useDevSet(source.pages, params);
  return <MepediaTab source={source} params={params} />;
}

/** Dev: a set of sample pages (`?state=`) and the clock (`?at=`). */
function useDevSet(source: PagesSource, params: Readonly<Record<string, string | undefined>>) {
  useState(() => setDevClock(params.at));
  useEffect(() => {
    if (!__DEV__) return;
    const set = DEV_SETS.find((each) => each === params.state);
    if (set || params.at) source.devLoad?.(set ?? "default");
    // once, as the tab appears
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
