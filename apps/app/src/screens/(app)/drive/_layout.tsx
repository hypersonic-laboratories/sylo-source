/**
 * Drive tab: its own native stack, Drive → an item, or Drive → Storage → Apps → an app's folder.
 *
 * The same stack as every tab (src/nav/TabStack.tsx: no system header on any screen), plus an item's page and Storage's, each drawing its own
 * way back and title in its content (nav/PageTop). The routes are the files here: nothing to say of them but their screens.
 */
import { TabStack } from "@/nav/TabStack";

// why: a link straight to an item (/drive/porter-k7q2: the web address bar, a dev launch) still
// lands with Drive beneath it, so the way back is Drive and never leaves the tab
export const unstable_settings = { anchor: "index" };

export default function LibraryLayout() {
  return <TabStack tab="library" />;
}
