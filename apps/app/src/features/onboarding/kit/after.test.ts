import { describe, expect, test } from "vitest";

import { afterKit } from "./after";

describe("where an answered Kit goes from Tasks", () => {
  test("words saved here, or a device that can't make them: back to where it was opened", () => {
    expect(afterKit(false)).toBe("back");
  });

  test("the account had its words already: it says so, and never offers to make new ones", () => {
    expect(afterKit(true)).toBe("saved");
  });
});
