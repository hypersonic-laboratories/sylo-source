import { describe, expect, it } from "vitest";

import { checkoutLine } from "./checkout-line";

describe("what a payment card says of an amount it can't check", () => {
  it("names the browser that read the total by where the purchase is: Sylo's own only for the cloud (rule 766)", () => {
    expect(checkoutLine("Max", "cloud")).toBe("This is the total the checkout shows, as Max’s Browser read it. Your phone can’t check what the shop charges.");
    expect(checkoutLine("Max", "chrome")).toContain("as your Chrome read it");
    expect(checkoutLine("Max", undefined)).toContain("as the browser read it");
  });

  it("never reads a Chrome purchase, or one whose place is not known, as Sylo's own browser", () => {
    for (const place of ["chrome", undefined] as const) expect(checkoutLine("Max", place)).not.toContain("Max’s Browser");
  });
});
