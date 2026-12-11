import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import {
  controllerReading,
  createLiftKeeper,
  type KeyboardReading,
  keyboardReading,
  LIFT_POLL_MS,
  type Lift,
  REDRAW_AFTER_MS,
  repairedLift,
  stillLift,
} from "./keyboard-lift";

/** TypeScript's own reader: the app's tests have no Node types. */
const read = (file: string) => {
  const text = ts.sys.readFile(filePathOf(new URL(file, import.meta.url)));
  if (text === undefined) throw new Error(`can't read ${file}`);
  return text;
};

const down = { visible: false, height: 0 };
const up = { visible: true, height: 800 };

describe("the lift of the chat column against what the keyboard-controller says of the keyboard", () => {
  it("leaves a lift that is right: a keyboard up and ridden, or none up and none lifted", () => {
    expect(repairedLift({ height: -780, progress: 1 }, up)).toBeUndefined();
    expect(repairedLift({ height: 0, progress: 0 }, down)).toBeUndefined();
    expect(repairedLift({ height: 0.5, progress: 0 }, down)).toBeUndefined();
  });

  it("puts a lift left behind by a hide whose last frames were never delivered back to nothing", () => {
    expect(repairedLift({ height: -780, progress: 1 }, down)).toEqual({ height: 0, progress: 0 });
    expect(repairedLift({ height: 0, progress: 1 }, down)).toEqual({ height: 0, progress: 0 });
  });

  it("raises a column left at nothing under a keyboard whose show was never delivered", () => {
    expect(repairedLift({ height: 0, progress: 0 }, up)).toEqual({ height: -800, progress: 1 });
    expect(repairedLift({ height: -100, progress: 0.1 }, up)).toEqual({ height: -800, progress: 1 });
  });

  it("does not chase a keyboard too short to cover the composer: a floating or split one, a hardware keyboard's bar", () => {
    expect(repairedLift({ height: 0, progress: 0 }, { visible: true, height: 90 })).toBeUndefined();
  });

  it("takes two readings of the same lift as a lift at rest, and a moved one as a keyboard in motion", () => {
    expect(stillLift({ height: -300, progress: 1 }, { height: -300, progress: 1 })).toBe(true);
    expect(stillLift({ height: -300, progress: 1 }, { height: -280, progress: 0.9 })).toBe(false);
  });
});

/** The keeper on fake timers, with a lift the test writes as the controller would and a keyboard it names. */
function rig(start: Lift, keyboard: KeyboardReading) {
  const state = { lift: start, keyboard, writes: 0 };
  const keeper = createLiftKeeper({
    read: () => state.lift,
    keyboard: () => state.keyboard,
    write: (l) => {
      state.lift = l;
      state.writes++;
    },
    reapply: () => {},
  });
  return { state, keeper };
}

