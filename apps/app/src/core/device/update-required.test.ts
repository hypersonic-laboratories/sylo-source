// The update-required state (./update-required.ts): only the crypto core's refusal of a critical extension it predates turns it, and the app's
// own chain opens note it (./app-device.ts): a join with the recovery words, and a pairing's chain, refused that way.
import type { SyloCrypto } from "@sylo/crypto";
import { afterEach, describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import { DEVICE_KEY } from "./shelf.ts";
import { isUpdateRequired, noteChainRefusal, onUpdateRequired, resetUpdateRequiredForTests, UPDATE_REQUIRED_CODE } from "./update-required.ts";

afterEach(() => resetUpdateRequiredForTests());

/** A core whose every chain open is refused with `code`, and which says what was dropped. */
function refusingCore(code: string): { readonly crypto: SyloCrypto; readonly dropped: () => number } {
  let drops = 0;
  const crypto = {
    openChain: () => ({ ok: false, code }),
    dropAll: () => {
      drops += 1;
    },
    coreVersion: 1,
  } as unknown as SyloCrypto;
  return { crypto, dropped: () => drops };
}

describe("update required", () => {
  it("turns on the core's refusal of a critical extension it predates, once, and tells whoever listens", () => {
    let told = 0;
    const stop = onUpdateRequired(() => {
      told += 1;
    });
    expect(isUpdateRequired()).toBe(false);
    noteChainRefusal(UPDATE_REQUIRED_CODE);
    noteChainRefusal("unknown_critical_extension");
    expect(isUpdateRequired()).toBe(true);
    expect(told).toBe(1);
    stop();
  });

  it("stays off for any other refusal of the chain", () => {
    for (const code of ["bad_signature", "invalid_object", "wrong_head", "unknown_extension", "unknown_critical_extension "]) {
      noteChainRefusal(code);
    }
    expect(isUpdateRequired()).toBe(false);
  });

  it("is noted when a join's chain is refused that way, and the join is refused with the core's code, keeping nothing", async () => {
    const store = memoryStore();
    const { crypto, dropped } = refusingCore(UPDATE_REQUIRED_CODE);
    const joined = await AppDevice.join(
      store,
      "staging",
      { heads: [new Uint8Array(8)], words: "", wrap: new Uint8Array(8) },
      { crypto: async () => crypto, keys: null },
    );
    expect(joined).toEqual({ ok: false, code: UPDATE_REQUIRED_CODE });
    expect(isUpdateRequired()).toBe(true);
    expect(dropped()).toBe(1);
    expect(await store.get(DEVICE_KEY)).toBeUndefined();
  });

  it("is not noted when a join's chain is refused for another reason", async () => {
    const { crypto } = refusingCore("bad_signature");
    const joined = await AppDevice.join(
      memoryStore(),
      "staging",
      { heads: [new Uint8Array(8)], words: "", wrap: new Uint8Array(8) },
      { crypto: async () => crypto, keys: null },
    );
    expect(joined).toEqual({ ok: false, code: "bad_signature" });
    expect(isUpdateRequired()).toBe(false);
  });
});
