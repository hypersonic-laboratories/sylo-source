// A card waiting on the person holds the sticker celebration (./hold): the "Your first sticker" card never opens over a sign-in, a pairing or
// any approval. React's effects are run by hand, as ../confirm/hold.test.ts does.
import { beforeEach, describe, expect, it, vi } from "vitest";

const effects: { run: () => undefined | (() => void); deps: readonly unknown[] }[] = [];
vi.mock("react", () => ({ useEffect: (run: () => undefined | (() => void), deps: readonly unknown[]) => effects.push({ run, deps }) }));

import { heldReasons, useCelebrationHolds } from "../../../state/celebration-holds";
import { celebrationGate } from "../../stickers/celebrate/gate";

import { holdsCelebrations, useWaitingHold } from "./hold";

const reasons = () => heldReasons(useCelebrationHolds.getState().holds);

/** One render of a card's shell with `beam`: its effect set up, and the cleanup React runs as it unmounts. */
function render(beam: { active: boolean } | undefined) {
  // biome-ignore lint/correctness/useHookAtTopLevel: the test's own stand-in for a render, with React's hooks mocked
  useWaitingHold(beam);
  const effect = effects.at(-1);
  if (!effect) throw new Error("no effect");
  return effect.run() ?? (() => {});
}

beforeEach(() => {
  useCelebrationHolds.setState({ holds: {} });
  effects.length = 0;
});

describe("a card that waits on you", () => {
  it("holds the celebration while its needs-you comet is on, and not for a card that waits on nobody", () => {
    expect(holdsCelebrations({ active: true })).toBe(true);
    expect(holdsCelebrations({ active: false })).toBe(false);
    expect(holdsCelebrations(undefined)).toBe(false);
    render({ active: false })();
    render(undefined)();
    expect(reasons()).toEqual([]);
  });

  it("closes the celebration's gate until it is answered, and lets go when it is", () => {
    const open = { foreground: true, route: ["(app)", "chat"], keyboard: false, call: false } as const;
    const waiting = render({ active: true });
    expect(reasons()).toEqual(["card"]);
    expect(celebrationGate({ ...open, holds: reasons() })).toBe("hold");
    // answered: the shell's effect re-runs with the beam off, after its cleanup
    waiting();
    render({ active: false });
    expect(reasons()).toEqual([]);
    expect(celebrationGate({ ...open, holds: reasons() })).toBe("open");
  });

  it("lets go as the card unmounts while it still waits (Chat left, the card scrolled out and gone)", () => {
    const unmount = render({ active: true });
    unmount();
    expect(reasons()).toEqual([]);
  });

  it("counts two waiting cards: both have to let go", () => {
    const first = render({ active: true });
    const second = render({ active: true });
    first();
    expect(reasons()).toEqual(["card"]);
    second();
    expect(reasons()).toEqual([]);
  });
});
