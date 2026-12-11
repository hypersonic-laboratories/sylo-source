/**
 * The bottom bar standing aside for an app that draws its own bottom navigation (bundle rule 48, `app.chrome.nav: "own"`): while that app's page is the one on
 * show, no bar of Sylo's is drawn over it (SyloNav, SyloNav.web, the iPhone's system bar) and the page's bottom is the plain safe area. The person leaves by
 * the header's sidebar button, which every page has (nav/TabHeader.tsx). The Mac and the website's rail are not bars and stay.
 *
 *   useYieldBar("pod-app", ownNav)   // the page asks, while it is focused
 *   useBarYielded()                  // the bars and the tab slot read it
 */
import { useEffect, useId } from "react";
import { create } from "zustand";

import { useScreenFocused } from "@/design";

const useBarYield = create<{ by: string | null }>(() => ({ by: null }));

/**
 * Asks the bar to stand aside while `on` and this screen is focused; let go as it loses focus or unmounts. Each screen's claim is its own: one app's page pushed
 * over another's takes the bar before the one under it lets go, and that one's letting go never drops the new claim.
 */
export function useYieldBar(by: string, on: boolean): void {
  const focused = useScreenFocused();
  const yields = on && focused;
  const own = `${by}:${useId()}`;
  useEffect(() => {
    if (!yields) return;
    useBarYield.setState({ by: own });
    return () => {
      if (useBarYield.getState().by === own) useBarYield.setState({ by: null });
    };
  }, [yields, own]);
}

export function useBarYielded(): boolean {
  return useBarYield((s) => s.by !== null);
}
