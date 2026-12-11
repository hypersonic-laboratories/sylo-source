// The vault's copy of its records as this device opens it: on the app's own shelf for it, sealed by this device's keys, and wiped with the cache when the
// person signs out. The wiring is here, apart from the device (core/device/this-device.ts), so a test reaches it.
import type { CacheSealer } from "../cache/sealed-cache.ts";
import { shelfNamed, VAULT_COPY_SHELF, wipeCount } from "../cache/shelf.ts";
import { openVaultCopy, type VaultCopy } from "./vault-copy.ts";

/** The copy for one vault instance, none where there is no shelf (the web) or no keys to seal with. */
export function deviceVaultCopy(sealer: () => Promise<CacheSealer | undefined>): Promise<VaultCopy | undefined> {
  return openVaultCopy({ shelf: shelfNamed(VAULT_COPY_SHELF), sealer, wipes: wipeCount });
}
