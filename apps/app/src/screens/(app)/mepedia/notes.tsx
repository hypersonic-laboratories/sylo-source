/**
 * The old address of All notes (/mepedia/notes): the sheet now comes up from the root stack (/notes, app/notes.tsx), since a form
 * sheet presented from inside a tab's own stack came up blank on iPhone. A link to the old address (a bookmark, a stale dev link) goes
 * down to the globe and opens the sheet over it, with any query it carried (`?noted=<state>` in the sample-data build).
 *
 * Never a plain replace to /notes: from inside the tab, that would swap the whole app out of the root stack for the sheet.
 */
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";

export default function OldNotesAddress() {
  const params = useLocalSearchParams<Record<string, string>>();
  useEffect(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/mepedia");
    router.push({ pathname: "/notes", params } as Href);
    // once, as the old address is reached
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
