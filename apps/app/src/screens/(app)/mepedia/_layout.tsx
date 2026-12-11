/**
 * Mepedia tab: its own native stack: the globe and index → a page → the page's
 * history (/mepedia/<page>/history, and how it read at a change: ?v=<ms>), or a source (/mepedia/sources/<id>). Memory's own
 * pages push here too (the founder's call: memories live in Mepedia): Import memories and Memory,
 * settings-like pages on the grouped ground with an inline title.
 *
 * The same stack as every tab (src/nav/TabStack.tsx: no system header on any screen), plus the page and its history: each draws its own way
 * back and title in its content (nav/PageTop). A page
 * links to other pages, so the stack can grow like a wiki's history; back always walks it.
 *
 * All notes is a sheet over the globe the ROOT stack presents (/notes, app/_layout.tsx): from this stack, a form sheet came up blank on
 * iPhone. Its old address here (/mepedia/notes) goes down to the globe and opens it, only where the pages are the list's notes
 * (`pages.notes`): the globe is always the tab's only front.
 * Memory (/mepedia/memory: what Sylo keeps, the facts' export, Forget everything) is a page of this stack, reachable only where the source has
 * something for it to hold; the setting's old address (/mepedia/keeping) hands over to it. A page's history is reachable only where its pages keep
 * one and a line's source only where they say where lines came from (`pages.has`); elsewhere those routes redirect to /mepedia. Forget everything (/mepedia/forget) and Remove an import (/mepedia/remove) are the list's own pages, reachable only where
 * the source can forget (`does`); Import (/mepedia/import) only where the source can bring lines in (`brings`).
 */
import { Redirect, Stack, useGlobalSearchParams, useSegments } from "expo-router";
import { leadsBackToList } from "@/features/mepedia/noted/source";
import { useMepediaSource } from "@/features/mepedia/noted/use-noted";
import { TabStack } from "@/nav/TabStack";

// why: a link straight to a page (/mepedia/maya: the web address bar, a dev launch, Things) still
// lands with the map beneath it, so the way back is Mepedia and never leaves the tab
export const unstable_settings = { anchor: "index" };

export default function MepediaLayout() {
  // a page's history and sources exist only where its pages have them: anywhere else a link or a stale URL into them lands on the
  // tab's own page, the globe
  // Forget everything and Remove an import belong to a source that can forget, Import to one that can bring lines in, What Sylo keeps
  // to one that has the person's setting, and to no other.
  // With another tab or a route over the app in front, the segments name no page of this tab, and the tab stays as it was
  // (leadsBackToList).
  const source = useMepediaSource();
  const segments = useSegments() as string[];
  // dev, in the sample-data build only: a link straight to a route under the tab with `?noted=<state>` (/mepedia/maya?noted=filed)
  // stands the tab on that state from the route's own first frame; until it has, the rule waits rather than leading back
  const { noted } = useGlobalSearchParams<{ noted?: string }>();
  const standing = __DEV__ && typeof noted === "string" && noted !== "";
  if (!standing && leadsBackToList(segments, source)) return <Redirect href="/mepedia" />;
  return (
    <TabStack tab="mepedia">
      {/* the old address of What Sylo keeps: nothing drawn, it hands over to Memory at once */}
      <Stack.Screen name="keeping" options={{ animation: "none" }} />
      {/* the old address of All notes: nothing drawn, it hands over to /notes at once */}
      <Stack.Screen name="notes" options={{ animation: "none" }} />
    </TabStack>
  );
}
