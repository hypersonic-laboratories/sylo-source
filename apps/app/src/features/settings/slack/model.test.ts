import { describe, expect, it } from "vitest";

import { useSlack } from "./model";

describe("the Slack link's one-time code", () => {
  it("is 8 digits from the moment linking begins, and gone once linked or unlinked", () => {
    const s = useSlack.getState();
    s.unlink();
    expect(useSlack.getState().code).toBe("");
    s.begin();
    expect(useSlack.getState().code).toMatch(/^\d{8}$/);
    s.confirm();
    expect(useSlack.getState().code).toBe("");
    s.begin();
    s.unlink();
    expect(useSlack.getState().code).toBe("");
  });
});
