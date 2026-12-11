/**
 * The old address of What Sylo keeps (/mepedia/keeping): the setting is the first part of Memory now (/mepedia/memory,
 * src/features/mepedia/MemoryScreen.tsx). A link to the old address (a bookmark, a stale dev link) opens Memory in its place, with any
 * query it carried (`?keeping=<state>` in the sample-data build).
 */
import { type Href, Redirect, useLocalSearchParams } from "expo-router";

import { MEMORY_HREF } from "@/features/mepedia/memory-view";

export default function OldKeepingAddress() {
  const params = useLocalSearchParams<Record<string, string>>();
  return <Redirect href={{ pathname: MEMORY_HREF, params } as Href} />;
}
