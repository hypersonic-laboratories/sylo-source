// The Worker the edge's tests run: wrangler.jsonc as wrangler builds it for the test pool, but never with a developer's own `.dev.vars` or `.env`,
// whose secrets for `pnpm dev` (a SESSION_TOKEN_KEYS, a model key) would otherwise reach every test's env and change what it checks.
import { unstable_getMiniflareWorkerOptions } from "wrangler";

/**
 * Wrangler reads `.dev.vars` only when it's given no env files, and looks for these in the config's folder, where this one never is. It takes
 * `envFiles` as `getPlatformProxy` does, though the options it declares leave them out: hence a variable, which TypeScript doesn't hold to them.
 */
const WITHOUT_LOCAL_SECRETS = { envFiles: ["no-such-folder/.env"], overrides: { enableContainers: false } };

/** The test pool's `main` and `miniflare` options for the Worker `configPath` describes, with `bindings` over the config's own. */
export function testWorker(configPath: string, bindings: Readonly<Record<string, string>>) {
  const { main, workerOptions, externalWorkers, define } = unstable_getMiniflareWorkerOptions(configPath, undefined, WITHOUT_LOCAL_SECRETS);
  // The pool takes a config's `define` only when it reads the config itself.
  if (Object.keys(define).length > 0) {
    throw new Error(`${configPath} has a define, which the edge's tests can't pass on`);
  }
  return { main, miniflare: { ...workerOptions, bindings: { ...workerOptions.bindings, ...bindings }, workers: externalWorkers } };
}
