import { describe, expect, it } from "vitest";

import { BUTTON, nekoInput } from "../../../../core/browser/input";

import { Driver, PARK_AFTER_MS, PARKED, WHEEL_CLICK } from "./driver";
import type { Point } from "./gestures";

// The frame is half the box's screen: one click is 180 pixels, 90 points, and a finger goes 90 / 0.65 = 138 points for it.
import { fitted, type Viewport } from "./viewport";

const screen = { width: 768, height: 1536 };
const frame = { width: 384, height: 768 };

function rig() {
  let view: Viewport = fitted(frame, screen);
  const sent: ArrayBuffer[] = [];
  // a clock the test turns: timers run, in order, when it is advanced past them
  let clock = 0;
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const advance = (ms: number) => {
    clock += ms;
    for (const t of timers.filter((x) => x.live && x.at <= clock).sort((a, b) => a.at - b.at)) {
      t.live = false;
      t.run();
    }
  };
  const drawn: (Point | undefined)[] = [];
  const driver = new Driver({
    surface: () => ({ frame, screen, view }),
    send: (m) => sent.push(...m),
    moved: (v) => {
      view = v;
    },
    pointer: (at) => void drawn.push(at),
    later: (ms, run) => {
      const t = { at: clock + ms, run, live: true };
      timers.push(t);
      return () => {
        t.live = false;
      };
    },
  });
  const decode = () =>
    sent.map((m) => {
      const d = new DataView(m);
      const op = d.getUint8(0);
      return op === 1 ? { op: "move", x: d.getUint16(3), y: d.getUint16(5) } : op === 2 ? { op: "scroll", dy: d.getInt16(5) } : { op, code: d.getUint32(3) };
    });
  return { driver, sent, decode, advance, drawn, view: () => view };
}

