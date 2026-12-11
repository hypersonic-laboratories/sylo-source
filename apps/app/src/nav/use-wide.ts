/**
 * Whether the shell has no tab bar and is beside its sidebar: the wide web and the desktop window (nav/sylonav/layout.ts `shellGeometry`). There
 * the sidebar lists the tab bar's apps too, since no bar shows them; on a phone it lists only its own.
 */
import { useWindowDimensions } from "react-native";

import { hasRail } from "./sylonav/layout";

export function useWideShell(): boolean {
  return hasRail(useWindowDimensions().width);
}
