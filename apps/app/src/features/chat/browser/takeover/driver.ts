// What the person's gestures do to the box and to the picture:
//   tap = a click where the finger is, the pointer first; a second tap near the first = a double click there;
//   two-finger tap = right click, three = middle; long press = the right button held until the finger lifts;
//   two fingers dragging = the page's wheel, a click at a time (see WHEEL_PIXELS), at their midpoint;
//   Pan and zoom on (the default): one finger drags the picture, and what it pushes past an edge scrolls the page; two fingers pinching zoom it, 1x to 3x;
//   Pan and zoom off: one finger is the mouse, left button held, to select text and drag; a pinch is Ctrl and the wheel, zooming the page itself.
import { BUTTON, KEYSYM, nekoInput } from "../../../../core/browser/input";

import type { Gesture, Point } from "./gestures";
import { type Frame, fitted, pan, pinch, reveal, type Size, scaleOf, settle, toScreen, type Viewport } from "./viewport";

/**
 * How far, in points, a finger travels for one wheel click. The page moves about two
 * thirds as far as the finger does; one click here moves the page this many of the box's pixels, so the same two thirds is a click for each
 * `WHEEL_PIXELS * scale / FOLLOW` points of finger, at any size of picture.
 */
export const WHEEL_PIXELS = 180;
export const FOLLOW = 0.65;
export const MIN_WHEEL_POINTS = 40;
export const MAX_WHEEL_POINTS = 260;
/** How much a pinch's fingers spread, in points, for one Ctrl and wheel click, with Pan and zoom off. */
export const PINCH_POINTS = 75;
/** The wheel's amount for one click: neko's server presses the wheel button this many times (measured on the box, see the lane notes). */
export const WHEEL_CLICK = 1;
/** The keysym of the digit 0, which with Ctrl puts Chrome's page zoom back to 100%. */
const ZERO = 0x30;

/**
 * Where a touch's pointer rests once the fingers are up: the box's top-right pixel, which is the empty strip of the window's tab bar and no
 * page's content. The pointer is a mouse's, so it stays where a tap or a scroll last put it; left on a link, the page keeps drawing that link
 * as hovered long after the finger has gone (a touch screen has no hover to keep).
 */
export const PARKED = (screen: Size): Point => ({ x: Math.max(0, screen.width - 1), y: 0 });

/**
 * How long after the last input the pointer is parked. A move sent right behind a click's button release cancels the click in Chrome (the link
 * is hovered, not followed: measured on the box with neko's own data channel, a tap with the move in the same tick or 0 to 100 ms behind the
 * release is lost, a tap with the move 100 ms or more behind it follows the link), so the pointer waits for the click to land.
 */
export const PARK_AFTER_MS = 150;

export interface Surface {
  readonly frame: Frame;
  readonly screen: Size;
  readonly view: Viewport;
}

export interface DriverParts {
  surface(): Surface;
  /** Input for the box. */
  send(messages: readonly ArrayBuffer[]): void;
  /** The picture moved or zoomed. */
  moved(view: Viewport): void;
  /** Where the pointer is now, in the box's pixels, for the cursor drawn over the picture; undefined once it has left the page, so none is drawn. */
  pointer(at: Point | undefined, pressed: boolean): void;
  /** Runs `run` after `ms`; what it returns cancels it. */
  later(ms: number, run: () => void): () => void;
}

export class Driver {
  readonly #parts: DriverParts;
  /** Pan and zoom: on by default. */
  panning = true;
  #pinchFrom: { view: Viewport; anchor: Point; distance: number } | undefined;
  #wheel = { x: 0, y: 0 };
  #lastPinch = 0;
  #pageZoomed = false;
  /** The pointer is resting off the page: no touch has moved it since. */
  #parked = true;
  /** The box's pixel the person last clicked: the field the page's keyboard types into, which `reveal` keeps in sight. */
  #touched: Point | undefined;
  /** The park that waits for a click to land, until it goes or other input comes first. */
  #cancelPark: (() => void) | undefined;

  constructor(parts: DriverParts) {
    this.#parts = parts;
  }

  /** Whether the page itself was zoomed (a pinch with Pan and zoom off, or Ctrl and a plus or minus), which Chrome keeps for the site. */
  get pageZoomed(): boolean {
    return this.#pageZoomed;
  }

