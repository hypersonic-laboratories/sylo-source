import { describe, expect, it } from "vitest";

import { fitScale, fitted, maxZoom, pan, pictureSize, pinch, REVEAL_MARGIN, reveal, scaleOf, settle, toFrame, toScreen } from "./viewport";

const screen = { width: 768, height: 1536 };
const frame = { width: 400, height: 800 };

describe("a window nearly the frame's shape", () => {
  it("is never cropped: fitted by its width with the bottom bare, or by its height with a sliver of bar at its sides, and at the top", () => {
    const screen = { width: 768, height: 1368 };
    // a frame a little taller than the window: the window's bottom is bare, its top is where the frame's is
    const taller = { width: 380, height: 720 };
    expect(fitScale(taller, screen)).toBeCloseTo(380 / 768);
    expect(fitted(taller, screen)).toEqual({ zoom: 1, x: 0, y: 0 });
    // a frame a little shorter: the whole window is in it, the sides give way
    const shorter = { width: 380, height: 660 };
    expect(fitScale(shorter, screen)).toBeCloseTo(660 / 1368);
    const view = fitted(shorter, screen);
    expect(view.y).toBe(0);
    expect(view.x).toBeGreaterThan(0);
    expect(1368 * fitScale(shorter, screen)).toBeLessThanOrEqual(660 + 1e-9);
    // the web panel's measured case (a 551 by 661 picture area, a 768 by 960 window): the window's last row is in view
    const panel = { width: 551, height: 661 };
    const mode = { width: 768, height: 960 };
    expect(960 * fitScale(panel, mode)).toBeLessThanOrEqual(661 + 1e-9);
    // a window far from the frame's shape is still shown whole and centred
    const wide = { width: 380, height: 720 };
    const landscape = { width: 1280, height: 720 };
    expect(fitScale(wide, landscape)).toBeCloseTo(380 / 1280);
    expect(fitted(wide, landscape).y).toBeGreaterThan(0);
  });
});

describe("a partial zoom-out", () => {
  it("leaves the picture where the whole window sits, never offset by a few points", () => {
    const screen = { width: 768, height: 1368 };
    const taller = { width: 380, height: 720 };
    const whole = fitted(taller, screen);
    // zoomed in, then closed most of the way: the top-left corner is still the frame's
    const anchor = { x: 384, y: 100 };
    const zoomed = pinch(taller, screen, whole, anchor, { x: 190, y: 50 }, 2);
    for (const spread of [0.9, 0.7, 0.55, 0.52]) {
      const next = pinch(taller, screen, zoomed, anchor, { x: 190, y: 50 }, spread);
      expect(next.x).toBeLessThanOrEqual(0);
      expect(next.y).toBeLessThanOrEqual(0);
      const h = 1368 * scaleOf(taller, screen, next.zoom);
      expect(next.y + h).toBeGreaterThanOrEqual(Math.min(720, h) - 1e-9);
    }
    expect(settle(taller, screen, { zoom: 1.02, x: 0, y: 7 }).y).toBe(0);
  });
});

describe("the takeover's picture", () => {
  it("fits the whole window in the frame, centred on the axis it doesn't fill", () => {
    const wide = { width: 600, height: 800 };
    const view = fitted(wide, screen);
    expect(fitScale(wide, screen)).toBeCloseTo(800 / 1536);
    expect(view.zoom).toBe(1);
    expect(view.y).toBe(0);
    expect(view.x).toBeCloseTo((600 - 768 * (800 / 1536)) / 2);
  });

  it("zooms to 3 points a box pixel and no further, and never under the fit", () => {
    expect(maxZoom(frame, screen)).toBeCloseTo(3 / fitScale(frame, screen));
    expect(settle(frame, screen, { zoom: 99, x: 0, y: 0 }).zoom).toBeCloseTo(maxZoom(frame, screen));
    expect(settle(frame, screen, { zoom: 0.2, x: 0, y: 0 }).zoom).toBe(1);
  });

  it("keeps the picture over the frame when panned", () => {
    const z = { zoom: 2, x: 0, y: 0 };
    const w = 768 * fitScale(frame, screen) * 2;
    expect(settle(frame, screen, { ...z, x: 50 }).x).toBe(0);
    expect(settle(frame, screen, { ...z, x: -9999 }).x).toBeCloseTo(frame.width - w);
  });

  it("hands what a drag can't move back as overscroll", () => {
    // Whole window in view: nothing to pan, all of it is for the page.
    const fit = fitted(frame, screen);
    const moved = pan(frame, screen, fit, 0, 120);
    expect(moved.over).toEqual({ x: 0, y: 120 });
    const zoomed = { zoom: 2, x: -100, y: -40 };
    const half = pan(frame, screen, zoomed, 0, 100);
    expect(half.view.y).toBe(0);
    expect(half.over.y).toBe(60);
    expect(half.over.x).toBe(0);
  });

  it("maps frame points to the box's pixels and back", () => {
    const view = { zoom: 2, x: -100, y: -300 };
    const box = toScreen(frame, screen, view, { x: 150, y: 400 });
    const back = toFrame(frame, screen, view, box);
    expect(back.x).toBeCloseTo(150);
    expect(back.y).toBeCloseTo(400);
    expect(toScreen(frame, screen, fitted(frame, screen), { x: -50, y: -50 })).toEqual({ x: 0, y: 0 });
  });

  it("zooms a pinch around the fingers", () => {
    const start = fitted(frame, screen);
    const anchor = toScreen(frame, screen, start, { x: 300, y: 200 });
    const next = pinch(frame, screen, start, anchor, { x: 300, y: 200 }, 2);
    expect(next.zoom).toBeCloseTo(2);
    const under = toFrame(frame, screen, next, anchor);
    expect(under.x).toBeCloseTo(300);
    expect(under.y).toBeCloseTo(200);
    // Closing past the start snaps back to the whole window.
    expect(pinch(frame, screen, next, anchor, { x: 300, y: 200 }, 0.1)).toEqual(fitted(frame, screen));
  });
});

