import { describe, expect, it } from "vitest";

import { closedBrowserPlace } from "./dock";

describe("where a closed browser is drawn", () => {
  it("is the panel beside the chat on a window with room for one, so a window that grew keeps the chat in view", () => {
    expect(closedBrowserPlace({ live: true, closed: true, fits: true })).toBe("panel");
  });

  it("is a page of its own on a narrow window, and for the sample's demo browser, which has no panel", () => {
    expect(closedBrowserPlace({ live: true, closed: true, fits: false })).toBe("page");
    expect(closedBrowserPlace({ live: false, closed: true, fits: true })).toBe("page");
  });

  it("is never the closed place while the browser is open: the live view has its own panel", () => {
    expect(closedBrowserPlace({ live: true, closed: false, fits: true })).toBe("page");
  });
});
