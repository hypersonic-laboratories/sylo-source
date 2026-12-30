// Loading the module in Node: the package's own release .wasm files, compiled once. Workers import the .wasm file itself, which their bundler
// compiles at deploy time; nothing here runs there. The test build isn't among the package's exports: only the vector tests load it, by path.

import { readFile } from "node:fs/promises";
import { type CompiledModule, wasm } from "./runtime.ts";

/** The compiled release module, which `SyloCrypto.instantiate` makes instances of: the one every Worker, the backend and the tools load. */
export async function loadModule(): Promise<CompiledModule> {
  return wasm.compile(await readFile(new URL(import.meta.resolve("@sylo/crypto/sylo_crypto.wasm"))));
}

/** The compiled key page's release module (apps/keys): the release module and the calls a key page makes with a web device's talk handle and its
 * store of chats (crypto objects rules 199 and 390, the client protocol's rule 1176), which the release module leaves out. For the key page's
 * own tests: the page itself compiles the file its build names. */
export async function loadKeyPageModule(): Promise<CompiledModule> {
  return wasm.compile(await readFile(new URL(import.meta.resolve("@sylo/crypto/sylo_crypto_key_page.wasm"))));
}
