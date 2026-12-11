// Touch gestures for the takeover, as noVNC's gesture handler recognises them: the same thresholds
// and the same meanings, so a finger does on our picture what it does in noVNC's viewer. Pure: touches in with their times, gestures out; a timer
// is the caller's to give, so a test runs without a clock.

/** How far, in points, a finger moves before a tap is a drag or a press is no longer one (noVNC's GH_MOVE_THRESHOLD). */
export const MOVE_THRESHOLD = 50;
/** How long a finger stays down, within the threshold, before it is a long press (noVNC's GH_LONGPRESS_TIMEOUT). */
export const LONGPRESS_MS = 1000;
/** How soon, and how near, a second tap is a double tap (noVNC's GH_DOUBLETAP_TIMEOUT and threshold). */
export const DOUBLETAP_MS = 1000;
export const DOUBLETAP_THRESHOLD = 50;
/** How long after the first finger the others may land and still be one gesture (noVNC's GH_MULTITOUCH_TIMEOUT). */
export const MULTITOUCH_MS = 250;
/** How far two fingers move, as a pinch or a drag, before the gesture is one or the other. */
export const MULTI_THRESHOLD = 20;

export interface Point {
  readonly x: number;
  readonly y: number;
}

export type Phase = "start" | "move" | "end";

export type Gesture =
  /** A tap: `count` 2 is its second, which clicks where the first did. */
  | { readonly kind: "tap"; readonly at: Point; readonly count: 1 | 2 }
  | { readonly kind: "twotap"; readonly at: Point }
  | { readonly kind: "threetap"; readonly at: Point }
  /** One finger dragging: `to` is where it is, `by` how far it moved since the last event. */
  | { readonly kind: "drag"; readonly phase: Phase; readonly to: Point; readonly by: Point }
  /** A finger held still: the right button is down from `start` until `end`, and follows the finger. */
  | { readonly kind: "longpress"; readonly phase: Phase; readonly to: Point }
  /** Two fingers dragging together: their midpoint, and how far it moved. */
  | { readonly kind: "twodrag"; readonly at: Point; readonly by: Point }
  /** Two fingers spreading or closing: `spread` is their distance over what it was at `start`, `centre` where they are. */
  | { readonly kind: "pinch"; readonly phase: Phase; readonly centre: Point; readonly spread: number; readonly distance: number };

export interface Clock {
  /** Runs `run` after `ms`; what it returns cancels it. */
  later(ms: number, run: () => void): () => void;
  now(): number;
}

interface Finger {
  readonly start: Point;
  readonly at: Point;
  readonly down: number;
}

type Mode = "idle" | "one" | "drag" | "press" | "multi" | "twodrag" | "pinch" | "spent";

const dist = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (points: readonly Point[]): Point => ({
  x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
  y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
});

export class Gestures {
  readonly #emit: (gesture: Gesture) => void;
  readonly #clock: Clock;
  readonly #fingers = new Map<number, Finger>();
  #mode: Mode = "idle";
  #cancelPress: (() => void) | undefined;
  /** The most fingers down at once in this gesture, which a tap's kind comes from. */
  #peak = 0;
  #moved = false;
  #lastTap: { at: Point; time: number } | undefined;
  #pinchStart = 0;
  #last: Point = { x: 0, y: 0 };
  #lastMid: Point = { x: 0, y: 0 };
  #first = 0;

  constructor(emit: (gesture: Gesture) => void, clock: Clock) {
    this.#emit = emit;
    this.#clock = clock;
  }

  down(id: number, x: number, y: number): void {
    const now = this.#clock.now();
    if (this.#fingers.has(id)) {
      return;
    }
    if (this.#fingers.size === 0) {
      this.#mode = "one";
      this.#peak = 0;
      this.#moved = false;
      this.#first = now;
      this.#cancelPress = this.#clock.later(LONGPRESS_MS, () => this.#longpress());
    } else if (this.#mode === "one" && now - this.#first <= MULTITOUCH_MS && this.#fingers.size < 3) {
      this.#cancelPress?.();
      this.#cancelPress = undefined;
      this.#mode = "multi";
    } else if (this.#mode !== "multi" || this.#fingers.size >= 3) {
      // A finger that lands late, or after the gesture settled, is none of it.
      this.#fingers.set(id, { start: { x, y }, at: { x, y }, down: now });
      return;
    }
    this.#fingers.set(id, { start: { x, y }, at: { x, y }, down: now });
    this.#peak = Math.max(this.#peak, this.#fingers.size);
    if (this.#mode === "multi") {
      this.#pinchStart = this.#spread();
      this.#lastMid = mid([...this.#fingers.values()].map((f) => f.at));
    }
    this.#last = { x, y };
  }

