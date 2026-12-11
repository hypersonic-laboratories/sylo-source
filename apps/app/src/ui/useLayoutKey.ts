/**
 * The layout the app is drawn at, as a hook: a number that goes up at every change of the window's width or the system text size (./layout-epoch.ts
 * says how it counts). It is a count and not a value on purpose: the same width and text size twice (1.0 -> 2.0 -> 1.0) is two changes, and a list
 * that was hidden for them knows it has to measure its rows again.
 */
import { useLayoutEpoch, WEB_SETTLE_MS } from "./layout-epoch";

export { WEB_SETTLE_MS };

/** The layout count now, drawn again at every change; on the web once a resize has settled. */
export const useLayoutKey: () => number = useLayoutEpoch;
