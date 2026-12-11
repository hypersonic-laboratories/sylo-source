// The confirm dock's hold on the sticker celebration (./hold): set while a card is on the dock, and let go as the dock unmounts, in the
// middle of a card too, so a dock that goes never blocks celebrations for good. React's effects are run by hand, as
// state/celebration-holds.test.ts does.
import type { ConfirmCardFrame } from "@sylo/protocol/client/frames";
import { beforeEach, describe, expect, it, vi } from "vitest";

const effects: { run: () => undefined | (() => void); deps: readonly unknown[] }[] = [];
vi.mock("react", () => ({ useEffect: (run: () => undefined | (() => void), deps: readonly unknown[]) => effects.push({ run, deps }) }));

import { heldReasons, useCelebrationHolds } from "../../../state/celebration-holds";

import { useConfirmHold } from "./hold";
import type { ShelfCard } from "./shelf";

const reasons = () => heldReasons(useCelebrationHolds.getState().holds);

const card = (state: ConfirmCardFrame["state"]): ShelfCard => ({
  card: { type: "confirm_card", cardId: "card-1", state, what: "command", command: "note add", flags: { text: "Dentist" }, expires: 0 },
  changed: false,
  fresh: true,
});

/** One render of the dock with `entries`: its effect set up, and the cleanup React runs as it unmounts. */
function render(entries: readonly ShelfCard[]) {
  // biome-ignore lint/correctness/useHookAtTopLevel: the test's own stand-in for a render, with React's hooks mocked
  useConfirmHold(entries);
  const effect = effects.at(-1);
  if (!effect) throw new Error("no effect");
  return effect.run() ?? (() => {});
}

beforeEach(() => {
  useCelebrationHolds.setState({ holds: {} });
  effects.length = 0;
});

describe("the confirm dock's hold", () => {
  it("holds while a card is on the dock, and not while there is none", () => {
    const none = render([]);
    expect(reasons()).toEqual([]);
    none();
    const open = render([card("open")]);
    expect(reasons()).toEqual(["confirm"]);
    open();
    expect(reasons()).toEqual([]);
  });

  it("lets go as the dock unmounts with a card still open (signed out, Chat left)", () => {
    const unmount = render([card("open")]);
    expect(reasons()).toEqual(["confirm"]);
    unmount();
    expect(reasons()).toEqual([]);
  });
});
