/**
 * /library/<id> is an item's old address (the Library became Drive): it kept working for good, with its query. The item's page: app/file/[id].tsx.
 */
import { type Href, Redirect, useLocalSearchParams } from "expo-router";

import { fileHref } from "@/features/library/drive-route";

export default function LibraryItemRoute() {
  const { id, ...query } = useLocalSearchParams<{ id: string }>();
  return <Redirect href={fileHref(id, query) as Href} />;
}
