/**
 * The keyboard's lift of the chat column, and its repair when the library that writes it misses a frame.
 *
 * The composer is a child of the chat column (./KeyboardColumn.tsx): the column's bottom padding is the keyboard's height, so the list above the
 * composer shrinks in the same layout pass the composer rises in. A lift the keyboard-controller wrote and never unwrote (a hide whose last
 * frames were not delivered: a window that took focus mid-animation, a permission dialog, an audio session, a modal sheet) leaves the composer
 * raised with the keyboard down. One source decides what the keyboard is: the window's keyboard as the system reports it at the moment of the check
 * (sylo-insets `ime()`), because the controller's `isVisible()`/`state()` is a latch of its last will-show/did-hide event, and a hide whose last event never
 * comes (a window that took focus mid-hide: a permission dialog, a system sheet, an app switch) leaves it "up" forever. The controller is read only where the
 * window cannot be (iOS, the web, a binary without `ime`). The repair is level-triggered: while the lift is not zero it is checked every
 * LIFT_POLL_MS, and a lift the keyboard calls hidden twice running is written to 0. Nothing runs while the lift is 0 and the keyboard is down, except when a window that had the focus over ours comes back: the column's styles are then applied again
 * (`redraw`), because after a dialog or a sheet every shared value reads right (a lift of 0, a progress of 0) while the column still stands where the keyboard was.
 */

/** A lift and a progress under this are rounding. */
export const LIFT_SLOP = 1.5;
/** A keyboard under this tall (pt) is not covering the composer: a floating or split one, a hardware keyboard's bar. */
export const MIN_COVERING_KEYBOARD = 120;
/** ms after a keyboard event or the app coming forward before the first check: a keyboard in motion is the controller's. */
export const LIFT_SETTLE_MS = 350;
/** ms between checks while the lift is not zero (a read of two numbers). */
export const LIFT_POLL_MS = 500;
/** Checks in a row that must find a lift under a hidden keyboard before it is written to 0: a hide whose last frame is still on its way is not stale. */
export const HIDDEN_CHECKS = 2;

/** ms after a window comes back before the column's styles are applied again (the lift has held still by then, or it is a keyboard's). */
export const REDRAW_AFTER_MS = 450;
/** ms the column's two keyboard styles are off before they are put back: two or three frames, so Reanimated attaches them again and applies them from the values as they are. */
export const REAPPLY_MS = 64;

export type Lift = { readonly height: number; readonly progress: number };

/** What the keyboard is, as read at one moment: whether one is up and how tall it is (0 when it saw none). */
export type KeyboardReading = { readonly visible: boolean; readonly height: number };

/** The keyboard as the controller reports it (`KeyboardController`, structurally, so the reading is testable without the native module). */
export type ControllerKeyboard = { isVisible(): boolean; state(): { readonly height: number } };

export function controllerReading(controller: ControllerKeyboard): KeyboardReading {
  const visible = controller.isVisible();
  return { visible, height: visible ? controller.state().height : 0 };
}

/**
 * The keyboard for a check: the window's own reading when there is one (an object from sylo-insets `ime()`), else the controller's.
 * `window` is null below Android 11 or with no window, and undefined on iOS, the web, and a binary built before `ime` existed. Without the window, the controller's
 * keyboard counts only while `inputFocused()` says a text field holds the focus.
 */
export function keyboardReading(
  window: KeyboardReading | null | undefined,
  controller: ControllerKeyboard,
  inputFocused: () => boolean = () => true,
): KeyboardReading {
  if (window) return window;
  // The controller's latch alone is what an older Samsung (Android 10 and below, no window to ask) leaves "up" forever after a back-gesture dismiss; a keyboard with no
  // text field holding the focus is on its way down, so the latch counts only while one does.
  const reading = controllerReading(controller);
  return reading.visible && !inputFocused() ? { visible: false, height: 0 } : reading;
}

const lifted = (lift: Lift) => Math.abs(lift.height) > LIFT_SLOP || Math.abs(lift.progress) > 0.01;

/**
 * The lift to write, or undefined when the lift is right. With no keyboard, any lift is stale and goes to 0. With one up, a lift under half of its
 * height is a composer left under it, and is raised to it (the controller's `height` is negative, up).
 */
