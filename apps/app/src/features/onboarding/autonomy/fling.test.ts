// Where the Autonomy track's thumb comes to rest (./fling): a release lands on the stop its projected position points to, never a stop short of it,
// and a strong flick reaches the far end; an index the hand set never moves the thumb again (the late detent of a fast flick).
import { describe, expect, test, vi } from "vitest";

vi.mock("react-native", () => ({ Platform: { OS: "ios" }, PixelRatio: { get: () => 3 } }));
vi.mock("react-native-reanimated", () => ({ ReduceMotion: { Never: "never" }, Easing: { bezier: () => () => 0 }, cubicBezier: () => ({}) }));

const { flingStop, stopUnder, stopWidth, thumbPlace } = await import("./fling");
const { project } = await import("@/design/motion");

/** The track on a 390 pt phone (16 pt gutters) and on the 520 pt onboarding column, inset as AutonomyTrack's TRACK_INSET. */
const TRACKS = [358, 520];
const INSET = 4;
const centreOf = (width: number, stop: number) => INSET + (stop + 0.5) * stopWidth(width, INSET);
/** The stop nearest `x` by distance: worked out apart from the code under test. */
const nearest = (width: number, x: number) => {
  let best = 0;
  for (const stop of [1, 2]) if (Math.abs(centreOf(width, stop) - x) < Math.abs(centreOf(width, best) - x)) best = stop;
  return best;
};

describe("the stop under the thumb", () => {
  test("is each stop at its own centre, the nearest one between, and the end one past an end", () => {
    for (const width of TRACKS) {
      for (const stop of [0, 1, 2]) expect(stopUnder(centreOf(width, stop), width, INSET)).toBe(stop);
      const sw = stopWidth(width, INSET);
      expect(stopUnder(centreOf(width, 0) + sw * 0.4, width, INSET)).toBe(0);
      expect(stopUnder(centreOf(width, 0) + sw * 0.6, width, INSET)).toBe(1);
      expect(stopUnder(-40, width, INSET)).toBe(0);
      expect(stopUnder(width + 40, width, INSET)).toBe(2);
    }
  });

  test("is the first stop before the track is measured", () => {
    expect(stopUnder(120, 0, INSET)).toBe(0);
  });
});

describe("a release", () => {
  test("with no speed lands on the stop it was let go over", () => {
    for (const width of TRACKS) {
      for (let x = 0; x <= width; x += 7) expect(flingStop(x, 0, width, INSET)).toBe(nearest(width, x));
    }
  });

  test("lands on the stop nearest its projected position, from anywhere on the track at any speed, either way", () => {
    for (const width of TRACKS) {
      for (let x = 0; x <= width; x += 11) {
        for (const v of [-4000, -1500, -600, -250, -120, -40, 40, 120, 250, 600, 1500, 4000]) {
          expect(flingStop(x, v, width, INSET), `${width} pt track, let go at ${x} at ${v} pt/s`).toBe(nearest(width, x + project(v)));
        }
      }
    }
  });

  test("heading for the next stop lands there, not on the stop it was let go over", () => {
    for (const width of TRACKS) {
      const sw = stopWidth(width, INSET);
      // let go a third of the way from the first stop to the second (still over the first), moving fast enough to be carried past the half
      const at = centreOf(width, 0) + sw / 3;
      const v = (sw * 0.75) / project(1);
      expect(stopUnder(at, width, INSET)).toBe(0);
      expect(flingStop(at, v, width, INSET)).toBe(1);
      expect(flingStop(centreOf(width, 2) - sw / 3, -v, width, INSET)).toBe(1);
    }
  });

  test("a strong flick reaches the far end, either way, and never past it", () => {
    for (const width of TRACKS) {
      expect(flingStop(centreOf(width, 0), 1500, width, INSET)).toBe(2);
      expect(flingStop(centreOf(width, 2), -1500, width, INSET)).toBe(0);
      expect(flingStop(centreOf(width, 1), 20000, width, INSET)).toBe(2);
      expect(flingStop(centreOf(width, 1), -20000, width, INSET)).toBe(0);
    }
  });
});

describe("where the thumb is, as the page knows it", () => {
  test("a fast flick's late detent and its landing move nothing: the throw goes on to the stop it was heading for", () => {
    // let go on its way from Conservative to Transcendence: the throw lands on 2, and the detent it crossed last (1) reaches the page after it
    const place = thumbPlace(0);
    place.reached(1);
    expect(place.next(1)).toBeUndefined();
    place.reached(2);
    expect(place.next(2)).toBeUndefined();
  });

  test("the landing moves nothing when the detents came in time either", () => {
    const place = thumbPlace(0);
    place.reached(1);
    place.reached(2);
    place.reached(2);
    expect(place.next(2)).toBeUndefined();
  });

  test("a tap, the keys, or a level that loads moves it, from where it was", () => {
    const place = thumbPlace(0);
    expect(place.next(2)).toBe(0);
    expect(place.next(1)).toBe(2);
    expect(place.next(1)).toBeUndefined();
  });

  test("a tap after a throw moves it from where the throw left it", () => {
    const place = thumbPlace(0);
    place.reached(2);
    expect(place.next(2)).toBeUndefined();
    expect(place.next(0)).toBe(2);
  });
});