describe("the window is the one source of what the keyboard is", () => {
  it("reads the controller's visibility and height, and a hidden keyboard as none", () => {
    expect(controllerReading({ isVisible: () => true, state: () => ({ height: 800 }) })).toEqual({ visible: true, height: 800 });
    expect(controllerReading({ isVisible: () => false, state: () => ({ height: 800 }) })).toEqual({ visible: false, height: 0 });
  });

  const latchUp = { isVisible: () => true, state: () => ({ height: 800 }) };

  it("takes the window's word over a controller latch that missed the hide", () => {
    expect(keyboardReading({ visible: false, height: 0 }, latchUp)).toEqual({ visible: false, height: 0 });
    expect(keyboardReading({ visible: true, height: 812 }, latchUp)).toEqual({ visible: true, height: 812 });
  });

  it("falls back to the controller where the window cannot say: iOS, the web, a binary without ime, below Android 11", () => {
    expect(keyboardReading(null, latchUp)).toEqual({ visible: true, height: 800 });
    expect(keyboardReading(undefined, latchUp)).toEqual({ visible: true, height: 800 });
  });

  it("without the window, a controller latch counts only while a text field holds the focus (an older Samsung's back-gesture dismiss)", () => {
    expect(keyboardReading(null, latchUp, () => false)).toEqual({ visible: false, height: 0 });
    expect(keyboardReading(undefined, latchUp, () => false)).toEqual({ visible: false, height: 0 });
    expect(keyboardReading(null, latchUp, () => true)).toEqual({ visible: true, height: 800 });
    // the window's own word is never second-guessed by the focus
    expect(keyboardReading({ visible: true, height: 812 }, latchUp, () => false)).toEqual({ visible: true, height: 812 });
  });

  it("is what the chat column's keeper reads: never the controller's latch on its own", () => {
    const column = read("./KeyboardColumn.tsx");
    expect(column).toContain("keyboardReading(SyloInsets?.ime?.(), KeyboardController, textFieldFocused)");
    expect(column).not.toMatch(/keyboard: \(\) => controllerReading/);
  });

  describe("in the keeper", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    function windowRig(start: Lift, window: KeyboardReading | null | undefined, focused = true) {
      const state = { lift: start, writes: 0 };
      const keeper = createLiftKeeper({
        read: () => state.lift,
        keyboard: () => keyboardReading(window, latchUp, () => focused),
        write: (l) => {
          state.lift = l;
          state.writes++;
        },
        reapply: () => {},
      });
      return { state, keeper };
    }

    it("brings a lift to 0 on a binary with no window reading when no text field holds the focus, whatever the stuck latch says", () => {
      const { state, keeper } = windowRig({ height: -800, progress: 1 }, undefined, false);
      keeper.wake();
      vi.advanceTimersByTime(1500);
      expect(state.lift).toEqual({ height: 0, progress: 0 });
      keeper.stop();
    });

    it("never raises a lift the hide's frames brought to 0 because a latch that missed the hide still says up (R7)", () => {
      const { state, keeper } = windowRig({ height: 0, progress: 0 }, { visible: false, height: 0 });
      keeper.wake();
      vi.advanceTimersByTime(15_000);
      expect(state.writes).toBe(0);
      expect(state.lift).toEqual({ height: 0, progress: 0 });
      keeper.stop();
    });

    it("brings a lift left under a window with no keyboard to 0 within a second, whatever the latch says", () => {
      const { state, keeper } = windowRig({ height: -800, progress: 1 }, { visible: false, height: 0 });
      keeper.wake();
      vi.advanceTimersByTime(1000);
      expect(state.lift).toEqual({ height: 0, progress: 0 });
      keeper.stop();
    });

    it("reads the controller when the window cannot say, so an older binary behaves as before", () => {
      const { state, keeper } = windowRig({ height: -800, progress: 1 }, undefined);
      keeper.wake();
      vi.advanceTimersByTime(10_000);
      expect(state.writes).toBe(0);
      expect(state.lift).toEqual({ height: -800, progress: 1 });
      keeper.stop();
    });
  });
});

