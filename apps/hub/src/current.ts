// The Hub as the repository's own files make it, and whether what each build carries (the signed seed) is that Hub. A seed is signed offline, after content
// changes (SIGNING.md), so a change of content that was merged without a new signature leaves every build showing the old Hub: this is where that is seen.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "./build.ts";
import { bundleOf, bundlePath, edgeBundleOf, edgeBundlePath } from "./bundle.ts";
import { loadCatalogue } from "./catalogue.ts";
import { clayNames, readContent } from "./content.ts";
import type { core } from "./core.ts";
import { checkHead } from "./head.ts";
import { type Environment, pinnedKeys } from "./keys.ts";
import { openPods } from "./pod.ts";
import { KEYS, SEEDS } from "./seed.ts";

type Crypto = Awaited<ReturnType<typeof core>>;

/** The build of the content as the repository holds it (for staging, with the lab's `music` namespace, which production refuses), the way `pnpm build` and `pnpm sign` make it. */
export async function buildCurrent(crypto: Crypto, env?: Environment): Promise<ReturnType<typeof build>> {
  const content = readContent();
  return build({
    pods: await openPods(content.sources),
    sources: content.sources,
    withdrawn: content.withdrawn,
    catalogue: loadCatalogue(env),
    crypto,
    clay: clayNames(),
  });
}

const seedRoot = fileURLToPath(SEEDS);

/** The environments that have a seed. */
export function seededEnvironments(): Environment[] {
  const names = existsSync(seedRoot) ? readdirSync(seedRoot) : [];
  return names.filter((name): name is Environment => name === "staging" || name === "production");
}

/**
 * Each seed that is not a verified copy of a published head (the hub spec, rule 19): its head is refused (expiry aside), or the app's or the edge's bundle of it is not the one
 * its files make. Whether the seed signs the index the content builds is not asked: a content change is signed by the signer host and reaches the seed with `seed --pull`.
 * Empty when every build carries a Hub that was published.
 */
export function staleSeeds(crypto: Crypto): { env: Environment; problem: string }[] {
  const stale: { env: Environment; problem: string }[] = [];
  for (const env of seededEnvironments()) {
    const keys = pinnedKeys(join(fileURLToPath(KEYS), `${env}.json`));
    const head = checkHead(crypto, { head: readFileSync(join(seedRoot, env, "head")), keys, env, now: Date.now(), expiryAside: true });
    if (typeof head === "string") {
      stale.push({ env, problem: `the head is refused: ${head}` });
    }
    if (readFileSync(bundlePath(env), "utf8") !== bundleOf(env) || readFileSync(edgeBundlePath(env), "utf8") !== edgeBundleOf(env)) {
      stale.push({
        env,
        problem: `the app's and the edge's bundles of the seed have drifted from seed/${env}/: run pnpm --filter @sylo/hub bundle --env ${env}`,
      });
    }
  }
  return stale;
}
