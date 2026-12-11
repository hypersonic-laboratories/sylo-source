/**
 * The Hub's own sheets (removing an app, the research preview note) and its notice ("Link copied"), drawn once for its whole stack by the Hub's
 * layout, never by a page. A page under the top one stays mounted (the layout anchors the Hub's home beneath), and a sheet is a Modal that portals out
 * of its page, so a host on every page would draw the same sheet once for each page in the stack; a toast on every page was spoken once for each, and
 * the hidden page's timer cleared the notice while the person held the one in view.
 */
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Toast } from "@/ui/Toast";
import { useHubNotice } from "./notice";
import { PreviewNoteHost } from "./PreviewNote";
import { RemoveSheetHost } from "./RemoveSheet";

export function HubSheets() {
  const notice = useHubNotice();
  const insets = useSafeAreaInsets();
  return (
    <>
      <RemoveSheetHost say={notice.say} />
      <PreviewNoteHost />
      <Toast message={notice.message} assertive={notice.assertive} onDone={notice.clear} bottom={insets.bottom + 84} />
    </>
  );
}