export function repairedLift(lift: Lift, keyboard: KeyboardReading): Lift | undefined {
  if (!keyboard.visible) {
    return lifted(lift) ? { height: 0, progress: 0 } : undefined;
  }
  if (keyboard.height >= MIN_COVERING_KEYBOARD && Math.abs(lift.height) < keyboard.height / 2) {
    return { height: -keyboard.height, progress: 1 };
  }
  return undefined;
}

/** The two readings of the lift, a settle time apart, that agree: a lift that moved between them is an animation of its own. */
export function stillLift(a: Lift, b: Lift): boolean {
  return a.height === b.height && a.progress === b.progress;
}

/**
 * One check. `previous` is the lift one check ago (undefined on the first) and `hidden` the checks in a row that found a lift under a hidden keyboard.
 * A stale lift is written to 0 on its HIDDEN_CHECKS-th sighting; a keyboard up over a lift at rest at zero is raised once it has held still between two checks
 * (a lift on its way, or a partial one held by a finger in an interactive dismiss, is the controller's, never written). `fix` is what to write, `hidden` the count to pass to the next check, `pending` whether the lift disagrees
 * with the keyboard and a later check is owed.
 */
export function checkLift(previous: Lift | undefined, lift: Lift, keyboard: KeyboardReading, hidden: number): { fix?: Lift; hidden: number; pending: boolean } {
  const want = repairedLift(lift, keyboard);
  if (!want) return { hidden: 0, pending: false };
  if (keyboard.visible) {
    const held = previous !== undefined && stillLift(previous, lift) && !lifted(lift);
    return held ? { fix: want, hidden: 0, pending: false } : { hidden: 0, pending: true };
  }
  const seen = hidden + 1;
  return seen >= HIDDEN_CHECKS ? { fix: want, hidden: 0, pending: false } : { hidden: seen, pending: true };
}

export type LiftHost = {
  read(): Lift;
  keyboard(): KeyboardReading;
  write(lift: Lift): void;
  /** Applies the styles that read the lift again, from the values as they are (KeyboardColumn.tsx `reapply`). */
  reapply(): void;
};

/**
 * Keeps the lift honest. `wake` (a keyboard event, the app coming forward, mount) schedules a check; a check that finds the lift not zero, or in
 * disagreement, schedules the next one LIFT_POLL_MS later; a check that finds the lift 0 and the keyboard down schedules nothing, so at rest no timer
 * exists. `stop` clears it.
 */
export function createLiftKeeper(host: LiftHost, timers: { set: typeof setTimeout; clear: typeof clearTimeout } = { set: setTimeout, clear: clearTimeout }) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let previous: Lift | undefined;
  let hidden = 0;
  let redrawing: ReturnType<typeof setTimeout> | undefined;
  const schedule = (ms: number) => {
    if (timer !== undefined) timers.clear(timer);
    timer = timers.set(tick, ms);
  };
  function tick() {
    timer = undefined;
    const lift = host.read();
    const result = checkLift(previous, lift, host.keyboard(), hidden);
    hidden = result.hidden;
    if (result.fix) {
      host.write(result.fix);
      previous = result.fix;
    } else {
      previous = lift;
    }
    if (result.pending || lifted(previous)) schedule(LIFT_POLL_MS);
    else previous = undefined;
  }
  return {
    /** Check soon: after `ms` (a keyboard event waits out its animation; mount and the app coming forward check at once). */
    wake(ms: number = 0) {
      hidden = 0;
      previous = undefined;
      schedule(ms);
    },
    /**
     * The window came back (a dialog, a sheet or another app had the focus): REDRAW_AFTER_MS later, a lift at rest at 0 has its styles applied again. Reanimated holds a
     * style as already applied when the values it was last given equal the new ones, so a column left standing at the keyboard's old top by a window that had the focus
     * (a Reanimated and Fabric desync: the shared values and the shadow tree disagree, measured on Android 15) is not corrected by writing the values again, only by
     * attaching the style anew. A lift that is not at 0 is a keyboard up or in motion: its own frames draw it, nothing is applied.
     */
    redraw() {
      if (redrawing !== undefined) timers.clear(redrawing);
      redrawing = timers.set(() => {
        redrawing = undefined;
        const lift = host.read();
        if (!lifted(lift)) host.reapply();
      }, REDRAW_AFTER_MS);
    },
    stop() {
      if (timer !== undefined) timers.clear(timer);
      timer = undefined;
      if (redrawing !== undefined) timers.clear(redrawing);
      redrawing = undefined;
    },
  };
}
