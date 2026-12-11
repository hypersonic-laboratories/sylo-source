// What the release module leaves out, read from its bytes: the vector dispatcher, and with it the card store's two test-only operations,
// which hand back a request holding the card and take the card's number (the crypto objects spec, rule 161). The test build has all three.

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const encoder = new TextEncoder();
const module = (name: string): Uint8Array => readFileSync(new URL(`../../dist/wasm/${name}`, import.meta.url));

function holds(bytes: Uint8Array, text: string): boolean {
  return Buffer.from(bytes).includes(encoder.encode(text));
}

test("the release module holds no test-only operation, while the test build holds each", () => {
  const release = module("sylo_crypto.wasm");
  const vectors = module("sylo_crypto_vectors.wasm");
  for (const name of ["vectors.run", "card_request", "card_answer"]) {
    expect(holds(release, name), name).toBe(false);
    expect(holds(vectors, name), name).toBe(true);
  }
});
