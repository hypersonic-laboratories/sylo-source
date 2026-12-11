/**
 * Sources (Mepedia → Sources): the screen lives in src/features/mepedia/sources/SourcesScreen.tsx. The tab's layout lets this
 * route through only where the build has sources; anywhere else it leads back to Mepedia.
 */
import { Redirect } from "expo-router";

import { useMepediaSource } from "@/features/mepedia/noted/use-noted";
import { SourcesScreen } from "@/features/mepedia/sources/SourcesScreen";

export default function SourcesRoute() {
  const { sources } = useMepediaSource();
  if (sources === undefined) return <Redirect href="/mepedia" />;
  return <SourcesScreen source={sources} />;
}
