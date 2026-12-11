/**
 * Watch it grow (/mepedia/grow, ?page=<id> for one page and what is near it): src/features/mepedia/graph/GrowScreen.tsx. Opened from the
 * globe's "Watch it grow" line and from a page's. The page's id is opaque; nothing a person said is ever in a route.
 *
 * Dev, in the sample-data build only: `?grow=<n>` stands Mepedia on n made-up pages in clusters, born in order (300 and 1000 for a
 * frame-time run, with `?fps=1`); `?world=<name>` one of the dev worlds (../../../features/mepedia/pages/dev-worlds).
 */
import { useLocalSearchParams } from "expo-router";
import { useLayoutEffect, useState } from "react";

import { GrowScreen } from "@/features/mepedia/graph/GrowScreen";
import { setDevPages } from "@/features/mepedia/noted/use-noted";

export default function GrowRoute() {
  const { page, grow, world, fps, view } = useLocalSearchParams<{ page?: string; grow?: string; world?: string; fps?: string; view?: string }>();
  const dev = __DEV__ ? (typeof grow === "string" && /^\d{1,4}$/.test(grow) ? `grow-${grow}` : typeof world === "string" ? world : undefined) : undefined;
  const [stood, setStood] = useState(false);
  useLayoutEffect(() => {
    setDevPages(dev);
    setStood(true);
  }, [dev]);
  // a world is stood up in the layout effect above; until it has, the screen waits rather than drawing the samples
  if (dev !== undefined && !stood) return null;
  return (
    <GrowScreen
      pageId={typeof page === "string" ? page : undefined}
      view={view === "facts" || view === "pages" ? view : undefined}
      bench={__DEV__ && fps === "1"}
    />
  );
}
