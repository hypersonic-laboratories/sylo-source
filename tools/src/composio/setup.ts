// `pnpm composio setup`: matches the project's auth configs to every connector entry bound to Composio and prints the plain vars that point
// the edge at them, with what is missing or wrong; and checks the project has no triggers and no webhook subscriptions. It changes nothing.
import { backendSettingName, type ConnectorEntry, composioAuthSettingName, composioScopesSettingName } from "@sylo/connectors/entry";
import { ENFORCED, levelScopes, SCOPED, type ScopeField, scopeSetId } from "@sylo/connectors/scopes";
import type { PermissionLevel } from "@sylo/protocol/connectors/record";
import type { AuthConfig, ComposioApi, Listing } from "./api.ts";

/** The edge's own check of an auth config var (apps/edge/src/connectors/settings.ts): an id it would refuse is never printed. */
const AUTH_CONFIG = /^[A-Za-z0-9_-]{1,64}$/;

export type SetupState = "ok" | "missing" | "disabled" | "not_managed" | "not_own" | "several" | "levels_missing" | "scopes_differ" | "scopes_unseen";

export interface SetupRow {
  readonly connector: string;
  readonly toolkit: string;
  readonly state: SetupState;
  /** The auth config every level is made with, where exactly one fits. */
  readonly config?: string;
  /** Where several fit: their ids, for the maintainer to keep one. */
  readonly candidates?: readonly string[];
  /** For a connector whose levels' scopes are held to a table (`ENFORCED`): the config made for each level, and the levels still to make one for. */
  readonly levels?: Readonly<Partial<Record<PermissionLevel, string>>>;
  readonly levelsMissing?: readonly PermissionLevel[];
}

/** The name a level's auth config is made under, so setup can find it: "sylo-slack-read". */
export function scopedConfigName(connector: string, level: PermissionLevel): string {
  return `sylo-${connector}-${level}`;
}

const PROBLEMS: Readonly<Record<Exclude<SetupState, "ok">, string>> = {
  missing: "no auth config: create one in the project",
  disabled: "its auth config is disabled: enable it",
  not_managed: "its auth config is our own app, where the entry wants Composio's managed one",
  not_own: "its auth config is Composio's managed app, where the entry wants our own",
  several: "several enabled auth configs fit: keep one, or name it in the vars by hand",
  levels_missing: "its levels' scopes are held to a table: make an auth config for each level named below, with exactly those scopes",
  scopes_differ:
    "an auth config for a level shows scopes other than the table's, or bot scopes: fix it in the project (it would ask for more or less than the level says)",
  scopes_unseen:
    "Composio shows no scopes for an auth config of a level, so nothing says it asks for the table's: look at it in the project, and write its vars by hand only when they are the table's",
};

/** Each connector bound to Composio, matched to the project's auth configs for its toolkit and the kind of app its entry wants. */
export function matchAuthConfigs(entries: readonly ConnectorEntry[], configs: readonly AuthConfig[]): SetupRow[] {
  return entries.flatMap((entry): SetupRow[] => {
    const binding = entry.composio;
    if (binding === undefined) {
      return [];
    }
    const base = { connector: entry.id, toolkit: binding.toolkit };
    return [ENFORCED.has(entry.id) ? scopedRow(entry, binding.levels, configs, base) : plainRow(binding.auth, configs, base)];
  });
}

/** A connector with one auth config for all its levels: the one enabled config of its toolkit and the kind of app its entry wants. */
function plainRow(auth: "managed" | "own" | "open" | "key", configs: readonly AuthConfig[], base: { connector: string; toolkit: string }): SetupRow {
  const all = configs.filter((config) => config.toolkit === base.toolkit && AUTH_CONFIG.test(config.id));
  const enabled = all.filter((config) => config.enabled);
  const wanted = enabled.filter((config) => config.managed === (auth === "managed"));
  const [only, ...others] = wanted;
  if (only !== undefined && others.length === 0) {
    return { ...base, state: "ok", config: only.id };
  }
  if (only !== undefined) {
    return { ...base, state: "several", candidates: wanted.map((config) => config.id) };
  }
  if (enabled.length > 0) {
    return { ...base, state: auth === "managed" ? "not_managed" : "not_own" };
  }
  return { ...base, state: all.length > 0 ? "disabled" : "missing" };
}

