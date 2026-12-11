/**
 * Things tab: its own native stack, list → thing.
 *
 * The same stack as every tab (src/nav/TabStack.tsx: canvas behind every screen, no header on the list on any platform: the page
 * draws its own top), plus the task, which is the app's one sheet (ui/DetailSheet, a transparent modal) over the list on every platform.
 */
import { Stack } from "expo-router";

import { TabStack } from "@/nav/TabStack";
import { detailOptions } from "@/ui";

// why: a link straight to a thing (/things/refund: a notification, the web address bar, a dev launch)
// still lands with the list beneath it, so closing the task's sheet never leaves the tab
export const unstable_settings = { anchor: "index" };

export default function ThingsLayout() {
  return (
    <TabStack tab="things">
      <Stack.Screen name="[id]" options={detailOptions} />
    </TabStack>
  );
}
