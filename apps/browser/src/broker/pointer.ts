// How a click reaches its target, as a hand makes it: the pointer travels to the point in a few small steps along a gentle curve, and the button is held
// for a moment before it is let go. A page that watches the mouse sees a pointer that arrived and a press with some length, not a pointer that was nowhere
// and a press of no time. The whole of it adds about 100 ms to a click (93 ms of waiting at most, 82 to 117 ms measured), and none to anything that is not one.

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** The least and most steps of a move, and the pause after each, in ms. */
const STEPS = Object.freeze({ least: 3, most: 4, pauseLeast: 4, pauseMost: 7 });
/** How long the button is held down, in ms. */
export const HOLD_MS = Object.freeze({ least: 35, most: 65 });
/** Where a pointer with no place yet starts from, as a distance from the target on each axis. */
const START_OFFSET = Object.freeze({ xLeast: 60, xMost: 220, yLeast: 30, yMost: 120 });
/** The most the curve bends away from the straight line, as a part of the distance. */
const BEND = 0.06;
/** A distance in pixels per step: a longer way takes more steps, up to the most. */
const PIXELS_PER_STEP = 160;

/** A whole number between `least` and `most`, both included. */
function between(least: number, most: number, random: () => number): number {
  return least + Math.floor(random() * (most - least + 1));
}

/** How long to hold the button down, in ms. */
export function holdMs(random: () => number = Math.random): number {
  return between(HOLD_MS.least, HOLD_MS.most, random);
}

/** How long to wait after a step of a move, in ms. */
export function stepPauseMs(random: () => number = Math.random): number {
  return between(STEPS.pauseLeast, STEPS.pauseMost, random);
}

/** Where a pointer is taken to start when nothing says where it was: up and to the left of the target, as a hand arrives from the toolbar and the page's start. */
export function startFor(target: Point, random: () => number = Math.random): Point {
  const x = target.x - between(START_OFFSET.xLeast, START_OFFSET.xMost, random);
  const y = target.y - between(START_OFFSET.yLeast, START_OFFSET.yMost, random);
  return { x: Math.max(1, x), y: Math.max(1, y) };
}

/** The size of the page's visible area in CSS pixels, which the points on the way stay inside. */
export interface Viewport {
  readonly width: number;
  readonly height: number;
}

/** `value` held between 0 and `last`; with no `last`, only held above 0. */
function within(value: number, last: number | undefined): number {
  return Math.max(0, last === undefined ? value : Math.min(last, value));
}

/**
 * The points a pointer passes from `from` to `target`, ending exactly on `target`: whole pixels, along a curve that bends a little to one side and moves
 * slowly at its ends and faster in the middle. The points on the way stay inside the `viewport` when it is known (a start outside it, as after the
 * viewer resized the screen, is brought in), and the target is the one point left as it is. A pointer less than a pixel from the target has no way
 * to go: the path is empty.
 */
export function pathTo(from: Point, target: Point, random: () => number = Math.random, viewport?: Viewport): Point[] {
  const dx = target.x - from.x;
  const dy = target.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (distance < 1) {
    return [];
  }
  const steps = Math.min(STEPS.most, Math.max(STEPS.least, Math.round(distance / PIXELS_PER_STEP) + 2));
  // The control point is off the middle by a fraction of the distance, to a side a hand happens to take.
  const bend = (random() * 2 - 1) * BEND * distance;
  const control = { x: from.x + dx / 2 - (dy / distance) * bend, y: from.y + dy / 2 + (dx / distance) * bend };
  const points: Point[] = [];
  for (let step = 1; step < steps; step++) {
    const at = step / steps;
    // Ease in and out: slow near the start and the end.
    const t = at * at * (3 - 2 * at);
    const u = 1 - t;
    points.push({
      x: within(Math.round(u * u * from.x + 2 * u * t * control.x + t * t * target.x), viewport === undefined ? undefined : viewport.width - 1),
      y: within(Math.round(u * u * from.y + 2 * u * t * control.y + t * t * target.y), viewport === undefined ? undefined : viewport.height - 1),
    });
  }
  points.push({ x: target.x, y: target.y });
  return points;
}

/** The most and fewest points a drag passes, and the pixels between two of them. */
const DRAG = Object.freeze({ least: 14, most: 36, pixelsPerPoint: 9, wobble: 1.6 });
/** The pauses a drag makes: after the button is down before it moves, between its points, and before the button is let go, in ms. */
export const DRAG_PAUSE_MS = Object.freeze({ grab: { least: 90, most: 160 }, point: { least: 8, most: 22 }, release: { least: 70, most: 140 } });

/** A pause for a drag, in ms, between `least` and `most`. */
export function dragPauseMs(kind: keyof typeof DRAG_PAUSE_MS, random: () => number = Math.random): number {
  return between(DRAG_PAUSE_MS[kind].least, DRAG_PAUSE_MS[kind].most, random);
}

/**
 * The points a held pointer passes from `from` to `target`, ending exactly on `target`, as a hand drags a slider: many small steps, slow at both
 * ends and fast in the middle, off the straight line by a wobble of a pixel or two that changes smoothly, never by more. A slider that checks how the
 * pointer moved sees a person's drag, not a jump. Whole pixels, inside the `viewport` when it is known.
 */
export function dragPath(from: Point, target: Point, random: () => number = Math.random, viewport?: Viewport): Point[] {
  const dx = target.x - from.x;
  const dy = target.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (distance < 1) {
    return [{ x: target.x, y: target.y }];
  }
  const count = Math.min(DRAG.most, Math.max(DRAG.least, Math.round(distance / DRAG.pixelsPerPoint)));
  // Two slow sine waves of a random phase make the wobble, which is zero at both ends so the path starts and ends on the points asked.
  const phaseA = random() * Math.PI * 2;
  const phaseB = random() * Math.PI * 2;
  const points: Point[] = [];
  for (let step = 1; step < count; step++) {
    const at = step / count;
    const t = at * at * (3 - 2 * at);
    const wobble = Math.sin(at * Math.PI) * DRAG.wobble * (0.6 * Math.sin(at * 5 + phaseA) + 0.4 * Math.sin(at * 9 + phaseB));
    const x = from.x + dx * t - (dy / distance) * wobble;
    const y = from.y + dy * t + (dx / distance) * wobble;
    points.push({
      x: within(Math.round(x), viewport === undefined ? undefined : viewport.width - 1),
      y: within(Math.round(y), viewport === undefined ? undefined : viewport.height - 1),
    });
  }
  points.push({ x: target.x, y: target.y });
  return points;
}
