// A phone build without the crypto core's native module (Expo Go, or a build made before the binding): the binding's module throws as it
// loads, and the seam says the core is unavailable, so the app signs in without enrolling instead of failing at launch.
import { describe, expect, it, vi } from "vitest";
import { openCrypto } from "./crypto.native.ts";
import { CryptoUnavailable } from "./open-crypto.ts";

vi.mock("../platform/storage.ts", () => ({ installPin: async () => undefined }));
vi.mock("@sylo/crypto-mobile", () => {
  throw new Error("TurboModuleRegistry.getEnforcing(...): 'CryptoMobile' could not be found");
});

describe("a phone build without the binding", () => {
  it("says the core is unavailable rather than throwing what the module did", async () => {
    await expect(openCrypto("staging")).rejects.toThrow(CryptoUnavailable);
  });
});
