// The voice consent on a phone: signed by the device's background key behind the app's own keyholder, with the phone's key module recording every
// check of the person it shows, so the test can see that none was. The Transcendence envelope beside it still takes a presence key.
// This pins the keyholder's background path. The app's own path to a consent, `AppDevice.calls().signVoiceConsent`, is pinned by
// `calls-device.test.ts`, which fails if that path signs with a presence key again.
import { type PlatformDevice, type Result, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { describe, expect, it } from "vitest";
import { keyAlias, platformKeyholder } from "../device/keyholder.ts";
import { fakeKeys } from "../device/test-keys.ts";

const T0 = 1_790_000_000_000;
const PASSAGE = "Hi, it's me. I'm calling about the appointment next Thursday.";

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

async function phone() {
  const crypto = SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
  const keys = fakeKeys();
  const tag = "test";
  const background = await keys.generate(keyAlias(tag, "background"), "background");
  const biometric = await keys.generate(keyAlias(tag, "biometric"), "biometric");
  const device = ok(
    crypto.createDevice({
      keys: [
        { role: "background", pk: background.publicKey },
        { role: "biometric", pk: biometric.publicKey },
      ],
    }),
  ).device as PlatformDevice;
  const genesis = ok(device.genesis({ at: T0, epochs: ["core", "vault"].map((scope) => ({ scope, epoch: 1, from: T0 })) })).head;
  const opened = ok(crypto.openChain({ heads: [genesis], pinned: null }));
  return { crypto, chain: opened.chain, account: opened.account, head: opened.head, keyholder: platformKeyholder(device, keys, tag), prompts: keys.prompts };
}

describe("a voice consent on a phone", () => {
  it("is signed with the background key and asks the person for nothing, and the person's Sylo verifies it", async () => {
    const { crypto, chain, account, head, keyholder, prompts } = await phone();
    const take = new Uint8Array(4000).fill(3);
    const { members } = ok(crypto.consentMembers({ account, bundle: head, take, ms: 31_000, passage: PASSAGE, at: T0 }));
    const signed = ok(keyholder.background("voice-consent", members));
    expect(prompts).toEqual([]);
    expect(ok(chain.verifyVoiceConsent({ consent: signed.signed, take, passage: PASSAGE, now: T0 }))).toMatchObject({ role: "background", ms: 31_000 });
    expect(chain.verifyVoiceConsent({ consent: signed.signed, take: new Uint8Array(4000), passage: PASSAGE, now: T0 })).toMatchObject({
      ok: false,
      code: "wrong_take",
    });
  });

  it("leaves the envelope to a presence key: the background key still signs none", async () => {
    const { crypto, account, head, keyholder } = await phone();
    const { members } = ok(crypto.envelopeMembers({ account, bundle: head, nbf: T0, exp: T0 + 86_400_000 }));
    expect(keyholder.background("transcendence", members)).toEqual({ ok: false, code: "wrong_key_role" });
  });
});
