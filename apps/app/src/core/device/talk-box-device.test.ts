// The epoch name `talk-box` in a head this device signs (crypto objects spec, rule 371), against the real crypto core: the first epoch is a
// plain head that changes nothing else and moves no line, and the name is none of the scopes every account has or an intent names. What a
// browser is given of it, nothing, is pairing-browser.test.ts's and web-devices.test.ts's to show.
import { SyloCrypto, type TapeMap } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import { fakeKeys } from "./test-keys.ts";

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const TALK_BOX = "talk-box";
const compiled = await loadModule();
const instance = () => SyloCrypto.instantiate(compiled, { environment: "staging" });

function ok<T extends { readonly ok: boolean }>(outcome: T): Extract<T, { ok: true }> {
  if (!outcome.ok) {
    throw new Error("refused");
  }
  return outcome as Extract<T, { ok: true }>;
}

it("the first epoch goes in as a plain head that leaves every scope and the line as they were, and no session names it", async () => {
  const clock = { now: NOW };
  const device = await AppDevice.open(memoryStore(), "staging", { now: () => clock.now, crypto: async () => instance(), keys: fakeKeys() });
  const reader = instance();
  const membersOf = (head: Uint8Array): TapeMap => ok(reader.decodeObject("bundle", head)).object;
  const lineOf = (heads: readonly Uint8Array[]) => ok(reader.openChain({ heads: [...heads], pinned: null })).chain.lineState();
  // Another name added first, so the head after it is compared with one that is no genesis.
  clock.now += 1000;
  await device.headAddingEpochs(["logins"])?.keep();
  const before = device.devices().heads();
  expect(before).toHaveLength(2);
  expect(device.hasEpoch(TALK_BOX)).toBe(false);
  expect(device.missingScopes()).toEqual([]);

  clock.now += 1000;
  const added = device.headAddingEpochs([TALK_BOX]);
  await added?.keep();
  const after = device.devices().heads();
  const { scopes: listed, ...others } = membersOf(after.at(-1) ?? new Uint8Array());
  const { scopes: had, ...same } = membersOf(before.at(-1) ?? new Uint8Array());
  const entries = listed as TapeMap[];
  const own = entries.filter((entry) => entry.scope === TALK_BOX);
  expect(own).toMatchObject([{ scope: TALK_BOX, epoch: 1 }]);
  expect(entries.filter((entry) => entry.scope !== TALK_BOX)).toEqual(had);
  expect(others).toEqual({ ...same, seq: 2, prev: expect.any(Uint8Array), at: clock.now });
  const chain = ok(reader.openChain({ heads: [...after], pinned: null })).chain;
  expect(chain.state().kinds.at(-1)).toBe("plain");
  // The line's own words are as they were, so no statement is owed for it.
  expect(lineOf(after)).toEqual(lineOf(before));

  expect(device.hasEpoch(TALK_BOX)).toBe(true);
  expect(device.missingScopes()).toEqual([]);
  // A session your Sylo asks for names none of it.
  const activation = reader.createActivation();
  const session = await device.signer().session(encodeBase64url(activation.keyObject));
  const intent = ok(reader.decodeObject("intent", decodeBase64url(session?.intent ?? "") ?? new Uint8Array())).object;
  expect((intent.scopes as TapeMap[]).map((entry) => entry.scope)).toEqual(["conversation", "core"]);
  expect(await device.signer().subIntent?.(encodeBase64url(activation.keyObject), TALK_BOX)).toBeUndefined();
});
