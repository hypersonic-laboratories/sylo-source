import { beforeEach, describe, expect, it, vi } from "vitest";

// React's effects, run by hand: an effect is set up as a screen mounts (or its deps change) and its cleanup runs as it unmounts
const effects: { run: () => undefined | (() => void); deps: readonly unknown[] }[] = [];
vi.mock("react", () => ({ useEffect: (run: () => undefined | (() => void), deps: readonly unknown[]) => effects.push({ run, deps }) }));

import { heldReasons, holdCelebrations, useCelebrationHolds, useHoldCelebrations } from "./celebration-holds";

const reasons = () => heldReasons(useCelebrationHolds.getState().holds);

beforeEach(() => {
  useCelebrationHolds.setState({ holds: {} });
  effects.length = 0;
});

/** One render of a screen holding `reason` while `active`: its effect set up, and the cleanup React would run later. */
function render(reason: string, active: boolean) {
  // biome-ignore lint/correctness/useHookAtTopLevel: the test's own stand-in for a render, with React's hooks mocked
  useHoldCelebrations(reason, active);
  const effect = effects.at(-1);
  if (!effect) throw new Error("no effect");
  return { cleanup: effect.run() ?? (() => {}), deps: effect.deps };
}

describe("celebration holds", () => {
  it("holds while any screen holds, and lets go when the last one does", () => {
    const a = holdCelebrations("slide");
    const b = holdCelebrations("slide");
    const c = holdCelebrations("globe-birth");
    expect(reasons().sort()).toEqual(["globe-birth", "slide"]);
    a();
    expect(reasons().sort()).toEqual(["globe-birth", "slide"]);
    b();
    c();
    expect(reasons()).toEqual([]);
  });

  it("lets go once, however often it's called", () => {
    const a = holdCelebrations("slide");
    holdCelebrations("slide");
    a();
    a();
    expect(reasons()).toEqual(["slide"]);
  });
});

describe("a screen holding while it's mounted", () => {
  it("lets go as it unmounts in the middle of what it held for (never blocking celebrations for good)", () => {
    const menu = render("menu", true);
    expect(reasons()).toEqual(["menu"]);
    menu.cleanup(); // unmounted while still open
    expect(reasons()).toEqual([]);
  });

  it("lets go when the moment ends, and holds again when it comes back", () => {
    const dragging = render("slide", true);
    expect(dragging.deps).toEqual(["slide", true]);
    dragging.cleanup(); // the deps changed: React cleans up before the next effect
    const idle = render("slide", false);
    expect(reasons()).toEqual([]);
    idle.cleanup();
    const again = render("slide", true);
    expect(reasons()).toEqual(["slide"]);
    again.cleanup();
    expect(reasons()).toEqual([]);
  });

  it("doesn't hold at all while not active", () => {
    render("hold", false);
    expect(reasons()).toEqual([]);
  });

  it("two screens for the same reason: the first unmounting leaves the second's hold", () => {
    const a = render("menu", true);
    const b = render("menu", true);
    a.cleanup();
    expect(reasons()).toEqual(["menu"]);
    b.cleanup();
    expect(reasons()).toEqual([]);
  });
});
