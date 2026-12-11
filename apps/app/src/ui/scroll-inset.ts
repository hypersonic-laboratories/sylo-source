import { Platform } from "react-native";

/**
 * `contentInsetAdjustmentBehavior={NEVER_INSET}` on a scroll view: an iOS prop, so only iOS is given it. On the web it reached the DOM element and
 * React warned about it on every page that had one.
 */
export const NEVER_INSET = Platform.OS === "ios" ? ("never" as const) : undefined;
