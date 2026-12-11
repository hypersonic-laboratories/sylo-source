import { describe, expect, it } from "vitest";

import { pageSegments, showsBar } from "./bar";

describe("a page's segment bar", () => {
  it("is not drawn for the page alone", () => {
    expect(pageSegments({ talk: false })).toEqual(["page"]);
    expect(showsBar({ talk: false })).toBe(false);
  });

  it("is drawn once there is a second segment", () => {
    expect(pageSegments({ talk: true })).toEqual(["page", "talk"]);
    expect(showsBar({ talk: true })).toBe(true);
  });
});
