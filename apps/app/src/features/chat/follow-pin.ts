import type { LegendListRef } from "@legendapp/list/react-native";
import { createContext } from "react";

/**
 * Whether the thread still follows its end, for the movers that live outside the transcript (the chat screen's scroll to the end when a message arrives,
 * a row's room opening). Each transcript's list handle (what the screen holds as `listRef`) carries its own answer, `held`: on a phone it reads the pin's latch
 * (./useEndFollower.ts), which a finger breaks on the UI thread the moment a drag starts and which a scroll up with no drag breaks in the frame it arrives.
 * It belongs to the handle, so a second transcript (a side chat beside this one) has its own and never answers for this one.
 *
 * Why they ask, and why asking is not enough: they scroll to the end from a frame the JS thread gets to late. While a reply streams it is the busiest thing on
 * the phone, so such a scroll can come after a finger has landed, and an animated scroll to the end then takes the list from under it (owner-chips-7). So the
 * handle's own `scrollToEnd` does not scroll: it hands the move to the follower (./Transcript.tsx), the one mover of the thread, which reads the pin again on the
 * UI thread in the frame it moves and stops the moment the pin breaks. No scroll the app asked for earlier is left in flight to land after the person's.
 */
export type ChatListHandle = LegendListRef & {
  /** The thread follows its end (the pin is on, no finger on the list). Absent on a list that is not a transcript: it follows. */
  held?: () => boolean;
  /** You asked for the latest (the circle, "back to latest"): pinned again, and the follower takes the thread to its end. */
  toLatest?: () => void;
};

/** Whether the thread behind this handle follows its end. */
export const pinHeld = (list: { held?: () => boolean } | null | undefined): boolean => list?.held?.() ?? true;

/**
 * What the composer tells the list at the press of send: its transcript provides it around the composer it renders, so a send reaches the list it was
 * written in (./Composer.tsx). On a phone it takes the thread to the end (./useEndFollower.ts `begin`, pinned again whatever you were reading); the web
 * does the same by aiming at the end as the new rows are measured. Outside a transcript there is none and nothing moves.
 */
export const SendHostContext = createContext<((cut: boolean) => void) | null>(null);
