// biome-ignore-all lint/style/useFilenamingConvention: React Native's codegen takes a module's spec only from a file named Native<Name>.
// The turbo module's spec, which React Native's codegen reads when the app builds: two calls that install the core's functions into the
// JavaScript runtime, from C++ (cpp/sylo-crypto-mobile.cpp), and remove them.

import type { TurboModule } from "react-native";
import { TurboModuleRegistry } from "react-native";

export interface Spec extends TurboModule {
  installRustCrate(): boolean;
  cleanupRustCrate(): boolean;
}

// biome-ignore lint/style/noDefaultExport: the codegen reads the spec from the module's default export.
export default TurboModuleRegistry.getEnforcing<Spec>("CryptoMobile");
