// Loading the module in Node: the package's own release .wasm file, compiled once. Workers import the .wasm file itself, which their bundler
// compiles at deploy time; nothing here runs there. The test build isn't among the package's exports: only the vector tests load it, by path.

import { readFile } from "node:fs/promises";
import { type CompiledModule, wasm } from "./runtime.ts";

/** The compiled release module, which `SyloCrypto.instantiate` makes instances of. */
export async function loadModule(): Promise<CompiledModule> {
  return wasm.compile(await readFile(new URL(import.meta.resolve("@sylo/crypto/sylo_crypto.wasm"))));
}
