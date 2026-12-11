/**
 * Where a kept sticker flies: the targets. A screen that shows Sylo registers a target while it is on screen (./use-sticker-target); when a
 * card is kept, the sticker shrinks and flies on `glide` to the target that wins, which squashes once on `pop` as it lands.
 *
 *   const off = registerStickerTarget("bust", { measure, land });   // Chat's header, while Chat is in front
 *   currentTarget()                                                 // the one that wins now, or null (it fades where it is)
 *
 * Which wins, most specific first: Your Sylo's Stickers segment, if it is open (the book: the sticker goes where it's kept); the guide's
 * creature, during onboarding; Sylo's bust in Chat's header, the default. Two of a kind (a screen remounting): the latest wins.
 * Plain data and functions (no React, no React Native), so the choice and the flight's numbers are tested (./targets.test.ts).
 */

export type TargetName = "book" | "guide" | "bust";

/** A box in window coordinates (pt). */
export type Rect = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };

export type StickerTarget = {
  /** Where it is now, in window coordinates; null when it isn't laid out (the sticker then fades where it is). */
  readonly measure: () => Promise<Rect | null>;
  /** The sticker arrived: squash once. */
  readonly land: () => void;
};

const PRIORITY: Readonly<Record<TargetName, number>> = { book: 3, guide: 2, bust: 1 };

const registered: { name: TargetName; target: StickerTarget }[] = [];

/** Register a target; the function returned takes it away again. */
export function registerStickerTarget(name: TargetName, target: StickerTarget): () => void {
  const entry = { name, target };
  registered.push(entry);
  return () => {
    const at = registered.indexOf(entry);
    if (at >= 0) registered.splice(at, 1);
  };
}

/** The target a kept sticker flies to now: the most specific registered, the latest of its kind. */
export function currentTarget(): { name: TargetName; target: StickerTarget } | null {
  let best: { name: TargetName; target: StickerTarget } | null = null;
  for (const entry of registered) {
    if (!best || PRIORITY[entry.name] >= PRIORITY[best.name]) best = entry;
  }
  return best;
}

/**
 * The flight from the sticker's box to the target's: how far its centre travels and the scale it lands at (the target's size, never
 * smaller than a speck it would vanish into).
 */
export function flight(from: Rect, to: Rect): { dx: number; dy: number; scale: number } {
  const dx = to.x + to.w / 2 - (from.x + from.w / 2);
  const dy = to.y + to.h / 2 - (from.y + from.h / 2);
  const scale = from.w > 0 ? Math.max(0.08, Math.min(1, Math.min(to.w, to.h) / from.w)) : 0.2;
  return { dx, dy, scale };
}

/** How long a measure may take before the flight goes without it (ms): a few frames. */
export const MEASURE_MS = 250;

/**
 * A measure, or null when it fails or doesn't answer within `MEASURE_MS`: a view taken off the screen (a target unmounting as the card is
 * kept) never calls `measureInWindow` back, and the card must still go (it fades where it is).
 */
export function measuredWithin(measure: Promise<Rect | null>): Promise<Rect | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), MEASURE_MS);
    measure.then(
      (rect) => {
        clearTimeout(timer);
        resolve(rect);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}
