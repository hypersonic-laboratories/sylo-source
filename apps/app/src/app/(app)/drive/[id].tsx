/**
 * /drive/<id> is a file's old address: the preview is a root route over the shell (src/app/file/[id].tsx), so the tab bar never shows over it.
 * It kept working for good, with its query.
 */
import { type Href, Redirect, useLocalSearchParams } from "expo-router";

import { fileHref } from "@/features/library/drive-route";

export default function DriveItemRoute() {
  const { id, ...query } = useLocalSearchParams<{ id: string }>();
  return <Redirect href={fileHref(id, query) as Href} />;
}
