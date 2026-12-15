// Which Hub seed a deployment carries (the hub spec, rule 19): its own environment's. A person's own computer runs the edge's class under the environment of the
// account's backend (`HOME_ENVIRONMENT`, the app's channel), so a home reads the seed of that environment, as the edge of that environment does. Local reads
// staging's.
import { cryptoEnvironment, type Deployment, type SigningEnv } from "../env.ts";
import { HUB_SEED_TEXT as PRODUCTION_HUB_SEED } from "./seed-production.ts";
import { HUB_SEED_TEXT as STAGING_HUB_SEED } from "./seed-staging.ts";

/** The seed's text for where this Sylo runs, or undefined where the build carries none. */
export function hubSeedText(deployment: Deployment | undefined, signing: SigningEnv): string | undefined {
  const environment = cryptoEnvironment(deployment, signing);
  if (environment === "production") {
    return PRODUCTION_HUB_SEED;
  }
  return environment === "staging" || environment === "local" ? STAGING_HUB_SEED : undefined;
}
