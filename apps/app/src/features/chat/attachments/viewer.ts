/**
 * What pressing a chip over the composer does, as a plain function: a picture opens large, among the other pictures staged; a file opens its
 * preview; a chip that failed tries again (its reason is on the chip). The composer draws what this says.
 */
import { retryable } from "./limits";
import type { Pending } from "./preview/Pending";
import type { Chip } from "./staging";

/** A staged picture the viewer can draw: where this device holds it. */
/** `wait`: the picture is not here yet (or could not come); the viewer is open at once and shows that until a later render of the same `id` brings the `uri`. */
export type LocalPicture = { id: string; name: string; uri: string } | { id: string; name: string; uri?: undefined; wait: Pending };

export type Pressed =
  | { open: "pictures"; pictures: LocalPicture[]; startId: string }
  | { open: "file"; chip: Chip }
  | { open: "retry"; id: string }
  | { open: "nothing" };

/** A picture chip that can be shown large: not failed, and with something to draw it from. */
const shown = (chip: Chip): chip is Chip & { preview: string } => chip.kind === "image" && chip.phase !== "failed" && chip.preview !== undefined;

export function pressOf(chips: readonly Chip[], id: string): Pressed {
  const chip = chips.find((each) => each.id === id);
  if (chip === undefined) return { open: "nothing" };
  if (chip.phase === "failed") return retryable(chip.failure ?? "refused") ? { open: "retry", id } : { open: "nothing" };
  if (chip.kind === "file") return { open: "file", chip };
  if (!shown(chip)) return { open: "nothing" };
  return { open: "pictures", pictures: chips.filter(shown).map((each) => ({ id: each.id, name: each.name, uri: each.preview })), startId: id };
}

/**
 * Where the chip row rests when its content changes: a chip added to a row that already shows some comes into view at the far end, so its x is whole
 * and not clipped by the row's edge (`end`); a row that has just come up, with all it holds at once, starts at its first chip (`start`), not
 * scrolled sideways with the first one cut off; the same count (a chip changing phase) leaves it where it is.
 */
export function chipRowRests(held: number, now: number): "start" | "end" | "stay" {
  if (now <= held) return "stay";
  return held === 0 ? "start" : "end";
}
