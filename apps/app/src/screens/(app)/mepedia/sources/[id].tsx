/**
 * One source (/mepedia/sources/<id>): src/features/mepedia/sources/SourceDetailScreen.tsx. The id is the source's opaque name; nothing a
 * person said is ever in a route.
 *
 * Dev, in the sample-data build only: `?world=live-saved` stands Mepedia on a world of made-up notes first (../../../../features/mepedia/noted/dev-saved).
 */
import { Redirect, useLocalSearchParams } from "expo-router";
import { useLayoutEffect } from "react";

import { setDevPages, useMepediaSource } from "@/features/mepedia/noted/use-noted";
import { SourceDetailScreen } from "@/features/mepedia/sources/SourceDetailScreen";

export default function SourceRoute() {
  const mep = useMepediaSource();
  const { id, world } = useLocalSearchParams<{ id?: string; world?: string }>();
  useLayoutEffect(() => setDevPages(world), [world]);
  // a world is stood up in the layout effect above; until it has, the route waits rather than leaving for the index
  if (mep.sources === undefined && typeof world === "string") return null;
  if (mep.sources === undefined || typeof id !== "string" || id === "") return <Redirect href="/mepedia" />;
  return <SourceDetailScreen id={id} mep={mep} sources={mep.sources} />;
}
