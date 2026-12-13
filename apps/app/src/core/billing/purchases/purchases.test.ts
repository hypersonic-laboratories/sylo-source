// Wherever there is no App Store (Android, the web, the desktop app, Node), the purchase interface says so and does nothing. Metro's choice of
// this file over purchases.ios.ts on Android and the web is held in tools/src/expo-iap-fence.test.ts.
import { describe, expect, it } from "vitest";
// biome-ignore lint/correctness/useImportExtensions: without an extension, as callers import it, so this resolves the file Node takes.
import { purchases as resolved } from "./purchases";
import { purchases } from "./purchases.ts";

describe("the purchase interface with no App Store", () => {
  it("is the file Node takes for the import every caller writes", () => {
    expect(resolved).toBe(purchases);
  });

  it("is unavailable, sells nothing, buys nothing, finishes nothing and listens to nothing", async () => {
    const unavailable = { ok: false, error: "unavailable" };
    await expect(purchases.available()).resolves.toBe(false);
    await expect(purchases.products(["im.sylo.app.plus.monthly"])).resolves.toEqual(unavailable);
    await expect(purchases.purchase("im.sylo.app.plus.monthly", "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee")).resolves.toEqual({
      kind: "failed",
      error: "unavailable",
    });
    await expect(purchases.restore(["im.sylo.app.plus.monthly"])).resolves.toEqual(unavailable);
    await expect(purchases.entitlements(["im.sylo.app.plus.monthly"])).resolves.toEqual(unavailable);
    await expect(purchases.manage()).resolves.toEqual(unavailable);
    await expect(purchases.finish("1000")).resolves.toBe(false);
    await expect(purchases.storefront()).resolves.toBeUndefined();
    const stop = purchases.listen(() => {
      throw new Error("nothing is ever handed on here");
    });
    expect(stop).toBeTypeOf("function");
    expect(() => stop()).not.toThrow();
  });
});