/** Whether `config` is the enabled managed config made under the name of `connector`'s `level`. */
function madeFor(config: AuthConfig, toolkit: string, connector: string, level: PermissionLevel): boolean {
  return config.toolkit === toolkit && config.enabled && config.managed && config.name === scopedConfigName(connector, level) && AUTH_CONFIG.test(config.id);
}

/**
 * What Composio shows of `config`'s scopes against the table's `want`, in the field the connector's grant uses (`user_scopes` for Slack, `scopes` for
 * the rest). The other field is a second grant: Slack's `scopes` are a bot's, so any shown there is wider than the level, and a table in the wrong
 * field, with the right one left at its default, is not the table. Scopes Composio does not show are never taken on anyone's word: `unseen`.
 */
function scopesOfConfig(config: AuthConfig, field: ScopeField, want: readonly string[] | undefined): "same" | "differ" | "unseen" {
  const own = field === "user_scopes" ? config.userScopes : config.scopes;
  const other = field === "user_scopes" ? config.scopes : config.userScopes;
  if (want === undefined || other !== undefined) {
    return "differ";
  }
  if (own === undefined) {
    return "unseen";
  }
  return scopeSetId(own) === scopeSetId(want) ? "same" : "differ";
}

/** A connector whose levels' scopes are held to a table: one config per level, found by the name it is made under and checked against the table where Composio shows its scopes. */
function scopedRow(
  entry: ConnectorEntry,
  offered: readonly PermissionLevel[],
  configs: readonly AuthConfig[],
  base: { connector: string; toolkit: string },
): SetupRow {
  const levels: Partial<Record<PermissionLevel, string>> = {};
  const levelsMissing: PermissionLevel[] = [];
  let differ = false;
  let unseen = false;
  const field = SCOPED[entry.id]?.field ?? "scopes";
  for (const level of offered) {
    const found = configs.find((config) => madeFor(config, base.toolkit, entry.id, level));
    if (found === undefined) {
      levelsMissing.push(level);
      continue;
    }
    levels[level] = found.id;
    const shown = scopesOfConfig(found, field, levelScopes(entry.id, level));
    differ ||= shown === "differ";
    unseen ||= shown === "unseen";
  }
  let state: SetupState = "ok";
  if (levelsMissing.length > 0) {
    state = "levels_missing";
  } else if (differ) {
    state = "scopes_differ";
  } else if (unseen) {
    state = "scopes_unseen";
  }
  return { ...base, state, levels, ...(levelsMissing.length === 0 ? {} : { levelsMissing }) };
}

function describe(row: SetupRow): string {
  if (row.state === "ok" && row.levels !== undefined) {
    return `ok, ${Object.entries(row.levels)
      .map(([level, id]) => `${level} ${id}`)
      .join(", ")}`;
  }
  if (row.state === "ok") {
    return `ok, ${row.config}`;
  }
  return row.state === "several" ? `${PROBLEMS.several}: ${(row.candidates ?? []).join(", ")}` : PROBLEMS[row.state];
}

/** The vars for `wrangler.jsonc`, one per line with its comma: each ready connector's backend, then its auth config at every level it offers. */
export function varLines(entries: readonly ConnectorEntry[], rows: readonly SetupRow[]): string[] {
  return rows.flatMap((row) => {
    const entry = entries.find((each) => each.id === row.connector);
    if (row.state !== "ok" || entry?.composio === undefined) {
      return [];
    }
    if (row.levels !== undefined) {
      // Held to a table: each level's own config, and the fingerprint of the scopes the edge checks it against (`scopesHold`).
      return [
        `"${backendSettingName(entry.id)}": "composio",`,
        ...entry.composio.levels.flatMap((level) => {
          const id = row.levels?.[level];
          const scopes = levelScopes(entry.id, level);
          return id === undefined || scopes === undefined
            ? []
            : [`"${composioAuthSettingName(entry.id, level)}": "${id}",`, `"${composioScopesSettingName(entry.id, level)}": "${scopeSetId(scopes)}",`];
        }),
      ];
    }
    const { config } = row;
    if (config === undefined) {
      return [];
    }
    return [
      `"${backendSettingName(entry.id)}": "composio",`,
      ...entry.composio.levels.map((level) => `"${composioAuthSettingName(entry.id, level)}": "${config}",`),
    ];
  });
}

