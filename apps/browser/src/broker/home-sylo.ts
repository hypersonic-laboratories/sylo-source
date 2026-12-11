// Your Sylo's side of the home's backups, for the home's tests: an account whose key bundle lists a `workspace` epoch, that epoch's public key
// for a backup, and one backup's key wrapped again to a box's restore key under a `workspace` sub-intent, as the person's Sylo does it under
// a live intent (the crypto objects spec, rules 231 to 236). Its own instance of the core, apart from the box's.
import { type Activation, type BundleChain, type DevDevice, type Result, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";

const T0 = 1_790_000_000_000;
const HOUR = 3_600_000;
const NOW = T0 + 1;

export interface TestSylo {
  /** The `workspace` epoch's KEM and public key, which `home_backup` names. */
  readonly workspace: { readonly kem: number; readonly pk: Uint8Array };
  /** A backup's header wrapped again to a restore key, for the backup whose id is `backup`. Throws when the core refuses. */
  rewrap(header: Uint8Array, backup: Uint8Array, to: { readonly kem: number; readonly pk: Uint8Array }): Uint8Array;
}

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`the core refused: ${outcome.code}`);
  }
  return outcome;
}

export async function testSylo(): Promise<TestSylo> {
  const sylo = SyloCrypto.instantiate(await loadModule(), { environment: "local" });
  const device: DevDevice = sylo.createDevDevice();
  const genesis = ok(device.genesis({ at: T0, epochs: [{ scope: "workspace", epoch: 1, from: T0 }] })).head;
  const opened = ok(sylo.openChain({ heads: [genesis], pinned: null }));
  const chain: BundleChain = opened.chain;
  const activation: Activation = sylo.createActivation();
  const members = {
    kind: "sub",
    account: opened.account,
    bundle: opened.head,
    scopes: [{ scope: "workspace", epoch: 1 }],
    nbf: T0,
    exp: T0 + HOUR,
    reads: 10,
    aud: activation.id,
    parent: new Uint8Array(32),
  };
  const intent = ok(device.sign("intent", members, "background")).signed;
  const sealed = ok(device.sealIntentKeys({ activationKey: activation.keyObject, intent })).sealed;
  ok(activation.openIntentKeys({ chain, intent, now: NOW, sealed }));
  const epoch = ok(chain.currentEpoch("workspace", NOW));
  return {
    workspace: { kem: epoch.kem, pk: epoch.pk },
    rewrap: (header, backup, to) => ok(activation.rewrapBackup({ chain, header, backup, to, now: NOW })).header,
  };
}
