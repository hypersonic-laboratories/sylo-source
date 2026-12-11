import { Platform, useWindowDimensions } from "react-native";

import { useDocking } from "./context";
import { panelFits, panelMax, panelWidth } from "./geometry";
import { roomFor } from "./stack";
import { usePanelStore } from "./store";

/** The panel in this window: whether it docks here, how wide it is, and the widest it can go. Pure arithmetic of the window and the person's width. */
export function useSidePanel() {
  const { width: windowW } = useWindowDimensions();
  const chosen = usePanelStore((s) => s.chosen);
  const opensAt = usePanelStore((s) => s.opensAt);
  const start = usePanelStore((s) => s.start);
  const docking = useDocking();
  // The page starts past the sidebar. The shell tells where (`start`) once it has drawn; a window the panel opens in before that (a reload on the
  // browser's own address) would otherwise count the sidebar as page, and the widest the panel goes would read one way then another.
  const pageW = windowW - start;
  return {
    windowW,
    pageW,
    start,
    fits: Platform.OS === "web" && docking && panelFits(windowW, pageW),
    width: panelWidth(windowW, chosen ?? opensAt, pageW),
    max: panelMax(windowW, pageW),
  };
}

/** The width the page gives up to the panel now (0 when none shows beside it): the shell pads its page by it, and Chat sizes its column to what is left. */
export function useSidePanelRoom(): number {
  const { width } = useSidePanel();
  const stack = usePanelStore((s) => s.stack);
  return roomFor(stack, width);
}