describe("the takeover's driver", () => {
  it("a tap moves the pointer to the box's pixel, then clicks", () => {
    const { driver, decode } = rig();
    driver.handle({ kind: "tap", at: { x: 192, y: 384 }, count: 1 });
    expect(decode()).toEqual([
      { op: "move", x: 384, y: 768 },
      { op: 5, code: BUTTON.left },
      { op: 6, code: BUTTON.left },
    ]);
  });

  it("a double tap is two clicks at the first tap's point, not three, the pointer going back to it for the second", () => {
    const { driver, decode, advance } = rig();
    driver.handle({ kind: "tap", at: { x: 192, y: 384 }, count: 1 });
    driver.release();
    advance(PARK_AFTER_MS);
    driver.handle({ kind: "tap", at: { x: 192, y: 384 }, count: 2 });
    expect(decode()).toEqual([
      { op: "move", x: 384, y: 768 },
      { op: 5, code: BUTTON.left },
      { op: 6, code: BUTTON.left },
      { op: "move", ...PARKED(screen) },
      { op: "move", x: 384, y: 768 },
      { op: 5, code: BUTTON.left },
      { op: 6, code: BUTTON.left },
    ]);
  });

  describe("after the fingers are up, no hover stays on the page", () => {
    it("the pointer is parked off the page once a tap has clicked, in the top-right corner of the box's screen", () => {
      const { driver, decode, advance } = rig();
      driver.handle({ kind: "tap", at: { x: 192, y: 384 }, count: 1 });
      driver.release();
      // not yet: a move right behind the release cancels the click in Chrome
      expect(decode()).toHaveLength(3);
      advance(PARK_AFTER_MS - 1);
      expect(decode()).toHaveLength(3);
      advance(1);
      const sent = decode();
      expect(sent.slice(0, 3)).toEqual([
        { op: "move", x: 384, y: 768 },
        { op: 5, code: BUTTON.left },
        { op: 6, code: BUTTON.left },
      ]);
      // the click is first and the pointer leaves after it, so the click lands where the finger was
      expect(sent[3]).toEqual({ op: "move", x: screen.width - 1, y: 0 });
      expect(sent).toHaveLength(4);
    });

    it("draws no cursor once the pointer is parked, so no arrow is left where the finger last was", () => {
      const { driver, advance, drawn } = rig();
      driver.handle({ kind: "tap", at: { x: 192, y: 384 }, count: 1 });
      driver.release();
      expect(drawn).toEqual([{ x: 384, y: 768 }]);
      advance(PARK_AFTER_MS);
      expect(drawn).toEqual([{ x: 384, y: 768 }, undefined]);
    });

    it("parks after a scroll, a right click and a held press as well", () => {
      for (const run of [
        (d: Driver) => d.handle({ kind: "twodrag", at: { x: 100, y: 300 }, by: { x: 0, y: -280 } }),
        (d: Driver) => d.handle({ kind: "twotap", at: { x: 10, y: 10 } }),
        (d: Driver) => {
          d.handle({ kind: "longpress", phase: "start", to: { x: 10, y: 10 } });
          d.handle({ kind: "longpress", phase: "end", to: { x: 10, y: 10 } });
        },
      ]) {
        const { driver, decode, advance } = rig();
        run(driver);
        driver.release();
        advance(PARK_AFTER_MS);
        expect(decode().at(-1)).toEqual({ op: "move", x: screen.width - 1, y: 0 });
      }
    });

    it("parks once: a second release, or one with nothing moved, sends nothing", () => {
      const { driver, sent, advance } = rig();
      driver.release();
      advance(PARK_AFTER_MS);
      expect(sent).toEqual([]);
      driver.handle({ kind: "tap", at: { x: 192, y: 384 }, count: 1 });
      driver.release();
      driver.release();
      advance(PARK_AFTER_MS);
      const count = sent.length;
      driver.release();
      advance(PARK_AFTER_MS);
      expect(sent).toHaveLength(count);
    });

    it("another touch before the park goes first and the park waits for its own fingers to lift", () => {
      const { driver, decode, advance } = rig();
      driver.handle({ kind: "tap", at: { x: 192, y: 384 }, count: 1 });
      driver.release();
      advance(PARK_AFTER_MS - 10);
      driver.handle({ kind: "tap", at: { x: 100, y: 100 }, count: 1 });
      advance(PARK_AFTER_MS);
      // the first park was called off: with the second tap's fingers still down the pointer stays on the page
      expect(decode().filter((m) => m.op === "move" && m.x === screen.width - 1)).toEqual([]);
      driver.release();
      advance(PARK_AFTER_MS);
      expect(decode().at(-1)).toEqual({ op: "move", x: screen.width - 1, y: 0 });
    });

    it("a pan of the picture that sent nothing to the box parks nothing", () => {
      const { driver, sent, advance } = rig();
      driver.handle({ kind: "drag", phase: "start", to: { x: 100, y: 100 }, by: { x: 0, y: 0 } });
      driver.handle({ kind: "drag", phase: "move", to: { x: 100, y: 130 }, by: { x: 0, y: 30 } });
      driver.release();
      advance(PARK_AFTER_MS);
      expect(sent).toEqual([]);
    });

    it("a real mouse's own moves stay where the mouse is: raw input is never parked", () => {
      const { driver, sent, advance } = rig();
      driver.raw([nekoInput.move(5, 5)], { x: 5, y: 5 }, false);
      driver.release();
      advance(PARK_AFTER_MS);
      expect(sent).toHaveLength(1);
    });

    it("the parked pixel is on the box's screen, whatever its size", () => {
      expect(PARKED({ width: 512, height: 900 })).toEqual({ x: 511, y: 0 });
      expect(PARKED({ width: 0, height: 0 })).toEqual({ x: 0, y: 0 });
    });
  });

  it("a two-finger tap is a right click", () => {
    const { driver, decode } = rig();
    driver.handle({ kind: "twotap", at: { x: 10, y: 10 } });
    expect(decode()[1]).toEqual({ op: 5, code: BUTTON.right });
  });

  it("with the whole window in view, a drag scrolls the page, a click for each 50 points", () => {
    const { driver, decode } = rig();
    driver.handle({ kind: "drag", phase: "start", to: { x: 100, y: 100 }, by: { x: 0, y: 0 } });
    driver.handle({ kind: "drag", phase: "move", to: { x: 100, y: 190 }, by: { x: 0, y: 90 } });
    expect(decode()).toEqual([]);
    driver.handle({ kind: "drag", phase: "move", to: { x: 100, y: 250 }, by: { x: 0, y: 60 } });
    // 150 points down: one click up (the page follows the finger), 11 left over
    expect(decode().filter((x) => x.op === "scroll")).toEqual([{ op: "scroll", dy: WHEEL_CLICK }]);
  });

  it("a drag on a zoomed picture pans it before it scrolls the page", () => {
    const r = rig();
    r.driver.handle({ kind: "pinch", phase: "start", centre: { x: 192, y: 384 }, spread: 1, distance: 100 });
    r.driver.handle({ kind: "pinch", phase: "move", centre: { x: 192, y: 384 }, spread: 2, distance: 200 });
    expect(r.view().zoom).toBeCloseTo(2);
    r.driver.handle({ kind: "pinch", phase: "end", centre: { x: 192, y: 384 }, spread: 2, distance: 200 });
    const before = r.view().y;
    r.driver.handle({ kind: "drag", phase: "start", to: { x: 100, y: 100 }, by: { x: 0, y: 0 } });
    r.driver.handle({ kind: "drag", phase: "move", to: { x: 100, y: 200 }, by: { x: 0, y: 100 } });
    expect(r.view().y).toBeCloseTo(before + 100);
    expect(r.decode().filter((x) => x.op === "scroll")).toEqual([]);
  });

  it("with Pan and zoom off a drag is the mouse, left button held", () => {
    const r = rig();
    r.driver.panning = false;
    r.driver.handle({ kind: "drag", phase: "start", to: { x: 100, y: 100 }, by: { x: 0, y: 0 } });
    r.driver.handle({ kind: "drag", phase: "end", to: { x: 150, y: 100 }, by: { x: 0, y: 0 } });
    expect(r.decode().map((x) => x.op)).toEqual(["move", 5, "move", 6]);
  });

  it("two fingers scroll the page the way they travel, up is down", () => {
    const { driver, decode } = rig();
    driver.handle({ kind: "twodrag", at: { x: 100, y: 300 }, by: { x: 0, y: -280 } });
    expect(decode().filter((x) => x.op === "scroll")).toEqual([{ op: "scroll", dy: -2 * WHEEL_CLICK }]);
  });
  it("a pinch with Pan and zoom off zooms the page, and the view puts it back to 100% once, with Ctrl and 0", () => {
    const r = rig();
    r.driver.panning = false;
    expect(r.driver.pageZoomed).toBe(false);
    expect(r.driver.resetPageZoom()).toBe(false);
    expect(r.sent).toEqual([]);
    r.driver.handle({ kind: "pinch", phase: "start", centre: { x: 192, y: 384 }, spread: 1, distance: 100 });
    r.driver.handle({ kind: "pinch", phase: "move", centre: { x: 192, y: 384 }, spread: 2, distance: 200 });
    expect(r.driver.pageZoomed).toBe(true);
    r.sent.length = 0;
    expect(r.driver.resetPageZoom()).toBe(true);
    // Ctrl down, "0" down and up, Ctrl up
    expect(r.sent.map((m) => new DataView(m).getUint8(0))).toEqual([3, 3, 4, 4]);
    expect(r.driver.pageZoomed).toBe(false);
    expect(r.driver.resetPageZoom()).toBe(false);
  });

  it("a zoom by key is remembered the same way", () => {
    const r = rig();
    r.driver.zoomedByKey();
    expect(r.driver.resetPageZoom()).toBe(true);
  });

  it("a pinch with Pan and zoom on zooms the picture only: the page's zoom is untouched", () => {
    const r = rig();
    r.driver.handle({ kind: "pinch", phase: "start", centre: { x: 192, y: 384 }, spread: 1, distance: 100 });
    r.driver.handle({ kind: "pinch", phase: "move", centre: { x: 192, y: 384 }, spread: 2, distance: 200 });
    expect(r.driver.pageZoomed).toBe(false);
  });
});

