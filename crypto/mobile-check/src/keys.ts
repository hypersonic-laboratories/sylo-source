// What the check app runs through the app's key module (apps/app/modules/sylo-keys), which it links as the app does: the platform's keys
// make a device's keys, the core prepares a session intent, the background key signs it and the core finishes it from the DER signature,
// and the device comes back from its vault through the vault key's ECDH. A simulator's keys and an emulator's are software keys, which
// this test build takes; no presence key's check is asked for, as nobody is there to pass it. CI builds the iOS check app unsigned, and an
// unsigned simulator app has no keychain (errSecMissingEntitlement, -34018): there the module is checked linked and answering, and the
// keys' steps wait for a signed build.

import type { Result } from "@sylo/crypto";
import { createSyloCrypto } from "@sylo/crypto-mobile";
import { requireNativeModule } from "expo";
import type { Report } from "./checks.ts";

interface KeyModule {
  generate(alias: string, purpose: string): Promise<{ publicKey: Uint8Array; level: string }>;
  signNow(alias: string, message: Uint8Array): Uint8Array;
  agree(alias: string, point: Uint8Array): Promise<Uint8Array>;
  remove(alias: string): void;
  store(name: string, bytes: Uint8Array): void;
  load(name: string): Uint8Array | null;
  erase(name: string): void;
}

const T0 = 1_790_000_000_000;
/** errSecMissingEntitlement: what the keychain answers an unsigned simulator app. */
const NO_KEYCHAIN = "NSOSStatusErrorDomain -34018";

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

function same(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, at) => byte === right[at]);
}

/** The flow through the key module, each step counted once it passes. */
export async function runKeys(): Promise<Report> {
  const keys = requireNativeModule<KeyModule>("SyloKeys");
  const tag = `check-${Date.now()}`;
  const alias = (role: string) => `sylo.${tag}.${role}`;
  try {
    const background = await keys.generate(alias("background"), "background").catch((error: unknown) => {
      if (String(error).includes(NO_KEYCHAIN)) {
        return undefined;
      }
      throw error;
    });
    if (background === undefined) {
      const answers = ["available", "not-enrolled", "unavailable"].includes(requireNativeModule<{ biometrics(): string }>("SyloKeys").biometrics());
      return { passed: answers ? 1 : 0, failed: answers ? [] : ["keys/linked"] };
    }
    // An emulator or a simulator has no lock screen for a passcode key: the test build's software one stands in.
    const passcode = await keys.generate(alias("passcode"), "passcode").catch(() => keys.generate(alias("passcode"), "presence-fallback"));
    const vault = await keys.generate(alias("vault"), "vault");

    const phone = createSyloCrypto({ environment: "staging", allowTestInputs: true });
    const platformKeys = [
      { role: "background", pk: background.publicKey },
      { role: "passcode", pk: passcode.publicKey },
    ] as const;
    const device = ok(phone.createDevice({ keys: platformKeys })).device;
    const epochs = ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: T0 }));
    const { head } = ok(device.genesis({ at: T0, epochs }));
    const { chain, account } = ok(phone.openChain({ heads: [head], pinned: null }));

    const sylo = createSyloCrypto({ environment: "staging", allowTestInputs: true });
    const activation = sylo.createActivation();
    const syloChain = ok(sylo.openChain({ heads: [head], pinned: null })).chain;
    const scopes = [{ scope: "core", epoch: 1 }];
    const members = { kind: "session", account, bundle: chain.last().head, scopes, nbf: T0, exp: T0 + 3_600_000, reads: 10, aud: activation.id };
    const prepared = ok(device.prepare("intent", members, "background"));
    const signature = keys.signNow(alias("background"), prepared.message);
    const intent = ok(device.finish({ type: "intent", role: "background", body: prepared.body, signature })).signed;
    const sealed = ok(device.sealIntentKeys({ activationKey: activation.keyObject, intent })).sealed;
    const released = ok(activation.openIntentKeys({ chain: syloChain, intent, now: T0 + 1, sealed }));

    keys.store(`sylo.vault.${tag}`, ok(device.sealVault(vault.publicKey)).vault);
    const kept = keys.load(`sylo.vault.${tag}`) ?? new Uint8Array();
    const relaunched = createSyloCrypto({ environment: "staging", allowTestInputs: true });
    const asked = ok(relaunched.requestVault(kept));
    const restored = ok(relaunched.openVault({ request: asked.request, vault: kept, shared: await keys.agree(alias("vault"), asked.point) })).device;

    const steps: [string, boolean][] = [
      ["keys-made", background.publicKey.length === 65 && passcode.publicKey.length === 65 && vault.publicKey.length === 65],
      ["signed-by-platform", released.role === "background" && released.released.length === 1],
      ["vault-reopened", same(restored.info().id, device.info().id) && same(restored.info().identity, device.info().identity)],
    ];
    return { passed: steps.filter(([, passed]) => passed).length, failed: steps.filter(([, passed]) => !passed).map(([name]) => `keys/${name}`) };
  } finally {
    for (const role of ["background", "passcode", "vault"]) {
      keys.remove(alias(role));
    }
    keys.erase(`sylo.vault.${tag}`);
  }
}
