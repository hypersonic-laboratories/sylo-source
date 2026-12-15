// No crypto instance the app makes is started with the connection proofs' wiring (`activations: "proven"`, crypto objects spec, rule 369): that
// wiring is a later change, and until it comes the core marks no device, so no kept record has to be sealed again for a mark. The change that
// wires the proofs takes the option and, on the instance that holds the device, runs `serverChallenge`, then `verifyServerProof`, and when that
// passes with `marked`, `device.sealVault(vaultPk)` and stores the blob before any burst and any seal or signature naming an activation, then
// the burst (in the gate, core/server/gate.ts, where the proof before each burst is asked today). It changes this test with them.
import ts from "typescript";
import { describe, expect, it } from "vitest";

function pathOf(url: URL): string {
  const path = decodeURIComponent(url.pathname);
  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
}

const SRC = pathOf(new URL("../../", import.meta.url));
const sources = ts.sys
  .readDirectory(SRC, [".ts", ".tsx"])
  .map((file) => ({ name: file.slice(SRC.length), text: ts.sys.readFile(file) ?? "" }))
  .filter((file) => !/\.test\.tsx?$/.test(file.name));

describe("the connection proofs' wiring", () => {
  it("is not asked of any crypto instance yet", () => {
    expect(sources.filter((file) => /\bactivations\s*:\s*["']proven["']/.test(file.text)).map((file) => file.name)).toEqual([]);
  });

  it("is seen (the check can fail)", () => {
    expect(sources.length).toBeGreaterThan(500);
  });
});
