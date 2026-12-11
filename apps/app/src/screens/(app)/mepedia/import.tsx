/**
 * Import memories (Mepedia → Import): the screen lives in src/features/mepedia/ImportScreen.tsx. The tab's layout lets this route
 * through only where the source can bring lines in; anywhere else it leads back to the list. It is handed the globe's pages, so an
 * import that gives birth to the globe plays that moment over it (src/features/mepedia/import-birth.ts).
 */
import { Redirect } from "expo-router";

import { ImportScreen } from "@/features/mepedia/ImportScreen";
import { useImportExtras, useMepediaSource } from "@/features/mepedia/noted/use-noted";

export default function ImportMemoriesRoute() {
  const { brings, hasPages, pages } = useMepediaSource();
  const extras = useImportExtras();
  if (brings === undefined) return <Redirect href="/mepedia" />;
  // the globe over the notes, where an import that gives birth to it plays the moment
  return <ImportScreen source={brings} pages={hasPages} extras={extras} globe={pages.notes !== undefined ? pages : undefined} />;
}
