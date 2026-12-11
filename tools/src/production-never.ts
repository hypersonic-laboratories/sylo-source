// What production's edge never carries: test lists, a local box's stand-ins and the key-release Worker's own secret. Production's edge refuses
// or ignores most in code, and none is written in its section of the config. Two tests read this one list.
export const NEVER_IN_PRODUCTION: readonly string[] = [
  "DEV_TOKENS",
  "LOOP_MODES",
  "CALL_TEST_ACCOUNTS",
  "SPEND_TEST_ACCOUNTS",
  "SPEND_TEST_DAY_USD",
  "BOX_DEV_URL",
  "BOX_DEV_NEKO_URL",
  "BOX_DEV_SECRET",
  "BOX_DEV_START",
  "KEYRELEASE_SERVICE_KEY",
];

/**
 * What production may hold for diagnostic traces (client protocol, rule 650) only as Worker secrets, never written in its section: the internal
 * accounts who agreed (no account id is written in the repository; consent is recorded in HQ) and the read token's hash, which is production's own.
 */
export const SECRET_IN_PRODUCTION: readonly string[] = ["DEBUG_ACCOUNTS", "DEBUG_READ_HASH"];

/** A section of a Worker's config as the repo tests read it, and the whole config with its environments' sections. */
export type ConfigSection = Readonly<Record<string, unknown>> & { readonly name?: string; readonly vars?: Readonly<Record<string, string>> };
export type WorkerConfig = ConfigSection & { readonly env?: Readonly<Record<string, ConfigSection>> };

/**
 * What the edge config's production section writes that it may not: a name it never carries or carries only as a secret, and a trace key's
 * public half that another environment's section (the top-level local one included) also writes, so that the holder of that environment's key
 * file could open production's traces. Empty when it writes nothing of the kind.
 */
export function productionSectionRefusals(config: WorkerConfig): string[] {
  const production = config.env?.production ?? {};
  const section = JSON.stringify(production);
  const named = [...NEVER_IN_PRODUCTION, ...SECRET_IN_PRODUCTION].filter((name) => section.includes(`"${name}"`));
  const recipient = production.vars?.DEBUG_TEAM_RECIPIENT?.trim();
  const others = [config, ...Object.entries(config.env ?? {}).flatMap(([name, other]) => (name === "production" ? [] : [other]))];
  const reused = recipient !== undefined && others.some((other) => other.vars?.DEBUG_TEAM_RECIPIENT?.trim() === recipient);
  return reused ? [...named, "DEBUG_TEAM_RECIPIENT of another environment"] : named;
}
