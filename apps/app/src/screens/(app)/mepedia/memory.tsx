/**
 * Memory (Mepedia → the settings button, Settings → Data controls → Memory settings): the screen lives in src/features/mepedia/MemoryScreen.tsx.
 * The tab's layout lets this route through only where the source has something for the page to hold; anywhere else it leads back to the globe.
 *
 * Dev, in the sample-data build only: ?keeping=<state> stands the setting on a pretend session (features/mepedia/keeping/dev-keeping), and
 * ?noted=<state> the list (the tab's layout reads that one).
 */
import { useLocalSearchParams } from "expo-router";
import { useLayoutEffect } from "react";

import { MemoryScreen } from "@/features/mepedia/MemoryScreen";
import { setDevKeeping } from "@/features/mepedia/noted/use-noted";

export default function MemoryRoute() {
  const { keeping: dev } = useLocalSearchParams<{ keeping?: string }>();
  useLayoutEffect(() => setDevKeeping(dev), [dev]);
  return <MemoryScreen />;
}
