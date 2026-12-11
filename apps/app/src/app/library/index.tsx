/**
 * /library is Drive's old address (the Library became Drive): it kept working for good, with its query. Drive's page: app/(app)/drive/index.tsx.
 */
import { type Href, Redirect, useLocalSearchParams } from "expo-router";

import { driveHref } from "@/features/library/drive-route";

export default function LibraryRoute() {
  const query = useLocalSearchParams();
  return <Redirect href={driveHref(undefined, query) as Href} />;
}
