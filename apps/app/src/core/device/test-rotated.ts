// For tests only: a rotation of the account's own, as a device's checks of its contact pins see it (crypto objects spec, rule 349): the chain grows by one
// head, which the core's reading of the chain is made to call a rotation, and every pin signed before it then reads as stale. Checked against the
// heads before that one, the real core's check runs. A real rotation head is a native device's alone.
import { BundleChain } from "@sylo/crypto";
import { vi } from "vitest";
import type { AppDevice } from "./app-device.ts";

/** Rotates `device`'s own account; gives the check that runs against the chain as it stood before, to be watched or stood in for. */
export async function rotateOwn(device: AppDevice) {
  const before = device.devices().heads();
  const added = device.headAddingEpoch("logins");
  if (added === undefined || !(await device.adoptChain([...before, added.head]))) {
    throw new Error("no head to grow the chain by");
  }
  const lastSeq = before.length;
  const realState = BundleChain.prototype.state;
  vi.spyOn(BundleChain.prototype, "state").mockImplementation(function (this: BundleChain) {
    const state = realState.call(this);
    return { ...state, kinds: state.kinds.map((kind, at) => (at === lastSeq ? "rotation" : kind)) };
  });
  const realVerify = BundleChain.prototype.verifyContactPin;
  const prefix = vi.fn((chain: BundleChain, input: Parameters<BundleChain["verifyContactPin"]>[0]) => realVerify.call(chain, input));
  vi.spyOn(BundleChain.prototype, "verifyContactPin").mockImplementation(function (this: BundleChain, input) {
    return this.last().seq === lastSeq ? { ok: false, code: "stale_pin" } : prefix(this, input);
  });
  return prefix;
}
