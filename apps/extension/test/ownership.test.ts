// Whose a tab is: what takes a tab out of Sylo's hands and what keeps it in them, with no browser at all (ownership.ts calls no `chrome.*`).
import { describe, expect, it } from "vitest";
import { ADOPT_MS, Ownership, SELF_ACT_MS, SELF_INPUT_MS } from "../src/ownership.ts";

const T = 1_000_000;
const WINDOW = 7;

/** A window Sylo made (long enough ago for its own events to be over) with one tab of its own in front, the way a task starts. */
function sylos() {
  const hands = new Ownership();
  hands.madeWindow(WINDOW, T - 10_000);
  hands.owned({ id: 11, windowId: WINDOW, active: true });
  return hands;
}

describe("a tab the person uses", () => {
  it("is not closable once it is activated in the window that has the focus", () => {
    const hands = sylos();
    hands.owned({ id: 12, windowId: WINDOW, active: false });
    expect(hands.mayClose(12)).toBe(true);
    hands.focusChanged(WINDOW, T);
    expect(hands.activated(12, WINDOW, T + 3_000)).toBe(true);
    expect(hands.mayClose(12)).toBe(false);
  });

  it("is taken when a tab of a window with the focus becomes its front tab", () => {
    const hands = sylos();
    hands.owned({ id: 12, windowId: WINDOW, active: false });
    hands.focusChanged(WINDOW, T);
    // tab 11 was the front tab of the window that took the focus
    expect(hands.mayClose(11)).toBe(false);
    expect(hands.mayClose(12)).toBe(true);
    expect(hands.activated(12, WINDOW, T + 5_000)).toBe(true);
    expect(hands.mayClose(12)).toBe(false);
  });

  it("is not taken by a tab becoming the front tab of a window that has not the focus", () => {
    const hands = sylos();
    hands.owned({ id: 12, windowId: WINDOW, active: false });
    hands.focusChanged(99, T);
    expect(hands.activated(12, WINDOW, T)).toBe(false);
    expect(hands.mayClose(12)).toBe(true);
  });

  it("is taken by the focus event on its window, which marks the window touched", () => {
    const hands = sylos();
    expect(hands.isHome(WINDOW)).toBe(true);
    expect(hands.focusChanged(WINDOW, T)).toEqual([11]);
    expect(hands.mayClose(11)).toBe(false);
    expect(hands.touched(WINDOW)).toBe(true);
  });

  it("is not taken by what Sylo itself did a moment before: a window it made unfocused, a tab it activated", () => {
    const hands = new Ownership();
    hands.madeWindow(WINDOW, T);
    hands.owned({ id: 11, windowId: WINDOW, active: true });
    // Chrome reports the new window's focus and its front tab right behind the make
    expect(hands.focusChanged(WINDOW, T + SELF_ACT_MS - 1)).toEqual([]);
    expect(hands.activated(11, WINDOW, T + SELF_ACT_MS - 1)).toBe(false);
    expect(hands.mayClose(11)).toBe(true);
    expect(hands.isHome(WINDOW)).toBe(true);
    // Sylo activates a tab for the driver
    hands.owned({ id: 12, windowId: WINDOW, active: false });
    hands.selfActivate(12, T + 5_000);
    expect(hands.activated(12, WINDOW, T + 5_000 + 10)).toBe(false);
    expect(hands.mayClose(12)).toBe(true);
  });

  it("is taken by the same events once the moment of Sylo's own act is past", () => {
    const hands = new Ownership();
    hands.madeWindow(WINDOW, T);
    hands.owned({ id: 11, windowId: WINDOW, active: true });
    expect(hands.focusChanged(WINDOW, T + SELF_ACT_MS + 1)).toEqual([11]);
  });

  it("is taken once only, and a taken tab that is let go of is Sylo's no more", () => {
    const hands = sylos();
    expect(hands.focusChanged(WINDOW, T)).toEqual([11]);
    expect(hands.focusChanged(WINDOW, T + 1)).toEqual([]);
    hands.released(11);
    expect(hands.mayClose(11)).toBe(false);
  });

  it("is never taken when it was never Sylo's", () => {
    const hands = sylos();
    hands.activated(500, WINDOW, T);
    expect(hands.focusChanged(WINDOW, T)).toEqual([]);
    expect(hands.mayClose(500)).toBe(false);
  });

  it("stays Sylo's, but is not closable, while the person holds it for the task; the focus on it is then answered as a take so its size can follow", () => {
    const hands = sylos();
    hands.hold(11);
    expect(hands.mayClose(11)).toBe(false);
    expect(hands.focusChanged(WINDOW, T)).toEqual([11]);
    expect(hands.held(11)).toBe(true);
    hands.unhold(11);
    expect(hands.mayClose(11)).toBe(true);
  });
});

