// Which message's actions are up on a computer (./hover-row.ts), and what a wheel does to them: the rows sliding under a pointer at rest while the
// wheel turns are not each pointed at in turn (each was a render of the message's actions, about 16 a second while the thread scrolled); the one the
// pointer rests on shows its actions once the wheel rests, or at once on a real move or press. The rows themselves take every click, selection and
// swipe all the while: nothing here, nor in the web's transcript, takes the pointer from them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";
import { hoverRow, LINGER_MS, useHoverRow, WHEEL_REST_MS } from "./hover-row";

const shown = () => useHoverRow.getState().shown;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  hoverRow.moved();
  vi.runAllTimers();
  useHoverRow.setState({ shown: null, pinned: null });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a message's actions and the pointer", () => {
  it("show for the message the pointer comes to, and go a moment after it leaves", () => {
    hoverRow.enter("a");
    expect(shown()).toBe("a");
    hoverRow.leave("a");
    vi.advanceTimersByTime(LINGER_MS - 1);
    expect(shown()).toBe("a");
    vi.advanceTimersByTime(1);
    expect(shown()).toBeNull();
  });
});

describe("a message's actions while a wheel turns", () => {
  it("wait for the wheel to rest: the rows passing under the pointer show none, the one it rests on shows its own", () => {
    hoverRow.wheel();
    for (const id of ["a", "b", "c"]) {
      hoverRow.enter(id);
      expect(shown()).toBeNull();
      vi.advanceTimersByTime(40);
      hoverRow.wheel();
      hoverRow.leave(id);
    }
    hoverRow.enter("d");
    vi.advanceTimersByTime(WHEEL_REST_MS - 1);
    expect(shown()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(shown()).toBe("d");
  });

  it("show at once when the pointer really moves or presses", () => {
    hoverRow.wheel();
    hoverRow.enter("a");
    expect(shown()).toBeNull();
    hoverRow.moved();
    expect(shown()).toBe("a");
    // after that the pointer is the person's: a row it comes to shows at once
    hoverRow.enter("b");
    expect(shown()).toBe("b");
  });

  it("show nothing when the wheel rests with the pointer off every message", () => {
    hoverRow.wheel();
    hoverRow.enter("a");
    hoverRow.leave("a");
    vi.advanceTimersByTime(WHEEL_REST_MS);
    expect(shown()).toBeNull();
  });

  // breaks when a wheel takes the pointer from the rows (it went to the list until 150 ms after the last notch, so a click, a selection or a swipe over
  // a wide table during a scroll or a trackpad's glide was lost): the web's transcript only tells the hover store, and sets no pointer events anywhere
  it("is all the web's transcript does with a wheel over its list, and a real move or a press ends it", () => {
    const src = readFileSync(new URL("./Transcript.web.tsx", import.meta.url), "utf8");
    const at = src.indexOf("const onWheel = (e: WheelEvent) => {");
    const wheel = src.slice(at, src.indexOf("const onKey = (e: KeyboardEvent) => {", at));
    expect(wheel).toMatch(/if \(FINE_POINTER\) hoverRow\.wheel\(\);/);
    expect(src).not.toMatch(/pointerEvents = "none"|\.style\.pointerEvents/);
    expect(src).toMatch(/const onPointerDown = \(e: PointerEvent\) => \{\s*hoverRow\.moved\(\);/);
  });
});
