/**
 * The Calls list's play button: a 36 pt disc inside a 44 pt press target, the least a finger can be asked to hit (Apple's and Material's floor).
 * The press area is the target, not the disc, so the row stays light and the button stays easy. The list takes these styles as they are.
 */
import type { ViewStyle } from "react-native";

import { HIT_TARGET } from "../../ui/hit-area";

/** The one floor for a press on a calls surface (ui/hit-area.ts), re-exported so there is no second number. */
export const MIN_TARGET = HIT_TARGET;
const DISC = 36;

export const ROW_PLAY = {
  hit: { width: MIN_TARGET, height: MIN_TARGET, alignItems: "center", justifyContent: "center", marginStart: 4 },
  disc: { width: DISC, height: DISC, borderRadius: DISC / 2, alignItems: "center", justifyContent: "center" },
} as const satisfies Record<string, ViewStyle>;