describe("a tab whose task asks for the person", () => {
  it("is held while the task asks: not closable, and the focus on it is answered as a take so its size can follow, though it stays Sylo's", () => {
    const hands = sylos();
    let asking = false as boolean;
    hands.asking((tabId) => asking && tabId === 11);
    expect(hands.held(11)).toBe(false);
    expect(hands.mayClose(11)).toBe(true);
    asking = true;
    expect(hands.held(11)).toBe(true);
    expect(hands.mayClose(11)).toBe(false);
    expect(hands.focusChanged(WINDOW, T)).toEqual([11]);
    // it was not taken: the ask ending makes it closable again
    asking = false;
    expect(hands.mayClose(11)).toBe(true);
  });

  it("is never held when it is not Sylo's, or the person had taken it", () => {
    const hands = sylos();
    hands.asking(() => true);
    expect(hands.held(500)).toBe(false);
    hands.owned({ id: 12, windowId: WINDOW, active: false });
    hands.asking((tabId) => tabId === 12);
    hands.focusChanged(WINDOW, T);
    // (the person took 12 while its task did not ask: an ask that comes later does not hand it back)
    hands.asking(() => false);
    expect(hands.activated(12, WINDOW, T + 3_000)).toBe(true);
    hands.asking(() => true);
    expect(hands.held(12)).toBe(false);
    expect(hands.mayClose(12)).toBe(false);
  });

  it("is held by Take control in a view and by the ask each on their own: one ending leaves the other", () => {
    const hands = sylos();
    let asking = true as boolean;
    hands.asking(() => asking);
    hands.hold(11);
    asking = false;
    expect(hands.held(11)).toBe(true);
    asking = true;
    hands.unhold(11);
    expect(hands.held(11)).toBe(true);
  });
});

describe("a tab a page of Sylo's opens", () => {
  it("is Sylo's when a command was acting on the opener, or ended on it within the adopt wait", () => {
    const hands = sylos();
    const child = { id: 20, windowId: WINDOW, active: false };
    hands.commandBegan(11);
    expect(hands.adopts(11, child, T)).toBe(true);
    hands.commandEnded(11, T + 100);
    expect(hands.adopts(11, child, T + 100 + ADOPT_MS)).toBe(true);
    expect(hands.adopts(11, child, T + 100 + ADOPT_MS + 1)).toBe(false);
  });

  it("is the person's when no command was acting on the opener: a link they open from a page of Sylo's", () => {
    const hands = sylos();
    expect(hands.adopts(11, { id: 20, windowId: WINDOW, active: false }, T)).toBe(false);
  });

  it("is the person's when it came up in front in the window they are working in", () => {
    const hands = sylos();
    hands.commandBegan(11);
    hands.focusChanged(WINDOW, T);
    hands.owned({ id: 12, windowId: WINDOW, active: false });
    hands.commandBegan(12);
    expect(hands.adopts(12, { id: 21, windowId: WINDOW, active: true }, T)).toBe(false);
    expect(hands.adopts(12, { id: 22, windowId: WINDOW, active: false }, T)).toBe(true);
  });

  it("is Sylo's when it opens from a tab the person holds through a view, though it comes up in front", () => {
    const hands = sylos();
    hands.hold(11);
    hands.focusChanged(WINDOW, T);
    hands.commandBegan(11);
    expect(hands.adopts(11, { id: 21, windowId: WINDOW, active: true }, T)).toBe(true);
  });

  it("is not Sylo's when its opener is not: one the person took, or one that was never Sylo's", () => {
    const hands = sylos();
    hands.commandBegan(11);
    hands.focusChanged(WINDOW, T);
    expect(hands.adopts(11, { id: 20, windowId: WINDOW, active: false }, T)).toBe(false);
    hands.commandBegan(500);
    expect(hands.adopts(500, { id: 20, windowId: WINDOW, active: false }, T)).toBe(false);
  });

  it("counts every command that is under way, and the end of the last starts the wait", () => {
    const hands = sylos();
    hands.commandBegan(11);
    hands.commandBegan(11);
    hands.commandEnded(11, T);
    expect(hands.adopts(11, { id: 20, windowId: WINDOW, active: false }, T + 10 * ADOPT_MS)).toBe(true);
    hands.commandEnded(11, T + 5);
    expect(hands.adopts(11, { id: 20, windowId: WINDOW, active: false }, T + 5 + 10 * ADOPT_MS)).toBe(false);
  });
});

describe("the window a task tab is made in", () => {
  it("is one Sylo made, and not one the person has touched", () => {
    const hands = sylos();
    expect(hands.isHome(WINDOW)).toBe(true);
    hands.focusChanged(WINDOW, T);
    expect(hands.isHome(WINDOW)).toBe(false);
  });

  it("is never a window that only holds a tab Sylo adopted", () => {
    const hands = sylos();
    hands.owned({ id: 30, windowId: 40, active: false });
    expect(hands.isHome(40)).toBe(false);
  });

  it("is no window once it is gone", () => {
    const hands = sylos();
    hands.windowGone(WINDOW);
    expect(hands.isHome(WINDOW)).toBe(false);
  });
});