describe("the picture's own size in a panel", () => {
  // the web panel's measured picture area, and the box's two shapes: its phone-shaped start and the nearest mode once the person holds it
  const area = { width: 551, height: 661 };

  it("keeps the box's shape and never passes the area: a tall window is as wide as the height lets it, with no bars of the panel's own around it", () => {
    const watching = pictureSize(area, { width: 768, height: 1536 });
    expect(watching.height).toBe(661);
    expect(watching.width).toBe(330);
    expect(watching.width / watching.height).toBeCloseTo(0.5, 2);
    // the picture is the frame: the whole window fits in it at one scale, so nothing is cropped or stretched
    expect(fitScale(watching, { width: 768, height: 1536 })).toBeCloseTo(330 / 768);
  });

  it("fills the panel's width when the window is as wide as the panel", () => {
    const holding = pictureSize(area, { width: 768, height: 960 });
    expect(holding.width).toBe(528);
    expect(holding.height).toBe(661);
    const wide = pictureSize(area, { width: 1280, height: 720 });
    expect(wide.width).toBe(551);
    expect(wide.height).toBe(309);
  });

  it("is the area's own size for one with nothing in it, and never over it", () => {
    expect(pictureSize({ width: 0, height: 0 }, { width: 768, height: 1536 })).toEqual({ width: 0, height: 0 });
    expect(pictureSize(area, { width: 0, height: 0 })).toEqual(area);
    for (const screen of [
      { width: 768, height: 1664 },
      { width: 1536, height: 640 },
      { width: 1024, height: 1024 },
    ]) {
      const size = pictureSize(area, screen);
      expect(size.width).toBeLessThanOrEqual(area.width);
      expect(size.height).toBeLessThanOrEqual(area.height);
    }
  });
});

