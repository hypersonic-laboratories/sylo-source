// What one person's custom connectors are held to (the connectors spec, rule 128): how many servers and accounts. There is no count of proposals or calls.
export const MAX_SERVERS = 20;
export const MAX_ACCOUNTS = 5;
export const PROPOSAL_MS = 10 * 60_000;

/** Unread: nothing is counted for a day or a minute. The object still constructs it until the sweep. */
export class CustomLimits {
  // biome-ignore lint/complexity/noUselessConstructor: the object still passes its storage and clock until the sweep
  constructor(_kv?: unknown, _now?: () => number) {}
}