/**
 * What to make in the project for each level whose auth config is still to be made: its name, and the scopes with the field they go in
 * (`credentials.user_scopes` for Slack, `credentials.scopes` for the rest). Composio's managed app, no own credentials.
 */
export function makeLines(rows: readonly SetupRow[]): string[] {
  return rows.flatMap((row) =>
    (row.levelsMissing ?? []).flatMap((level) => {
      const grant = SCOPED[row.connector];
      const scopes = levelScopes(row.connector, level);
      if (grant === undefined || scopes === undefined) {
        return [];
      }
      return [`  ${scopedConfigName(row.connector, level)}  (${row.toolkit}, Composio's managed app)  credentials.${grant.field} = ${scopes.join(",")}`];
    }),
  );
}

/** What the project's triggers or webhook subscriptions came to, in a line. */
export function listingLine(what: string, listing: Listing | Error): string {
  if (listing instanceof Error) {
    return `${what}: not checked, ${listing.message}`;
  }
  if (!listing.readable) {
    return `${what}: not checked, this key can't read them (HTTP ${listing.status}); look in the project's dashboard, or ask with a key that can`;
  }
  return listing.count === 0 ? `${what}: none` : `${what}: ${listing.count}, which must be removed: Sylo uses none`;
}

export interface SetupReport {
  readonly text: string;
  /** Whether anything needs fixing: a connector not ready, or a trigger or webhook subscription found. */
  readonly problems: boolean;
}

export function setupReport(entries: readonly ConnectorEntry[], rows: readonly SetupRow[], triggers: Listing | Error, webhooks: Listing | Error): SetupReport {
  const width = Math.max(...rows.map((row) => row.connector.length));
  const lines = rows.map((row) => {
    return `  ${row.connector.padEnd(width)}  ${row.toolkit.padEnd(16)}  ${describe(row)}`;
  });
  const vars = varLines(entries, rows);
  const make = makeLines(rows);
  const ready = rows.filter((row) => row.state === "ok").length;
  const found = (listing: Listing | Error) => !(listing instanceof Error) && listing.readable && listing.count > 0;
  const text = [
    `Auth configs: ${ready} of ${rows.length} connectors ready`,
    ...lines,
    ...(make.length === 0 ? [] : ["", "Auth configs to make (their scopes are what the provider's page will list; a level's config is the level):", ...make]),
    "",
    listingLine("Triggers", triggers),
    listingLine("Webhook subscriptions", webhooks),
    "",
    vars.length === 0
      ? "No vars to print: no connector has its auth config yet."
      : "Vars for apps/edge/wrangler.jsonc, in both staging blocks (env.staging and env.staging-keyrelease), after SYLO_ENV:",
    ...vars.map((line) => `        ${line}`),
  ].join("\n");
  return { text, problems: ready < rows.length || found(triggers) || found(webhooks) };
}

export async function runSetup(api: ComposioApi, entries: readonly ConnectorEntry[]): Promise<SetupReport> {
  const rows = matchAuthConfigs(entries, await api.authConfigs());
  const settle = (listing: Promise<Listing>) => listing.catch((error: unknown) => (error instanceof Error ? error : new Error("failed")));
  const [triggers, webhooks] = await Promise.all([settle(api.count("/trigger_instances/active")), settle(api.count("/webhook_subscriptions"))]);
  return setupReport(entries, rows, triggers, webhooks);
}
