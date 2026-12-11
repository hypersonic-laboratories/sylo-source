// The crypto core's module, which the client loads only where a backend signs it in. When it isn't built, Node says only ENOENT and a path;
// this says what's missing and how to build it.
import type { CompiledModule } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";

export const MODULE_MISSING = `the crypto core's WebAssembly module isn't built (no crypto/wasm/dist/wasm/sylo_crypto.wasm). From the repository's root:
  pnpm gates:rust   the crate gates, which every build of the module needs to have passed on the same inputs
  pnpm build:wasm   the module`;

export class ModuleMissing extends Error {
  override readonly name = "ModuleMissing";
}

/** The compiled release module, or `ModuleMissing` when it isn't built. */
export async function loadCore(load: () => Promise<CompiledModule> = loadModule): Promise<CompiledModule> {
  try {
    return await load();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new ModuleMissing(MODULE_MISSING, { cause: error });
    }
    throw error;
  }
}
