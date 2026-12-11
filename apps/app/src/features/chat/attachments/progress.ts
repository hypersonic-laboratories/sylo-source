/**
 * What a chip's own progress bar shows, from where the chip is in the queue (staging.ts): plain functions, so the chip only draws.
 *
 *   queued     no bar, the word Queued: a bar at nothing under it reads as a second, fainter 0%
 *   uploading  a bar from a sliver (the picture is being shrunk before its first part) to full as the parts are kept
 *   ready      no bar: the check says it
 *   failed     no bar: the reason and Retry say it
 */
import type { Chip } from "./staging";

/** The least of the bar that shows once an upload has begun, so the first moment of work is not an empty track. */
export const BAR_FLOOR = 0.04;

export type Bar = { shown: boolean; fraction: number };

export function barOf(chip: Pick<Chip, "phase" | "percent">): Bar {
  if (chip.phase !== "uploading") return { shown: false, fraction: chip.phase === "ready" ? 1 : 0 };
  return { shown: true, fraction: Math.min(1, Math.max(BAR_FLOOR, chip.percent / 100)) };
}

/** What a screen reader reads off a bar. */
export function barValue(chip: Pick<Chip, "phase" | "percent">): { min: number; max: number; now: number } | undefined {
  return chip.phase === "uploading" ? { min: 0, max: 100, now: Math.round(Math.min(100, Math.max(0, chip.percent))) } : undefined;
}
