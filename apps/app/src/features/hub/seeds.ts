import type { SeedBundle } from "./catalogue";
import { seedText } from "./seed-text";

/**
 * The environment whose Hub this build reads, or undefined when it reads none: only the builds that have a seed (hub spec, rule 19). Staging and local read
 * staging's, production reads production's; the build selects the seed by this value, and the reader refuses a
 * bundle of any other environment (hub spec, rule 6, step 2).
 */
export function hubEnvironment(env: string | undefined): "production" | "staging" | undefined {
  if (env === "production") return "production";
  return env === "staging" || env === "local" ? "staging" : undefined;
}

/** The seed this build carries, read when the Hub first opens. Its file is a build asset (metro.config.js, assetExts), so its text is read from the packaged file, never compiled into the bundle. */
export async function loadSeed(env: "production" | "staging"): Promise<SeedBundle> {
  // Each outer test reads only the build's own member, written out, so a build of one environment folds the other's to false and leaves its require, and
  // its seed, out of the bundle. Nothing but that member may sit in an outer test: a runtime value there keeps both seeds in every build (seeds.test.ts).
  if (process.env.EXPO_PUBLIC_SYLO_ENV === "staging" || process.env.EXPO_PUBLIC_SYLO_ENV === "local") {
    if (env === "staging") {
      return readSeedBundle(require("./seed/staging.seed") as number);
    }
  }
  if (process.env.EXPO_PUBLIC_SYLO_ENV === "production") {
    if (env === "production") {
      return readSeedBundle(require("./seed/production.seed") as number);
    }
  }
  throw new Error(`no Hub seed in this build for ${env}`);
}

/** The bundle a seed asset's text holds. The text is checked as a first launch checks it (catalogue.ts, readSeed): parse only, no shape is trusted here. */
async function readSeedBundle(module: number): Promise<SeedBundle> {
  return JSON.parse(await seedText(module)) as SeedBundle;
}
