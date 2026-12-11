import { type TypeToken, typeScale } from "@/design";
import { STACK_AT } from "@/features/things/row-layout";
import { useFontScale } from "../../ui/useFontScale";
import type { AgendaKind } from "./agenda";

/** The time column at the default text size. */
export const TIME_W = 66;
export const MARK_W = 22;
export const MARK_GAP = 10;
/** A row's padding over and under its words (the rows sit 20 apart). */
export const ROW_PAD = 10;
/** The canvas around a mark that hides the rail behind it. */
export const MARK_PAD = 2;
/** A site disc in a row's sub line (16: the inline step of the 16 / 24 / 32 / 40 scale). */
export const DISC = 16;

export function useTimeColumn(): { width: number; stacked: boolean; fontScale: number } {
  const fontScale = useFontScale();
  // above this the time moves into the row (Things' rows and the accessory switch at the same point)
  const stacked = fontScale > STACK_AT;
  // why scale it at all below the switch: "12:30 PM" at 135% needs ~84 pt
  return { width: stacked ? 0 : Math.round(TIME_W * Math.max(1, fontScale)), stacked, fontScale };
}

/** How far down from a row's content top the middle of its first line sits, at this text size. */
export function lineMiddle(token: TypeToken, fontScale: number): number {
  return (typeScale[token].lineHeight * fontScale) / 2;
}

/** Your reminders, dates and kept times wear a glyph; your calendar's events a bar in your blue. */
export const AGENDA_GLYPH: Record<AgendaKind, { ios: string; material: string } | null> = {
  event: null,
  reminder: { ios: "bell.fill", material: "notifications" },
  due: { ios: "flag.fill", material: "flag" },
  // a time Sylo keeps clear on your calendar; never a moon (night and sleep are the sealed pod's words)
  kept: { ios: "calendar.badge.checkmark", material: "event_available" },
  // what your Sylo does at set times (Tasks' Routines wears the same)
  routine: { ios: "clock.arrow.circlepath", material: "update" },
};