describe("the level-triggered repair of the lift", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("brings a lift of -300 under a keyboard the controller calls hidden back to 0 with no event fired, within 600 ms of mounting", () => {
    const { state, keeper } = rig({ height: -300, progress: 1 }, down);
    keeper.wake();
    vi.advanceTimersByTime(600);
    expect(state.lift).toEqual({ height: 0, progress: 0 });
    keeper.stop();
  });

  it("waits for a second sighting: one check under a hidden keyboard is a hide still arriving", () => {
    const { state, keeper } = rig({ height: -300, progress: 1 }, down);
    keeper.wake();
    vi.advanceTimersByTime(LIFT_POLL_MS - 1);
    expect(state.writes).toBe(0);
    vi.advanceTimersByTime(LIFT_POLL_MS);
    expect(state.writes).toBe(1);
    keeper.stop();
  });

  it("does not repair a hide that completes between the two checks", () => {
    const { state, keeper } = rig({ height: -300, progress: 1 }, down);
    keeper.wake();
    vi.advanceTimersByTime(10);
    state.lift = { height: 0, progress: 0 };
    vi.advanceTimersByTime(5000);
    expect(state.writes).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("schedules nothing at rest: a lift of 0 with the keyboard down leaves no timer after its check", () => {
    const { keeper } = rig({ height: 0, progress: 0 }, down);
    expect(vi.getTimerCount()).toBe(0);
    keeper.wake();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops checking once the lift is repaired", () => {
    const { keeper } = rig({ height: -300, progress: 1 }, down);
    keeper.wake();
    vi.advanceTimersByTime(2 * LIFT_POLL_MS);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never touches a keyboard that is up with its lift right, however long it stays", () => {
    const { state, keeper } = rig({ height: -780, progress: 1 }, up);
    keeper.wake();
    vi.advanceTimersByTime(10_000);
    expect(state.writes).toBe(0);
    expect(state.lift).toEqual({ height: -780, progress: 1 });
    keeper.stop();
  });

  it("raises a column under a keyboard the controller says is up, once the lift has held still", () => {
    const { state, keeper } = rig({ height: 0, progress: 0 }, up);
    keeper.wake();
    vi.advanceTimersByTime(1);
    expect(state.writes).toBe(0);
    vi.advanceTimersByTime(LIFT_POLL_MS);
    expect(state.lift).toEqual({ height: -800, progress: 1 });
    keeper.stop();
  });

  it("never writes a partial lift held still under a visible keyboard: a finger holding an interactive dismiss", () => {
    const { state, keeper } = rig({ height: -300, progress: 0.4 }, up);
    keeper.wake();
    vi.advanceTimersByTime(10_000);
    expect(state.writes).toBe(0);
    expect(state.lift).toEqual({ height: -300, progress: 0.4 });
    keeper.stop();
  });

  it("leaves a lift that is moving to the controller", () => {
    const { state, keeper } = rig({ height: -100, progress: 0.1 }, up);
    keeper.wake();
    vi.advanceTimersByTime(1);
    state.lift = { height: -400, progress: 0.5 };
    vi.advanceTimersByTime(LIFT_POLL_MS);
    expect(state.writes).toBe(0);
    state.lift = { height: -780, progress: 1 };
    vi.advanceTimersByTime(5000);
    expect(state.writes).toBe(0);
    keeper.stop();
  });

  it("follows a keyboard that goes down later: a lift left behind is found by the poll alone", () => {
    const { state, keeper } = rig({ height: -780, progress: 1 }, up);
    keeper.wake();
    vi.advanceTimersByTime(2000);
    state.keyboard = down;
    vi.advanceTimersByTime(2 * LIFT_POLL_MS);
    expect(state.lift).toEqual({ height: 0, progress: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stop clears the timer", () => {
    const { keeper } = rig({ height: -300, progress: 1 }, down);
    keeper.wake(350);
    keeper.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("a window that had the focus over ours leaves the column where the keyboard was, with every shared value right", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function redrawing(start: Lift) {
    const state = { lift: start, reapplied: 0 };
    const keeper = createLiftKeeper({
      read: () => state.lift,
      keyboard: () => down,
      write: (l) => {
        state.lift = l;
      },
      reapply: () => {
        state.reapplied++;
      },
    });
    return { state, keeper };
  }

  it("applies the column's styles again, once, when the window is back and the lift is at 0 (writing the same values changes nothing on the screen)", () => {
    const { state, keeper } = redrawing({ height: 0, progress: 0 });
    keeper.redraw();
    vi.advanceTimersByTime(REDRAW_AFTER_MS - 1);
    expect(state.reapplied).toBe(0);
    vi.advanceTimersByTime(1);
    expect(state.reapplied).toBe(1);
    vi.advanceTimersByTime(10_000);
    expect(state.reapplied).toBe(1);
    keeper.stop();
  });

  it("applies nothing over a lift that is not at 0: a keyboard up or in motion draws its own frames", () => {
    const { state, keeper } = redrawing({ height: -336, progress: 1 });
    keeper.redraw();
    vi.advanceTimersByTime(REDRAW_AFTER_MS * 3);
    expect(state.reapplied).toBe(0);
    keeper.stop();
  });

  it("starts the wait again when the window comes back twice, and leaves no timer once it has applied or been stopped", () => {
    const { state, keeper } = redrawing({ height: 0, progress: 0 });
    keeper.redraw();
    vi.advanceTimersByTime(REDRAW_AFTER_MS - 10);
    keeper.redraw();
    vi.advanceTimersByTime(REDRAW_AFTER_MS - 1);
    expect(state.reapplied).toBe(0);
    vi.advanceTimersByTime(1);
    expect(state.reapplied).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    keeper.redraw();
    keeper.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is what the chat column does when a window comes back: AppState focus and active both redraw, through the one styles-off switch", () => {
    const column = read("./KeyboardColumn.tsx");
    expect(column).toMatch(/const back = \(\) => \{\s+keeper\.wake\(\);\s+keeper\.redraw\(\);/);
    expect(column).toMatch(/AppState\.addEventListener\("focus", back\)/);
    expect(column).toMatch(/if \(s === "active"\) back\(\);/);
    expect(column).toMatch(/style=\{\[style, off \? null : lift\]\}/);
    expect(column).toMatch(/useStylesOff\(\) \? /);
  });
});
