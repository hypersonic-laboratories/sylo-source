// How long the person's hands must stay off their views before a page's move may be told (the page-move detector asks it, and looks at the page again when it ends):
// a sign-in's next step comes seconds after a press, while they are still typing. The wire answers from the views' own record of their last input.
import { INPUT_QUIET_MS } from "@sylo/protocol/box/page-moves";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DebuggerCdp } from "../src/debugger-cdp.ts";
import { wireViews } from "../src/view-wire.ts";

function wired() {
  const written: string[] = [];
  const cdp = { setSizeFor: () => undefined, on: () => () => undefined } as unknown as DebuggerCdp;
  const wire = wireViews({ cdp, log: () => undefined, module: undefined, edgeOrigin: "https://edge.example" });
  wire.link(
    (text) => {
      written.push(text);
      return true;
    },
    true,
    true,
  );
  return { wire, written };
}

describe("the wire's word on the person's hands", () => {
  beforeEach(() => {
    (globalThis as { chrome?: unknown }).chrome = { tabs: { onActivated: { addListener: () => undefined } } };
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
  });
  afterEach(() => {
    vi.useRealTimers();
    (globalThis as { chrome?: unknown }).chrome = undefined;
  });

  it("asks for no wait when they never touched a view, and the rest of the pause after an input", () => {
    const { wire } = wired();
    expect(wire.quiet()).toBe(0);
    const quiet = vi.spyOn(wire.views, "quietFor");
    quiet.mockReturnValue(1000);
    expect(wire.quiet()).toBe(INPUT_QUIET_MS - 1000);
    quiet.mockReturnValue(INPUT_QUIET_MS + 1);
    expect(wire.quiet()).toBe(0);
  });

  it("tells a move as the detector hands it over, with only a window's name and an age", () => {
    const { wire, written } = wired();
    wire.moved("w1", 1500);
    expect(written.map((text) => JSON.parse(text))).toEqual([{ v: 1, type: "page_moved", window: "w1", ago: 1500 }]);
  });

  it("tells nothing to an edge that did not say it reads it, nor after the link went", () => {
    const { wire, written } = wired();
    wire.link(undefined);
    wire.moved("w1", 1500);
    expect(written).toEqual([]);
  });
});
