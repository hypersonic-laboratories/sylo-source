import { existsSync } from "node:fs";

// Run before `wrangler dev`: without the crypto core's module the edge's bundle fails on a path under apps/edge that never existed. This says
// what's missing and how to build it instead.

const MODULE = new URL("../../crypto/wasm/dist/wasm/sylo_crypto.wasm", import.meta.url);

export const MODULE_MISSING = `The crypto core's WebAssembly module isn't built (no crypto/wasm/dist/wasm/sylo_crypto.wasm). From the repository's root:
  pnpm gates:rust   the crate gates, which every build of the module needs to have passed on the same inputs
  pnpm build:wasm   the module`;

/** What to tell the person when the module isn't at `module`; nothing when it is. */
export function moduleProblem(module: URL = MODULE, exists: (path: URL) => boolean = existsSync): string | undefined {
  return exists(module) ? undefined : MODULE_MISSING;
}

if (import.meta.main) {
  const problem = moduleProblem();
  if (problem !== undefined) {
    process.stderr.write(`${problem}\n`);
    process.exitCode = 1;
  }
}
