/**
 * Where the words under a chart go. The hour labels sit at fixed places along the axis and Today's "Now" sits wherever the clock is, so the two meet: "Now"
 * over "12 PM" read as one word. Every label gets a box (its text's width at the person's text size) and the boxes decide, never a list of hours:
 * "Now" is kept and slid to stay inside the chart, and a label whose box touches it, or touches a label already kept, is left out.
 *
 *   axisTicks(labels, { width: 342, scale: 1, now: 0.5 })   // { shown: [{ id, left }], now: { left } }
 */
import { t } from "@lingui/core/macro";

export type AxisTick = {
  readonly id: string;
  /** Where the label belongs along the axis, 0 to 1: the middle of its bar. */
  readonly at: number;
  readonly text: string;
  /** `start` begins at `at` (an hour: the label starts at its bar); `middle` is centred on it. */
  readonly align: "start" | "middle";
};

export type Placed = { readonly id: string; readonly left: number };
export type Axis = { readonly shown: readonly Placed[]; readonly now?: { readonly left: number } };

/** What a caption's character takes, in points at the system's text size: wide enough for digits and capitals, so a box is never too small. */
const CHAR = 6.6;
/** The room kept clear between two labels. */
const GAP = 4;
const nowText = () => t`Now`;

/**
 * The text size the axis words are measured at: the person's, but never past the caption style's own cap (`maxFontSizeMultiplier` of caption2), because the words
 * are drawn no larger than that. Measured at the raw size, a year's "10", "11" and "12" would be judged too wide at large sizes and some left out.
 */
export const axisScale = (fontScale: number, cap: number | undefined): number => (cap === undefined ? fontScale : Math.min(fontScale, cap));

export const textWidth = (text: string, scale: number): number => Math.ceil(text.length * CHAR * scale);

export function axisTicks(labels: readonly AxisTick[], o: { width: number; scale: number; now?: number }): Axis {
  const { width, scale } = o;
  if (width <= 0) return { shown: [] };
  const boxes: { left: number; right: number }[] = [];
  let now: { left: number } | undefined;
  if (o.now !== undefined) {
    const w = textWidth(nowText(), scale);
    const left = Math.min(Math.max(o.now * width - w / 2, 0), Math.max(0, width - w));
    now = { left };
    boxes.push({ left, right: left + w });
  }
  const shown: Placed[] = [];
  for (const label of labels) {
    const w = textWidth(label.text, scale);
    const centre = label.at * width;
    // a label that would run past the end of the chart is slid back in, as "Now" is
    const left = Math.min(Math.max(label.align === "middle" ? centre - w / 2 : centre, 0), Math.max(0, width - w));
    const box = { left, right: left + w };
    if (boxes.some((b) => box.left < b.right + GAP && b.left < box.right + GAP)) continue;
    boxes.push(box);
    shown.push({ id: label.id, left });
  }
  return { shown, ...(now === undefined ? {} : { now }) };
}
