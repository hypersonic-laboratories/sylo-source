/**
 * Test support: the Hub seed this build carries, read from its `.seed` asset file (metro.config.js) as JSON, so a test holds the same bytes the app reads
 * without importing a JSON module the bundle would compile in.
 */
import type { SeedBundle } from "./catalogue";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

/** `env`'s seed, as the app reads it when the Hub opens. */
export function seedFile(env: "production" | "staging"): SeedBundle {
  return JSON.parse(fs.readFileSync(new URL(`./seed/${env}.seed`, import.meta.url), "utf8")) as SeedBundle;
}
