/**
 * The line under the sidebar's Apps that says the rows reorder with a long press: shown until the person has done it once on this device, then never
 * again (kept in this device's storage, as the Hub's preview note is: features/hub/preview.ts).
 *
 *   const shown = useAppsHint((s) => !s.reordered);
 *   noteReordered();      // after a drop that moved an app
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { safe } from "@/features/stickers/book-seen";

type AppsHint = { reordered: boolean };

export const useAppsHint = create<AppsHint>()(
  persist((): AppsHint => ({ reordered: false }), { name: "sylo.sidebar.apps-reordered", storage: createJSONStorage(() => safe) }),
);

export function noteReordered(): void {
  if (!useAppsHint.getState().reordered) useAppsHint.setState({ reordered: true });
}
