// The desktop app's window after handing Stripe's page to the person's browser (./window-return.ts): one read for each return to the window, however
// many events the return fires, and none before a hand-off or after the screen stopped listening.
import { describe, expect, test } from "vitest";
import { listenForReturns, WindowReturn } from "./window-return.ts";

function windowAndDocument() {
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const fire = (target: EventTarget, type: string) => target.dispatchEvent(new Event(type));
  return {
    win,
    doc,
    blur: () => fire(win, "blur"),
    focus: () => fire(win, "focus"),
    hidden: () => {
      doc.visibilityState = "hidden";
      fire(doc, "visibilitychange");
    },
    shown: () => {
      doc.visibilityState = "visible";
      fire(doc, "visibilitychange");
    },
  };
}

function listening() {
  let reads = 0;
  const returns = new WindowReturn(() => {
    reads += 1;
  });
  const page = windowAndDocument();
  const stop = listenForReturns(page.win, page.doc, returns);
  return { returns, page, stop, reads: () => reads };
}

describe("coming back to the desktop app's window after Stripe", () => {
  test("reads once for a return that fires both visibilitychange and focus, in either order", () => {
    const { returns, page, reads } = listening();
    returns.handedOff();
    page.blur();
    page.hidden();
    page.shown();
    page.focus();
    expect(reads()).toBe(1);
    page.blur();
    page.focus();
    page.shown();
    expect(reads()).toBe(2);
  });

  test("reads on the first return even when the window lost the person before the hand-off was recorded", () => {
    const { returns, page, reads } = listening();
    page.blur();
    returns.handedOff();
    page.focus();
    page.focus();
    expect(reads()).toBe(1);
  });

  test("reads nothing before a hand-off, and nothing once the screen stops listening", () => {
    const { returns, page, stop, reads } = listening();
    page.blur();
    page.focus();
    page.hidden();
    page.shown();
    expect(reads()).toBe(0);
    returns.handedOff();
    stop();
    page.blur();
    page.focus();
    page.shown();
    expect(reads()).toBe(0);
  });
});
