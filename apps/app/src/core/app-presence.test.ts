// The app's presence: the background is seen at once with nothing held, and after a grace with a screen showing a live browser.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKGROUND_GRACE_MS, createAppPresence, RECHECK_MS } from "./app-presence.ts";

function setup(options: { holding?: boolean; ready?: boolean; keeper?: boolean } = {}) {
  let listener: (state: string) => void = () => undefined;
  let holding = options.holding ?? true;
  const ready = options.ready ?? true;
  // the native keeper's side: what it was told, and its timer (which runs in the background, as the JavaScript timers do not)
  const told: boolean[] = [];
  let over: () => void = () => undefined;
  const keeper = {
    setHolding: (next: boolean) => void told.push(next),
    onOver: (fn: () => void) => {
      over = fn;
      return () => undefined;
    },
  };
  // the JavaScript timers of an app in the background are frozen: `later` for the grace never fires when the keeper is in play
  const frozen = options.keeper === true;
  let backgrounded = false;
  const presence = createAppPresence({
    onState: (next) => {
      listener = (state) => {
        backgrounded = state === "background";
        next(state);
      };
      return () => undefined;
    },
    ...(options.keeper === true ? { keeper } : {}),
    later: (ms, run) => {
      const timer = setTimeout(() => {
        if (!(frozen && backgrounded)) {
          run();
        }
      }, ms);
      return () => clearTimeout(timer);
    },
  });
  presence.keep(() => holding);
  presence.needs(() => ready);
  const heard: [string, number][] = [];
  presence.subscribe((event, backgroundMs) => heard.push([event, backgroundMs]));
  // what is done in order when the grace ends: the farewells first, then what the listeners do
  const order: string[] = [];
  presence.beforeAway(() => order.push("farewell"));
  presence.subscribe((event) => event === "away" && order.push("away"));
  return {
    told,
    over: () => over(),
    order,
    presence,
    events: () => heard.map(([event]) => event),
    heard,
    state: (state: string) => listener(state),
    hold: (next: boolean) => {
      holding = next;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the app's presence", () => {
  it("is away at once with no browser shown, as it always was", () => {
    const t = setup({ holding: false });
    t.state("background");
    expect(t.presence.isAway()).toBe(true);
    expect(t.events()).toEqual(["away"]);
    t.state("active");
    expect(t.events()).toEqual(["away", "back"]);
    expect(t.presence.isAway()).toBe(false);
  });

  it("is away at once when the server cannot be told the app is hidden (an older one), whatever is shown", () => {
    const t = setup({ ready: false });
    t.state("background");
    expect(t.events()).toEqual(["away"]);
    expect(t.presence.isHidden()).toBe(false);
  });

  it("keeps everything through a short trip with a browser shown: it says it is hidden, then in front, and nothing is let go of", () => {
    const t = setup();
    t.state("background");
    expect(t.presence.isAway()).toBe(false);
    expect(t.presence.isHidden()).toBe(true);
    vi.advanceTimersByTime(1000);
    t.state("active");
    expect(t.events()).toEqual(["hidden", "front"]);
    expect(t.heard.at(-1)?.[1]).toBe(1000);
    expect(t.presence.isHidden()).toBe(false);
    // the grace was cancelled by the return: it does not fire later
    vi.advanceTimersByTime(BACKGROUND_GRACE_MS * 2);
    expect(t.presence.isAway()).toBe(false);
    expect(t.events()).toEqual(["hidden", "front"]);
  });

  it("lets go once the grace is over, and connects again on the return", () => {
    const t = setup();
    t.state("background");
    vi.advanceTimersByTime(BACKGROUND_GRACE_MS - 1);
    expect(t.presence.isAway()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(t.presence.isAway()).toBe(true);
    expect(t.events()).toEqual(["hidden", "away"]);
    t.state("active");
    expect(t.events()).toEqual(["hidden", "away", "back"]);
  });

  it("lets go first on a return that finds the grace over, whichever of the late timer and the return is heard first (the system suspended the app)", () => {
    const t = setup();
    // the clock moves and the timer does not: a suspended app's timers are held back with it
    t.state("background");
    vi.setSystemTime(Date.now() + BACKGROUND_GRACE_MS + 5_000);
    t.state("active");
    expect(t.events()).toEqual(["hidden", "away", "back"]);
    expect(t.presence.isAway()).toBe(false);
    expect(t.presence.isHidden()).toBe(false);
    // and the timer, held back, does nothing when it comes
    vi.advanceTimersByTime(BACKGROUND_GRACE_MS * 2);
    expect(t.events()).toEqual(["hidden", "away", "back"]);
  });

  it("ends the grace when the last screen stops holding a browser, after a moment, not when it stops for a breath", () => {
    const t = setup();
    t.state("background");
    t.hold(false);
    t.presence.recheck();
    t.hold(true);
    vi.advanceTimersByTime(RECHECK_MS);
    expect(t.presence.isAway()).toBe(false);
    t.hold(false);
    t.presence.recheck();
    vi.advanceTimersByTime(RECHECK_MS);
    expect(t.presence.isAway()).toBe(true);
    expect(t.events()).toEqual(["hidden", "away"]);
    t.state("active");
    expect(t.events()).toEqual(["hidden", "away", "back"]);
  });

  it("starts a new grace for each trip, and does not count the ones before", () => {
    const t = setup();
    t.state("background");
    vi.advanceTimersByTime(BACKGROUND_GRACE_MS - 5);
    t.state("active");
    t.state("background");
    vi.advanceTimersByTime(BACKGROUND_GRACE_MS - 5);
    expect(t.presence.isAway()).toBe(false);
  });

  it("ignores the states between (iOS: the shade, a call), and a second word of the background", () => {
    const t = setup();
    t.state("inactive");
    t.state("background");
    t.state("background");
    vi.advanceTimersByTime(BACKGROUND_GRACE_MS);
    expect(t.events()).toEqual(["hidden", "away"]);
  });

  it("keeps a clock that stands still in the background, for how long a view's pictures have been silent", () => {
    const t = setup();
    const start = t.presence.now();
    vi.advanceTimersByTime(1000);
    expect(t.presence.now() - start).toBe(1000);
    t.state("background");
    vi.advanceTimersByTime(20_000);
    expect(t.presence.now() - start).toBe(1000);
    t.state("active");
    vi.advanceTimersByTime(500);
    expect(t.presence.now() - start).toBe(1500);
  });

  it("lets go when the connection closes inside the grace, and the return is a start, never a question to a dead socket", () => {
    const t = setup();
    t.state("background");
    expect(t.presence.isHidden()).toBe(true);
    // the system took the sockets 6 s in (Android 15): no timer has run, and none will
    vi.advanceTimersByTime(6_000);
    t.presence.lost();
    expect(t.events()).toEqual(["hidden", "away"]);
    expect(t.presence.isAway()).toBe(true);
    expect(t.presence.isHidden()).toBe(false);
    vi.advanceTimersByTime(BACKGROUND_GRACE_MS);
    expect(t.events()).toEqual(["hidden", "away"]);
    t.state("active");
    expect(t.events()).toEqual(["hidden", "away", "back"]);
  });

  it("hears a lost connection only while the app is hidden in its grace", () => {
    const front = setup();
    front.presence.lost();
    expect(front.events()).toEqual([]);
    const gone = setup({ holding: false });
    gone.state("background");
    gone.presence.lost();
    expect(gone.events()).toEqual(["away"]);
  });

  it("says its farewells first whatever ends the grace, so the views close before the chat is let go of", () => {
    const timer = setup();
    timer.state("background");
    vi.advanceTimersByTime(BACKGROUND_GRACE_MS);
    expect(timer.order).toEqual(["farewell", "away"]);
    const lost = setup();
    lost.state("background");
    lost.presence.lost();
    expect(lost.order).toEqual(["farewell", "away"]);
    const nothing = setup({ holding: false });
    nothing.state("background");
    expect(nothing.order).toEqual(["farewell", "away"]);
    // once, however many words end it
    lost.presence.lost();
    vi.advanceTimersByTime(BACKGROUND_GRACE_MS);
    expect(lost.order).toEqual(["farewell", "away"]);
  });

  it("ends the grace on the keeper's word with the app's own timers frozen, as they are in the background on Android", () => {
    const t = setup({ keeper: true });
    t.state("background");
    expect(t.presence.isHidden()).toBe(true);
    // the grace's timer never fires; the system has taken nothing yet, and the keeper's own timer says it is over
    vi.advanceTimersByTime(BACKGROUND_GRACE_MS * 3);
    expect(t.presence.isHidden()).toBe(true);
    t.over();
    expect(t.events()).toEqual(["hidden", "away"]);
    expect(t.presence.isAway()).toBe(true);
    expect(t.order).toEqual(["farewell", "away"]);
    // said once, however many times it is said
    t.over();
    expect(t.events()).toEqual(["hidden", "away"]);
  });

  it("ignores the keeper's word when the app is in front or had nothing to keep", () => {
    const t = setup({ keeper: true });
    t.over();
    expect(t.events()).toEqual([]);
    const none = setup({ keeper: true, holding: false });
    none.state("background");
    none.over();
    expect(none.events()).toEqual(["away"]);
  });

  it("tells the keeper whether a live view is held, on every change, so it starts only for an app that goes to the background holding one", () => {
    const t = setup({ keeper: true });
    // registering what holds (`keep`, `needs`) said it, and so does each state change
    expect(t.told.at(-1)).toBe(true);
    t.hold(false);
    t.presence.recheck();
    expect(t.told.at(-1)).toBe(false);
    t.hold(true);
    t.presence.recheck();
    expect(t.told.at(-1)).toBe(true);
    t.state("background");
    expect(t.told.at(-1)).toBe(true);
    // a screen that stopped holding in the grace: the keeper is told so at once (it stops its service), and the grace ends a moment later as before
    t.hold(false);
    t.presence.recheck();
    expect(t.told.at(-1)).toBe(false);
  });
});

describe("a hold on this side alone (`hold`)", () => {
  // the device's keeper covers the window on iOS whenever the app goes inactive, and runs a service on Android: what holds through `hold` never tells it
  it("keeps the connection through the grace without telling the device's keeper, and whatever a needer says", () => {
    const t = setup({ holding: false, ready: false, keeper: true });
    t.presence.hold(() => true);
    t.state("background");
    expect(t.events()).toEqual(["hidden"]);
    expect(t.told.every((holding) => !holding)).toBe(true);
    t.state("active");
    expect(t.events()).toEqual(["hidden", "front"]);
    expect(t.told.every((holding) => !holding)).toBe(true);
  });

  it("ends the grace a moment after it lets go", () => {
    const t = setup({ holding: false });
    let held = true;
    t.presence.hold(() => held);
    t.state("background");
    held = false;
    t.presence.recheck();
    vi.advanceTimersByTime(RECHECK_MS);
    expect(t.events()).toEqual(["hidden", "away"]);
  });

  it("leaves a view's keeper told as before beside it", () => {
    const t = setup({ holding: true, keeper: true });
    t.presence.hold(() => true);
    expect(t.told.at(-1)).toBe(true);
    t.hold(false);
    t.presence.recheck();
    expect(t.told.at(-1)).toBe(false);
  });
});
