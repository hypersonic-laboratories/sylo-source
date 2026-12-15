// The crypto core on iOS and Android: `createSyloCrypto` gives @sylo/crypto's `SyloCrypto` over a native instance of the core, so the app's
// device code is written once against `SyloCrypto` and the web build makes its instances from the WebAssembly module instead. Every keyed
// operation runs in Rust or in the phone's own key store; JavaScript holds handles and public values, and a phone's instance refuses the calls
// that would hand it key material: a dev device's file, a service's secret, a server's key (README.md).

import { type InstanceOptions, type SyloCrypto, SyloCryptoError } from "@sylo/crypto";
import { overNative } from "./adapter.ts";
import bindings, { Instance } from "./generated/sylo_crypto_mobile.ts";
import installer from "./NativeCryptoMobile.ts";

// Once per JavaScript runtime: the turbo module installs the core's functions, then the bindings check they match the library they call.
let installed = false;

function install(): void {
  if (installed) {
    return;
  }
  if (!installer.installRustCrate()) {
    throw new SyloCryptoError("the crypto core's native module didn't install");
  }
  bindings.initialize();
  installed = true;
}

/** A new instance of the core on this phone, serving one environment: its objects live in native memory, behind handles. One per holder of
 * keys, as with `SyloCrypto.instantiate`; the options and their refusals are the same. */
export function createSyloCrypto(options: InstanceOptions): SyloCrypto {
  install();
  return overNative(() => new Instance(), options);
}
