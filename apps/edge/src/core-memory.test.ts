// An instance that holds nothing between calls gives back what a large one took, and keeps itself for the next while it stays small.
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { expect, it } from "vitest";
import { KeylessCore, RENEW_ABOVE_BYTES } from "./core-memory.ts";

it("replaces an instance only once a call grew it, also when that call refused", () => {
  let made = 0;
  const core = new KeylessCore(() => {
    made += 1;
    return SyloCrypto.instantiate(cryptoModule, { environment: "local" });
  });
  expect(core.memoryBytes).toBe(0);
  const first = core.call((crypto) => crypto);
  expect(core.call((crypto) => crypto)).toBe(first);

  // As large an index as the Hub's may be, which isn't one: refused, once the core has read it whole.
  let grown = 0;
  const checked = core.call((crypto) => {
    const outcome = crypto.checkHubIndex("x".repeat(4_194_304));
    grown = crypto.memoryBytes;
    return outcome;
  });
  expect(checked.ok).toBe(false);
  expect(grown).toBeGreaterThan(RENEW_ABOVE_BYTES);
  expect(core.memoryBytes).toBeLessThan(RENEW_ABOVE_BYTES);
  expect(core.call((crypto) => crypto)).not.toBe(first);
  expect(made).toBe(1);
});