describe("the keyboard's strip", () => {
  it("reveal brings the place last clicked into the strip, and does nothing before anything was clicked", () => {
    const window = { width: 1280, height: 800 };
    let frame: { width: number; height: number; fitHeight?: number } = { width: 700, height: 400 };
    let view: Viewport = fitted(frame, window);
    const driver = new Driver({
      surface: () => ({ frame, screen: window, view }),
      send: () => {},
      moved: (v) => {
        view = v;
      },
      pointer: () => {},
      later: () => () => {},
    });
    // the keyboard comes up before the person has touched anything: nothing moves
    frame = { width: 700, height: 150, fitHeight: 400 };
    view = fitted(frame, window);
    driver.reveal();
    expect(view).toEqual(fitted(frame, window));
    // they tapped a field low on the page (with the keyboard down), then the keyboard took the bottom
    frame = { width: 700, height: 400 };
    view = fitted(frame, window);
    driver.handle({ kind: "tap", at: { x: 150, y: 300 }, count: 1 });
    frame = { width: 700, height: 150, fitHeight: 400 };
    view = fitted(frame, window);
    driver.reveal();
    const placed = 300 + view.y;
    expect(placed).toBeGreaterThanOrEqual(48);
    expect(placed).toBeLessThanOrEqual(150 - 48);
  });
});