// The box's screen follows the picture area's shape while the view holds control (apps/browser/src/broker/screens.ts), so the window is shorter than
// the 768 by 1536 it has while only watched: a quarter of the height is not hidden, the window is that much shorter. These are the shapes that
// follows gives (area in points, the mode the box takes for it), measured on staging and in a box on a Linux worker.
describe("the picture in control, once the box's screen has followed the area", () => {
  const cases = [
    { name: "the web panel at 1280 wide (the owner's measured 440 by 660)", area: { width: 440, height: 660 }, mode: { width: 768, height: 1152 }, wide: true },
    { name: "the web panel on a short window", area: { width: 416, height: 540 }, mode: { width: 768, height: 1024 }, wide: true },
    { name: "a phone's page at 390 wide", area: { width: 358, height: 600 }, mode: { width: 768, height: 1216 }, wide: false },
    { name: "a tall phone's page", area: { width: 358, height: 700 }, mode: { width: 768, height: 1536 }, wide: false },
  ];

  for (const { name, area, mode, wide } of cases) {
    it(`shows every row of the window and maps a click on any of them, for ${name}`, () => {
      const frame = wide ? pictureSize(area, mode) : area;
      const view = fitted(frame, mode);
      const scale = scaleOf(frame, mode, view.zoom);
      // the whole window is in the frame: its last row ends inside it, and so does its last column
      const bottomRight = toFrame(frame, mode, view, { x: mode.width, y: mode.height });
      expect(bottomRight.y).toBeLessThanOrEqual(frame.height + 1e-6);
      expect(bottomRight.x).toBeLessThanOrEqual(frame.width + 1e-6);
      expect(toFrame(frame, mode, view, { x: 0, y: 0 }).y).toBeGreaterThanOrEqual(0);
      // a click at the middle of the window's bottom 80 rows (a page's footer or a fixed bar) lands on a row of those 80, never above them
      const bar = toFrame(frame, mode, view, { x: mode.width / 2, y: mode.height - 40 });
      const hit = toScreen(frame, mode, view, bar);
      expect(hit.y).toBeGreaterThan(mode.height - 80);
      expect(hit.y).toBeLessThanOrEqual(mode.height - 1);
      expect(hit.y).toBeCloseTo(mode.height - 40, 5);
      expect(hit.x).toBeCloseTo(mode.width / 2, 5);
      // the frame's own last row is the window's last or near it: no hidden strip is left under what the frame shows
      const last = toScreen(frame, mode, view, { x: frame.width / 2, y: view.y + mode.height * scale - 0.5 });
      expect(last.y).toBeGreaterThan(mode.height - 2);
      // every row maps back to the point it was drawn at
      for (const y of [0, 1, mode.height / 4, mode.height / 2, mode.height - 2]) {
        const back = toScreen(frame, mode, view, toFrame(frame, mode, view, { x: 100, y }));
        expect(back.y).toBeCloseTo(y, 5);
      }
    });
  }

  it("is the same window drawn whole at the old shape, 768 by 1536, in an area of that shape", () => {
    const area = { width: 330, height: 660 };
    const frame = pictureSize(area, screen);
    expect(frame).toEqual({ width: 330, height: 660 });
    const view = fitted(frame, screen);
    expect(toFrame(frame, screen, view, { x: 768, y: 1536 }).y).toBeCloseTo(660, 5);
  });
});

describe("a tap lands where the finger is, through the shape change of a take-over of the person's own Chrome", () => {
  // Watching, the picture is the page at the desktop's size (landscape, in a phone's portrait frame); once the person holds the browser the page is laid out
  // at a phone's shape (512 wide) and the picture is that. A tap is the finger's point of the frame turned into the page's CSS pixel (`toScreen`), which is
  // what the extension dispatches: the element drawn under the finger is the element that is pressed, at every size the page has and at every zoom.
  const frame = { width: 391, height: 640 };
  const sizes = [
    { name: "the desktop viewport while watching", screen: { width: 1280, height: 800 } },
    { name: "a wide desktop viewport", screen: { width: 1920, height: 1200 } },
    { name: "the phone's viewport while holding it", screen: { width: 512, height: 832 } },
    { name: "a tall phone viewport", screen: { width: 512, height: 1104 } },
  ];

  for (const { name, screen } of sizes) {
    it(`presses the element under the finger, on ${name}`, () => {
      const view = fitted(frame, screen);
      // the elements of the page, by their centres, and where each is drawn
      for (const element of [
        { x: 10, y: 10 },
        { x: screen.width / 2, y: screen.height / 2 },
        { x: screen.width - 12, y: 30 },
        { x: 40, y: screen.height - 20 },
      ]) {
        const finger = toFrame(frame, screen, view, element);
        const pressed = toScreen(frame, screen, view, finger);
        // a finger is a point of the frame at whole points: within one CSS pixel of the element's centre, however the page is scaled to fit
        expect(Math.abs(pressed.x - element.x)).toBeLessThanOrEqual(1 / scaleOf(frame, screen, view.zoom) + 1e-6);
        expect(Math.abs(pressed.y - element.y)).toBeLessThanOrEqual(1 / scaleOf(frame, screen, view.zoom) + 1e-6);
      }
    });

    it(`presses the element under the finger after a pinch and a drag, on ${name}`, () => {
      const start = fitted(frame, screen);
      const anchor = toScreen(frame, screen, start, { x: 200, y: 300 });
      const zoomed = pinch(frame, screen, start, anchor, { x: 200, y: 300 }, 2.2);
      const panned = pan(frame, screen, zoomed, -40, -25).view;
      for (const element of [
        { x: screen.width / 2, y: screen.height / 2 },
        { x: 30, y: 40 },
      ]) {
        const finger = toFrame(frame, screen, panned, element);
        if (finger.x < 0 || finger.y < 0 || finger.x > frame.width || finger.y > frame.height) {
          continue; // scrolled out of the frame: nothing is drawn there to touch
        }
        const pressed = toScreen(frame, screen, panned, finger);
        expect(pressed.x).toBeCloseTo(element.x, 4);
        expect(pressed.y).toBeCloseTo(element.y, 4);
      }
    });
  }

  it("takes the new shape whole, never cropped or off-centre, when the page goes from the desktop's size to the phone's and back", () => {
    const desktop = { width: 1280, height: 800 };
    const phone = { width: 512, height: 832 };
    let view = fitted(frame, desktop);
    // a pinch while watching is not a thing, but a view that was zoomed is brought back whole by the new screen
    view = { ...view, zoom: 2.5, x: -300, y: -200 };
    for (const screen of [phone, desktop, phone]) {
      view = settle(frame, screen, view);
      const w = screen.width * scaleOf(frame, screen, view.zoom);
      const h = screen.height * scaleOf(frame, screen, view.zoom);
      // the picture covers the frame, or is centred in it on the axis it doesn't fill: never a corner of the page where the whole is expected
      expect(view.x <= 1e-9 && view.x >= frame.width - w - 1e-9 ? true : Math.abs(view.x - (frame.width - w) / 2) < 1e-9).toBe(true);
      expect(view.y <= 1e-9 && view.y >= frame.height - h - 1e-9 ? true : Math.abs(view.y - (frame.height - h) / 2) < 1e-9 || view.y === 0).toBe(true);
      view = fitted(frame, screen);
      expect(view.zoom).toBe(1);
      expect(Math.min(w, h)).toBeGreaterThan(0);
    }
    // the phone-shaped page fills a phone-shaped frame edge to edge (the stage shows no bars beside it)
    const filled = fitted({ width: 391, height: 636 }, phone);
    expect(phone.width * scaleOf({ width: 391, height: 636 }, phone, filled.zoom)).toBeCloseTo(391, 5);
  });
});

