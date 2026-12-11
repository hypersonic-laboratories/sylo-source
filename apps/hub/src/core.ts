// One instance of the crypto core, for the checks the tool makes. No key is involved in any of them.

import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";

export async function core(): Promise<SyloCrypto> {
  return SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
}
