/**
 * Where the global player floats on a phone, and the room Music's pages leave for it. The player itself is the app's (`@/audio/GlobalPlayerSlot`), over
 * every route: Music has no player of its own.
 */
import { nav } from "@/design";
import { barRoom, foot } from "./model";

/** How far above the screen's foot the tab bar's top is on a phone: where the global player floats, and the clearance a page owes the bar. */
export const barClearance = (bottomInset: number): number => barRoom(bottomInset, nav.bar, nav.side);

/** The foot of Now Playing's scroll: see `foot`. */
export const nowPlayingFoot = (bottomInset: number, wide: boolean): number => foot(bottomInset, wide, nav.bar, nav.side);

/** The room Music's pages leave at their foot for the global player and the bar under it. */
export const FOOT_ROOM = 140;