describe("the keyboard takes the bottom of the stage", () => {
  // a phone on its side: the page's window is 1280 by 800, the stage 700 by 400 before the keyboard, and 150 high after it (the picture is not rescaled)
  const window = { width: 1280, height: 800 };
  const before = { width: 700, height: 400 };
  const after = { width: 700, height: 150, fitHeight: 400 };

  it("keeps the picture at the size it had, cut off by the keyboard, so a field low on the page is out of sight", () => {
    expect(fitScale(after, window)).toBe(fitScale(before, window));
    expect(toFrame(after, window, fitted(after, window), { x: 300, y: 600 }).y).toBeGreaterThan(after.height);
  });

  it("reveal brings the place that was touched into the strip, with a field's room around it", () => {
    const at = { x: 300, y: 600 };
    const view = reveal(after, window, fitted(after, window), at);
    const placed = toFrame(after, window, view, at);
    expect(placed.y).toBeGreaterThanOrEqual(REVEAL_MARGIN);
    expect(placed.y).toBeLessThanOrEqual(after.height - REVEAL_MARGIN);
    expect(placed.x).toBeCloseTo(toFrame(after, window, fitted(after, window), at).x);
    // the least that does it: the picture moved up by no more than the point was below the margin
    expect(view.y).toBeCloseTo(after.height - REVEAL_MARGIN - 300, 5);
    expect(view.zoom).toBe(1);
  });

  it("leaves a place that is already in the strip where it is, and never moves the picture past its own edge", () => {
    const high = { x: 300, y: 150 };
    expect(reveal(after, window, fitted(after, window), high)).toEqual(fitted(after, window));
    const bottom = { x: 300, y: 799 };
    const view = reveal(after, window, fitted(after, window), bottom);
    expect(view.y).toBeGreaterThanOrEqual(after.height - 800 * fitScale(after, window));
  });

  it("goes back to the whole window when the keyboard leaves", () => {
    const view = reveal(after, window, fitted(after, window), { x: 300, y: 600 });
    expect(view.y).toBeLessThan(0);
    expect(settle(before, window, view).y).toBe(0);
  });

  it("a strip too short for the margin brings the point to its middle, and one zoomed in keeps the zoom", () => {
    const thin = { width: 700, height: 60, fitHeight: 400 };
    const view = reveal(thin, window, fitted(thin, window), { x: 300, y: 600 });
    expect(toFrame(thin, window, view, { x: 300, y: 600 }).y).toBeCloseTo(30, 5);
    const zoomed = pinch(after, window, fitted(after, window), { x: 640, y: 400 }, { x: 350, y: 75 }, 2);
    expect(reveal(after, window, zoomed, { x: 640, y: 400 }).zoom).toBe(zoomed.zoom);
  });
});
