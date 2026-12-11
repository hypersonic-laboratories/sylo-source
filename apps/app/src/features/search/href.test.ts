import { describe, expect, it } from "vitest";

import { pageHref } from "./href";

describe("pageHref", () => {
  it("is the page's route, and with a fact the page opened on that fact", () => {
    expect(pageHref("maya")).toBe("/mepedia/maya");
    expect(pageHref("maya", "line 3")).toBe("/mepedia/maya?open=line%203");
  });
});
