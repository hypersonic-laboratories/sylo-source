// Production's plain settings for the edge, carried into a server's edge at build time, so a server of a person's own runs the one loop with
// production's models and switches, never a second behaviour. Every var of production's block in apps/edge/wrangler.jsonc is either carried or
// left out here with its reason: a new one stops the build until someone decides, and the values are read from that file, never copied.

/** Production's vars a server's edge takes as they are. */
export const CARRIED: readonly string[] = [
  "MODEL_BASE_URL",
  "MODEL_ID",
  "BACKGROUND_MODEL_ID",
  "BACKGROUND_FALLBACK_MODEL_ID",
  "TURN_FALLBACK_MODEL_ID",
  "MEPEDIA_CHECK_MODEL_ID",
  "CORE_MEMORY",
  "LEARNED_SKILLS",
  "NAME_TOKENS",
  "MEPEDIA_WRITER",
  "MEPEDIA_MERGE",
];

/** Production's vars a server's edge leaves out, by name or by the prefix a family shares. */
export const LEFT_OUT: readonly { readonly name: string; readonly family?: true; readonly reason: string }[] = [
  { name: "SYLO_ENV", reason: "the server names its own deployment (variables.ts)" },
  {
    name: "CONNECTOR_",
    family: true,
    reason: "which backend each connector goes through: our Composio project, which a server of a person's own has no key for",
  },
  { name: "COMPOSIO_AUTH_", family: true, reason: "the auth configs of our own Composio project" },
  { name: "COMPOSIO_SCOPES_", family: true, reason: "the scope sets of our own Composio project" },
  { name: "CONNECT_", family: true, reason: "the connectors' callback and return addresses, which name our hosts" },
];

function leftOut(name: string): boolean {
  return LEFT_OUT.some((entry) => (entry.family === true ? name.startsWith(entry.name) : name === entry.name));
}

/** The carried settings from production's vars, refusing a var neither carried nor left out, and a carried one that is gone or isn't text. */
export function carriedSettings(productionVars: Readonly<Record<string, unknown>>): Readonly<Record<string, string>> {
  const undecided = Object.keys(productionVars).filter((name) => !CARRIED.includes(name) && !leftOut(name));
  if (undecided.length > 0) {
    throw new Error(`production's edge sets ${undecided.join(", ")}, which apps/selfhost/src/edge-settings.ts neither carries nor leaves out`);
  }
  const settings: Record<string, string> = {};
  for (const name of CARRIED) {
    const value = productionVars[name];
    if (typeof value !== "string" || value === "") {
      throw new Error(`production's edge no longer sets ${name} as text, which a server's edge carries`);
    }
    settings[name] = value;
  }
  return settings;
}