describe("a tab Sylo brought to the front for a view", () => {
  it("is in front only by Sylo's act until the person does something in the window", () => {
    const hands = sylos();
    hands.selfFront(11, WINDOW, T);
    expect(hands.fronted(11, WINDOW)).toBe(true);
    expect(hands.fronted(12, WINDOW)).toBe(false);
    // the focus and the activation Chrome reports right behind it are Sylo's
    expect(hands.focusChanged(WINDOW, T + 10)).toEqual([]);
    expect(hands.activated(11, WINDOW, T + 10)).toBe(false);
    expect(hands.fronted(11, WINDOW)).toBe(true);
  });

  it("follows Sylo's own switch of tabs, and ends at the person's focus, activation, or the tab's end", () => {
    const hands = sylos();
    hands.owned({ id: 12, windowId: WINDOW, active: false });
    hands.selfFront(11, WINDOW, T);
    hands.selfActivate(12, T + 5_000);
    expect(hands.activated(12, WINDOW, T + 5_010)).toBe(false);
    expect(hands.fronted(12, WINDOW)).toBe(true);
    expect(hands.fronted(11, WINDOW)).toBe(false);
    // the person clicks in the window later on
    hands.focusChanged(WINDOW, T + 20_000);
    expect(hands.fronted(12, WINDOW)).toBe(false);
    hands.selfFront(12, WINDOW, T + 30_000);
    hands.activated(11, WINDOW, T + 40_000);
    expect(hands.fronted(12, WINDOW)).toBe(false);
    hands.selfFront(12, WINDOW, T + 50_000);
    hands.removed(12);
    expect(hands.fronted(12, WINDOW)).toBe(false);
    hands.selfFront(11, WINDOW, T + 60_000);
    hands.windowGone(WINDOW);
    expect(hands.fronted(11, WINDOW)).toBe(false);
  });
});

describe("a tab whose page tells of the person's input", () => {
  it("is not taken by a focus of its window or by coming to the front, and its window stays one a task tab may be made in", () => {
    const hands = sylos();
    hands.watching(11, true);
    expect(hands.focusChanged(WINDOW, T)).toEqual([]);
    expect(hands.activated(11, WINDOW, T + 10)).toBe(false);
    expect(hands.mayClose(11)).toBe(true);
    expect(hands.isHome(WINDOW)).toBe(true);
  });

  it("is taken by a key or a press of the person's, and not by one inside or just after a command of Sylo's", () => {
    const hands = sylos();
    hands.watching(11, true);
    hands.commandBegan(11, T);
    expect(hands.input(11, WINDOW, T)).toBe(false);
    hands.commandEnded(11, T + 100);
    expect(hands.input(11, WINDOW, T + 100 + SELF_INPUT_MS)).toBe(false);
    expect(hands.mayClose(11)).toBe(true);
    expect(hands.input(11, WINDOW, T + 200 + SELF_INPUT_MS)).toBe(true);
    expect(hands.mayClose(11)).toBe(false);
    expect(hands.isHome(WINDOW)).toBe(false);
  });

  it("keeps Sylo's own press Sylo's however many commands follow it before the notes are read, and lets go of the spans only a read has settled", () => {
    const hands = sylos();
    hands.watching(11, true);
    hands.commandBegan(11, T);
    hands.commandEnded(11, T + 10);
    // (each command more than SELF_INPUT_MS after the last: a span of its own, many more than a read's worth)
    for (let each = 1; each <= 40; each++) {
      const from = T + each * 5 * SELF_INPUT_MS;
      hands.commandBegan(11, from);
      hands.commandEnded(11, from + 10);
    }
    expect(hands.crowded(11)).toBe(true);
    expect(hands.input(11, WINDOW, T + 5)).toBe(false);
    expect(hands.mayClose(11)).toBe(true);
    const readAt = T + 40 * 5 * SELF_INPUT_MS + SELF_INPUT_MS / 2;
    hands.read(11, readAt);
    expect(hands.crowded(11)).toBe(false);
    // (the last span ended within SELF_INPUT_MS of the read, so a note just after the read still falls in it)
    expect(hands.input(11, WINDOW, readAt + 200)).toBe(false);
    expect(hands.input(11, WINDOW, readAt + 2 * SELF_INPUT_MS)).toBe(true);
  });

  it("keeps commands less than SELF_INPUT_MS apart as one span, which covers what the two did", () => {
    const hands = sylos();
    hands.watching(11, true);
    for (let each = 0; each < 100; each++) {
      hands.commandBegan(11, T + each * 500);
      hands.commandEnded(11, T + each * 500 + 10);
    }
    expect(hands.crowded(11)).toBe(false);
    expect(hands.input(11, WINDOW, T + 250)).toBe(false);
    expect(hands.input(11, WINDOW, T + 99 * 500 + 10 + SELF_INPUT_MS + 1)).toBe(true);
  });

  it("is taken by a focus again once its watch is off (the debugger left it)", () => {
    const hands = sylos();
    hands.watching(11, true);
    hands.watching(11, false);
    expect(hands.focusChanged(WINDOW, T)).toEqual([11]);
    expect(hands.mayClose(11)).toBe(false);
  });

  it("stays held, not taken, when the person holds it for the task", () => {
    const hands = sylos();
    hands.watching(11, true);
    hands.hold(11);
    expect(hands.input(11, WINDOW, T)).toBe(true);
    expect(hands.held(11)).toBe(true);
    hands.unhold(11);
    expect(hands.mayClose(11)).toBe(true);
  });
});