  /** The page was zoomed by a key (Ctrl and plus, minus or equals). */
  zoomedByKey(): void {
    this.#pageZoomed = true;
  }

  /**
   * Puts the page's own zoom back to 100% (Ctrl and 0) if this view changed it: Chrome keeps a site's zoom in the box's profile, so left alone
   * it would come back on the next task's page. Returns whether it sent anything.
   */
  resetPageZoom(): boolean {
    if (!this.#pageZoomed) {
      return false;
    }
    this.#pageZoomed = false;
    this.#out([nekoInput.key(KEYSYM.control, true), nekoInput.key(ZERO, true), nekoInput.key(ZERO, false), nekoInput.key(KEYSYM.control, false)]);
    return true;
  }

  /** The box's pixel under a point of the frame. */
  #remote(at: Point): Point {
    const { frame, screen, view } = this.#parts.surface();
    return toScreen(frame, screen, view, at);
  }

  #point(at: Point, pressed = false): ArrayBuffer {
    const r = this.#remote(at);
    this.#parts.pointer(r, pressed);
    this.#parked = false;
    return nekoInput.move(r.x, r.y);
  }

  /** Input for the box: any park that was waiting is called off, since the pointer is about to move again. */
  #out(messages: readonly ArrayBuffer[]): void {
    this.#cancelPark?.();
    this.#cancelPark = undefined;
    this.#parts.send(messages);
  }

  /**
   * Every finger is up: the pointer leaves the page, so nothing stays hovered. It goes `PARK_AFTER_MS` after the click or the scroll that last
   * used it, and only when a touch moved it and no other input came first; the drawn cursor goes with it, so no arrow is left where the finger last
   * was. A real mouse never calls this.
   */
  release(): void {
    if (this.#parked || this.#cancelPark !== undefined) {
      return;
    }
    this.#cancelPark = this.#parts.later(PARK_AFTER_MS, () => {
      this.#cancelPark = undefined;
      if (this.#parked) {
        return;
      }
      this.#parked = true;
      this.#parts.pointer(undefined, false);
      const at = PARKED(this.#parts.surface().screen);
      this.#parts.send([nekoInput.move(at.x, at.y)]);
    });
  }

  #click(at: Point, button: number): void {
    this.#touched = this.#remote(at);
    this.#out([this.#point(at, true), nekoInput.button(button, true), nekoInput.button(button, false)]);
  }

  /** The wheel, `x` and `y` points of finger travel: whole clicks go, the rest waits for more. neko's wheel is positive upward and to the left, so a finger moving down (the page following it up) is positive. */
  #scroll(at: Point, x: number, y: number): void {
    const { frame, screen, view } = this.#parts.surface();
    const per = Math.min(MAX_WHEEL_POINTS, Math.max(MIN_WHEEL_POINTS, (WHEEL_PIXELS * scaleOf(frame, screen, view.zoom)) / FOLLOW));
    this.#wheel = { x: this.#wheel.x + x, y: this.#wheel.y + y };
    const clicks = { x: Math.trunc(this.#wheel.x / per), y: Math.trunc(this.#wheel.y / per) };
    if (clicks.x === 0 && clicks.y === 0) {
      return;
    }
    this.#wheel = { x: this.#wheel.x - clicks.x * per, y: this.#wheel.y - clicks.y * per };
    this.#out([this.#point(at), nekoInput.scroll(clicks.x * WHEEL_CLICK, clicks.y * WHEEL_CLICK)]);
  }

  /** A mouse wheel or a trackpad's scroll on the picture, in points: the page scrolls as it does with two fingers. */
  wheel(at: Point, dx: number, dy: number): void {
    // The wheel's own sign: down is positive, as the page's.
    this.#scroll(at, -dx, -dy);
  }

  /** The box's pixel under a point of the frame. */
  remote(at: Point): Point {
    return this.#remote(at);
  }

  /** Input of a real mouse, sent as it is; `at` is where the pointer is, for the cursor drawn. */
  raw(messages: readonly ArrayBuffer[], at: Point, pressed: boolean): void {
    this.#parts.pointer(at, pressed);
    this.#out(messages);
  }

  /** The picture whole again (the box's screen changed, or the frame did). */
  settle(): void {
    const { frame, screen, view } = this.#parts.surface();
    this.#parts.moved(settle(frame, screen, view));
  }

  /**
   * The picture moved the least that puts the last clicked place in the frame's view. The device's keyboard took the bottom of the stage and the frame is
   * what it left: the field the person tapped, which the keyboard is for, is not under it. One rule for every size and turn of the screen; nothing was
   * clicked yet, nothing moves.
   */
  reveal(): void {
    const touched = this.#touched;
    if (touched === undefined) {
      return;
    }
    const { frame, screen, view } = this.#parts.surface();
    const next = reveal(frame, screen, view, touched);
    if (next.x !== view.x || next.y !== view.y) {
      this.#parts.moved(next);
    }
  }

  fit(): void {
    const { frame, screen } = this.#parts.surface();
    this.#parts.moved(fitted(frame, screen));
  }

  handle(gesture: Gesture): void {
    const { frame, screen, view } = this.#parts.surface();
    switch (gesture.kind) {
      case "tap":
        // The first tap clicked where it landed; the second, within reach of it, is the second click of a double click at that same point.
        // (the pointer left the page when the first finger lifted, so the second click goes back to that point first)
        if (gesture.count === 2) {
          this.#click(gesture.at, BUTTON.left);
        } else {
          this.#click(gesture.at, BUTTON.left);
        }
        return;
      case "twotap":
        this.#click(gesture.at, BUTTON.right);
        return;
      case "threetap":
        this.#click(gesture.at, BUTTON.middle);
        return;
      case "longpress":
        if (gesture.phase === "start") {
          this.#out([this.#point(gesture.to, true), nekoInput.button(BUTTON.right, true)]);
        } else if (gesture.phase === "move") {
          this.#out([this.#point(gesture.to, true)]);
        } else {
          this.#out([this.#point(gesture.to), nekoInput.button(BUTTON.right, false)]);
        }
        return;
      case "twodrag":
        this.#scroll(gesture.at, gesture.by.x, gesture.by.y);
        return;
      case "drag":
        if (!this.panning) {
          if (gesture.phase === "start") {
            this.#out([this.#point(gesture.to, true), nekoInput.button(BUTTON.left, true)]);
          } else if (gesture.phase === "move") {
            this.#out([this.#point(gesture.to, true)]);
          } else {
            this.#out([this.#point(gesture.to), nekoInput.button(BUTTON.left, false)]);
          }
          return;
        }
        if (gesture.phase === "start") {
          this.#wheel = { x: 0, y: 0 };
        } else if (gesture.phase === "move") {
          const moved = pan(frame, screen, view, gesture.by.x, gesture.by.y);
          if (moved.view !== view && (moved.view.x !== view.x || moved.view.y !== view.y)) {
            this.#parts.moved(moved.view);
          }
          this.#scroll(gesture.to, moved.over.x, moved.over.y);
        }
        return;
      case "pinch":
        if (this.panning) {
          if (gesture.phase === "start") {
            const anchor = toScreen(frame, screen, view, gesture.centre);
            this.#pinchFrom = { view, anchor, distance: gesture.distance };
          } else if (gesture.phase === "move" && this.#pinchFrom) {
            this.#parts.moved(pinch(frame, screen, this.#pinchFrom.view, this.#pinchFrom.anchor, gesture.centre, gesture.spread));
          } else if (gesture.phase === "end") {
            this.#pinchFrom = undefined;
          }
          return;
        }
        // The page's own zoom: Ctrl held, one wheel click for each 75 points the fingers spread or close.
        if (gesture.phase === "start") {
          this.#lastPinch = gesture.distance;
          this.#wheel = { x: 0, y: 0 };
        } else if (gesture.phase === "move") {
          const steps = Math.trunc((gesture.distance - this.#lastPinch) / PINCH_POINTS);
          if (steps !== 0) {
            this.#lastPinch += steps * PINCH_POINTS;
            this.#pageZoomed = true;
            this.#out([
              this.#point(gesture.centre),
              nekoInput.key(KEYSYM.control, true),
              // Spreading zooms in: the wheel turning up.
              nekoInput.scroll(0, steps * WHEEL_CLICK),
              nekoInput.key(KEYSYM.control, false),
            ]);
          }
        }
        return;
      default:
    }
  }
}
