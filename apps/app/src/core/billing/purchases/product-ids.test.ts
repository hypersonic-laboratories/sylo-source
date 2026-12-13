import { APPLE_PRODUCT_SUFFIXES, BILLING_OFFERS } from "@sylo/protocol/api/billing";
import { describe, expect, it } from "vitest";
import { storeProductIds, tierOf } from "./product-ids.ts";

describe("the App Store product ids", () => {
  it("follow the build's own application id, one per offer", () => {
    expect(storeProductIds("im.sylo.app.staging")).toEqual(["im.sylo.app.staging.plus.monthly", "im.sylo.app.staging.pro.monthly"]);
    expect(storeProductIds("im.sylo.app")).toEqual(["im.sylo.app.plus.monthly", "im.sylo.app.pro.monthly"]);
    expect(storeProductIds("im.sylo.app")).toEqual(BILLING_OFFERS.map((offer) => `im.sylo.app.${APPLE_PRODUCT_SUFFIXES[offer]}`));
  });

  it("are none where the build has no application id", () => {
    expect(storeProductIds(undefined)).toEqual([]);
    expect(storeProductIds("")).toEqual([]);
  });

  it("give their tier from the id alone, and none for an id that is not ours", () => {
    expect(storeProductIds("im.sylo.app.staging").map(tierOf)).toEqual(["plus", "pro"]);
    expect(tierOf("im.sylo.app.dev.pro.monthly")).toBe("pro");
    for (const id of ["im.sylo.app.max.monthly", "plus.monthly", ".plus.monthly", "im.sylo.app.plus.yearly", "im.sylo.app.plus.monthly.trial", ""]) {
      expect(tierOf(id), id).toBeUndefined();
    }
  });
});
