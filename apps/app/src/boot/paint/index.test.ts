import { describe, expect, it } from "vitest";

import { paint } from "./index.ts";

describe("the paint stage's door", () => {
  it("resolves, and never rejects, on a page it cannot read (the app's start waits for it)", async () => {
    // no document here: whatever the stage reads throws, and the door answers with nothing drawn
    await expect(paint()).resolves.toBeUndefined();
  });
});
