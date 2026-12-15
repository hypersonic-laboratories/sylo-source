// The crypto core on iOS and Android: the Rust core compiled for the phone, reached through its native module (@sylo/crypto-mobile), with
// the surface the web build's WebAssembly instance has. Metro picks this file over crypto.ts for phone builds.
// Metro takes crypto-binding.native.ts for the binding (no bundle of its own in a development build); Node and the tests take crypto-binding.ts.

import { installPin } from "../platform/storage.ts";
import { instanceOptions, namingServer } from "../server/core.ts";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes crypto-binding.native.ts on phones and crypto-binding.ts in Node.
import { type CryptoBinding, loadCryptoBinding } from "./crypto-binding";
import { CryptoUnavailable, type OpenCrypto } from "./open-crypto.ts";

// Loaded on first use: a build without the native module (Expo Go, or one made before the binding) then signs in without enrolling instead of
// failing at launch, as the module's import throws where it isn't linked.
export const openCrypto: OpenCrypto = async (environment) => {
  let createSyloCrypto: CryptoBinding["createSyloCrypto"];
  try {
    ({ createSyloCrypto } = await loadCryptoBinding());
  } catch (error) {
    throw new CryptoUnavailable("this build has no crypto core", { reason: "no_build", cause: error });
  }
  // every instance names the server the install is pinned to (none on an install with no pin, and in every build that offers none)
  const server = (await installPin())?.keyId;
  return namingServer(createSyloCrypto(instanceOptions(environment, server)), server);
};