  move(id: number, x: number, y: number): void {
    const finger = this.#fingers.get(id);
    if (!finger) {
      return;
    }
    const at = { x, y };
    this.#fingers.set(id, { ...finger, at });
    switch (this.#mode) {
      case "one":
        if (dist(finger.start, at) > MOVE_THRESHOLD) {
          this.#cancelPress?.();
          this.#cancelPress = undefined;
          this.#mode = "drag";
          this.#moved = true;
          this.#emit({ kind: "drag", phase: "start", to: finger.start, by: { x: 0, y: 0 } });
          this.#emit({ kind: "drag", phase: "move", to: at, by: { x: at.x - finger.start.x, y: at.y - finger.start.y } });
          this.#last = at;
        }
        return;
      case "drag":
        this.#emit({ kind: "drag", phase: "move", to: at, by: { x: at.x - this.#last.x, y: at.y - this.#last.y } });
        this.#last = at;
        return;
      case "press":
        this.#emit({ kind: "longpress", phase: "move", to: at });
        return;
      case "multi":
      case "twodrag":
      case "pinch":
        this.#multi();
        return;
      default:
    }
  }

  up(id: number): void {
    const finger = this.#fingers.get(id);
    if (!finger) {
      return;
    }
    this.#fingers.delete(id);
    const now = this.#clock.now();
    switch (this.#mode) {
      case "one": {
        this.#cancelPress?.();
        this.#cancelPress = undefined;
        const prev = this.#lastTap;
        const again = prev !== undefined && now - prev.time <= DOUBLETAP_MS && dist(prev.at, finger.at) <= DOUBLETAP_THRESHOLD;
        this.#emit({ kind: "tap", at: again ? prev.at : finger.at, count: again ? 2 : 1 });
        this.#lastTap = again ? undefined : { at: finger.at, time: now };
        this.#mode = "spent";
        break;
      }
      case "drag":
        this.#emit({ kind: "drag", phase: "end", to: finger.at, by: { x: 0, y: 0 } });
        this.#mode = "spent";
        break;
      case "press":
        this.#emit({ kind: "longpress", phase: "end", to: finger.at });
        this.#mode = "spent";
        break;
      case "multi":
        // All fingers up without a move: two or three fingers tapped. Counted when the last lifts.
        if (this.#fingers.size === 0 && !this.#moved) {
          const at = finger.at;
          this.#emit(this.#peak >= 3 ? { kind: "threetap", at } : { kind: "twotap", at });
        }
        if (this.#fingers.size === 0) {
          this.#mode = "spent";
        }
        break;
      case "twodrag":
        if (this.#fingers.size < 2) {
          this.#mode = "spent";
        }
        break;
      case "pinch":
        if (this.#fingers.size < 2) {
          this.#emit({ kind: "pinch", phase: "end", centre: this.#lastMid, spread: this.#spread() / Math.max(1, this.#pinchStart), distance: this.#spread() });
          this.#mode = "spent";
        }
        break;
      default:
    }
    if (this.#fingers.size === 0) {
      this.#mode = "idle";
      this.#peak = 0;
    }
  }

  /** The touch was taken away (a call, a system gesture): what's in progress ends. */
  cancel(): void {
    this.#cancelPress?.();
    this.#cancelPress = undefined;
    if (this.#mode === "drag") {
      this.#emit({ kind: "drag", phase: "end", to: this.#last, by: { x: 0, y: 0 } });
    } else if (this.#mode === "press") {
      this.#emit({ kind: "longpress", phase: "end", to: this.#last });
    } else if (this.#mode === "pinch") {
      this.#emit({ kind: "pinch", phase: "end", centre: this.#lastMid, spread: 1, distance: this.#pinchStart });
    }
    this.#fingers.clear();
    this.#mode = "idle";
    this.#peak = 0;
  }

  #longpress(): void {
    this.#cancelPress = undefined;
    if (this.#mode !== "one") {
      return;
    }
    const [finger] = [...this.#fingers.values()];
    if (!finger) {
      return;
    }
    this.#mode = "press";
    this.#last = finger.at;
    this.#emit({ kind: "longpress", phase: "start", to: finger.at });
  }

  #spread(): number {
    const [a, b] = [...this.#fingers.values()];
    return a && b ? dist(a.at, b.at) : 0;
  }

  #multi(): void {
    const points = [...this.#fingers.values()].map((f) => f.at);
    const centre = mid(points);
    if (this.#mode === "multi") {
      // Which it is, once the fingers have gone far enough: spreading is a pinch, travelling together a drag; three fingers only tap.
      if (points.length !== 2) {
        return;
      }
      const spread = Math.abs(this.#spread() - this.#pinchStart);
      const starts = [...this.#fingers.values()].map((f) => f.start);
      const away = dist(centre, mid(starts));
      if (spread > MULTI_THRESHOLD && spread >= away) {
        this.#mode = "pinch";
        this.#moved = true;
        this.#emit({ kind: "pinch", phase: "start", centre: mid(starts), spread: 1, distance: this.#pinchStart });
      } else if (away > MULTI_THRESHOLD) {
        this.#mode = "twodrag";
        this.#moved = true;
        this.#lastMid = mid(starts);
      } else {
        return;
      }
    }
    if (this.#mode === "pinch") {
      this.#emit({ kind: "pinch", phase: "move", centre, spread: this.#spread() / Math.max(1, this.#pinchStart), distance: this.#spread() });
      this.#lastMid = centre;
    } else if (this.#mode === "twodrag") {
      this.#emit({ kind: "twodrag", at: centre, by: { x: centre.x - this.#lastMid.x, y: centre.y - this.#lastMid.y } });
      this.#lastMid = centre;
    }
  }
}
