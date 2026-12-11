import { describe, expect, it } from "vitest";

import { routeTouch } from "./grab-route";

describe("routeTouch: who a touch belongs to", () => {
  it("holds a node a touch starts on, in the full-screen graph and in a page", () => {
    expect(routeTouch({ onNode: true, sharesScroll: false, grab: true })).toBe("grab");
    expect(routeTouch({ onNode: true, sharesScroll: true, grab: true })).toBe("grab");
  });
  it("never takes empty space in a scrolling page: it is the page's to scroll", () => {
    expect(routeTouch({ onNode: false, sharesScroll: true, grab: true })).toBe("scroll");
    expect(routeTouch({ onNode: false, sharesScroll: true, grab: false })).toBe("scroll");
  });
  it("pans on empty space where the graph is the screen", () => {
    expect(routeTouch({ onNode: false, sharesScroll: false, grab: true })).toBe("pan");
  });
  it("does not hold a node where grabbing is off", () => {
    expect(routeTouch({ onNode: true, sharesScroll: false, grab: false })).toBe("pan");
    expect(routeTouch({ onNode: true, sharesScroll: true, grab: false })).toBe("scroll");
  });
  it("on the web leaves a finger in a page to the page, but lets a mouse hold a node", () => {
    expect(routeTouch({ onNode: true, sharesScroll: true, grab: true, pointer: "touch", web: true })).toBe("scroll");
    expect(routeTouch({ onNode: true, sharesScroll: true, grab: true, pointer: "mouse", web: true })).toBe("grab");
    expect(routeTouch({ onNode: true, sharesScroll: false, grab: true, pointer: "touch", web: true })).toBe("grab");
  });
});
