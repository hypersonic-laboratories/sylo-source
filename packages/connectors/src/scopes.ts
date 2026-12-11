// What each level of a Composio connection asks the provider for (connectors spec, rule 71). A level is an auth config's scopes: the person's pick on the
// connect sheet decides which auth config the Connect Link is made with, and that config's scopes are what the provider's own consent page lists. Composio
// holds them, in its dashboard, so the edge cannot read them, and a config made "with no scopes" asks for everything Composio's app is allowed to (the
// managed Slack app asked for about fifty, `chat:write` and `users:write` among them, under a sheet that said Read: owner test, 2026-11-04).
//
// This file is the one table of what a level's config must carry, for every connector bound to Composio, and the way it is held to:
//   - `SCOPED` gives each level's exact scopes (the way a native definition's `scopes` does), and the field they go in at Composio;
//   - `UNSCOPED` names, for each connector with no table yet, why: a connector is in one list or the other, so none is forgotten;
//   - for a connector in `ENFORCED`, the edge offers a level only while the plain var `COMPOSIO_SCOPES_<ID>_<LEVEL>` holds this table's fingerprint of that
//     level's scopes (`scopeSetId`), which the operator writes after making the level's auth config with exactly them (`pnpm composio setup` prints the config
//     to make, and the line). A level whose config is a wide one, or shared with a level that has more, is not offered, so a sheet's "Read" is read.
import { GMAIL } from "./allowlist/gmail.ts";
import { GOOGLE_CALENDAR } from "./allowlist/google-calendar.ts";
import { OUTLOOK } from "./allowlist/outlook.ts";
import type { PermissionLevel } from "./definition.ts";

/** The field of a Composio auth config's `credentials` the scopes go in: Slack keeps a person's in `user_scopes`, every other OAuth toolkit in `scopes`. */
export type ScopeField = "scopes" | "user_scopes";

export interface ScopedGrant {
  readonly field: ScopeField;
  /** The scopes a level's auth config carries, exactly: each level holds the one below it and at least one more. */
  readonly levels: Readonly<Partial<Record<PermissionLevel, readonly string[]>>>;
}

/**
 * Slack's `read`: the user scopes that read and search what the person can see, and no scope that writes, posts, shares or edits. The curated
 * `slack.channels` needs the four conversation lists; the rest let the toolkit's other read tools (history, search, people, files) answer.
 */
const SLACK_READ = [
  "calls:read",
  "channels:history",
  "channels:read",
  "dnd:read",
  "emoji:read",
  "files:read",
  "groups:history",
  "groups:read",
  "im:history",
  "im:read",
  "links:read",
  "lists:read",
  "mpim:history",
  "mpim:read",
  "pins:read",
  "reactions:read",
  "reminders:read",
  "remote_files:read",
  "search:read",
  "search:read.files",
  "search:read.im",
  "search:read.mpim",
  "search:read.private",
  "search:read.public",
  "search:read.users",
  "team:read",
  "usergroups:read",
  "users.profile:read",
  "users:read",
  "users:read.email",
] as const;

/**
 * Slack's `act`: `read`, and the user scopes that post, edit, share and set, which is every write Composio's managed Slack app may ask for. A write
 * reaches other people, so it is run only after the person's yes in Chat (rule 117), whatever the grant.
 */
const SLACK_WRITE = [
  "calls:write",
  "channels:write",
  "chat:write",
  "dnd:write",
  "files:write",
  "groups:write",
  "im:write",
  "links:write",
  "lists:write",
  "mpim:write",
  "pins:write",
  "reactions:write",
  "reminders:write",
  "remote_files:share",
  "usergroups:write",
  "users.profile:write",
  "users:write",
] as const;

const SLACK_ACT = [...SLACK_READ, ...SLACK_WRITE] as const;

/** Connectors whose levels have a table of scopes. */
export const SCOPED: Readonly<Record<string, ScopedGrant>> = Object.freeze({
  slack: { field: "user_scopes", levels: { read: SLACK_READ, act: SLACK_ACT } },
  // The mail and calendar connectors ask their provider the same for a native connection: one list per level, kept in their definitions.
  gmail: { field: "scopes", levels: GMAIL.scopes },
  "google-calendar": { field: "scopes", levels: GOOGLE_CALENDAR.scopes },
  outlook: { field: "scopes", levels: OUTLOOK.scopes },
});

/** Connectors with no table yet, and why: each is a decision to make, never a scope list guessed here. */
export const UNSCOPED: Readonly<Record<string, string>> = Object.freeze({
  notion: "Notion's grant is the pages the person picks on its own page: there are no scopes to choose between",
  github: "GitHub's classic OAuth has no read-only scope for private repositories: what `read` may ask is a product decision",
  todoist: "scope sets not decided yet (Todoist's `data:read` and `data:read_write`)",
  "google-drive": "scope sets not decided yet (Drive's `drive.readonly` and `drive.file`)",
  "google-docs": "scope sets not decided yet (`documents.readonly` and `documents`)",
  "google-sheets": "scope sets not decided yet (`spreadsheets.readonly` and `spreadsheets`)",
  "google-tasks": "scope sets not decided yet (`tasks.readonly` and `tasks`)",
  onedrive: "scope sets not decided yet (Graph's `Files.Read` and `Files.ReadWrite`)",
  dropbox: "scope sets not decided yet (`files.content.read` and `files.content.write`)",
});

/**
 * Connectors whose levels the edge offers only on the operator's word that the level's auth config carries this table's scopes. A connector joins when its
 * levels' auth configs have been made with them: until then its configs are the wide ones, which is what the owner's test of Slack found.
 */
export const ENFORCED: ReadonlySet<string> = new Set(["slack"]);

/** The scopes a level's auth config must carry, or none where the connector has no table or does not offer the level. */
export function levelScopes(connector: string, level: PermissionLevel): readonly string[] | undefined {
  return Object.hasOwn(SCOPED, connector) ? SCOPED[connector]?.levels[level] : undefined;
}

/** A short fingerprint of a set of scopes, whatever their order: what the operator writes after making a level's config, so the edge can see the config is the table's. */
export function scopeSetId(scopes: readonly string[]): string {
  const text = [...new Set(scopes)].sort().join(" ");
  // Two FNV-1a passes of 32 bits with different seeds: a check against drift between this table and a config, not a secret.
  let first = 0x811c9dc5;
  let second = 0x9747b28c;
  for (const byte of new TextEncoder().encode(text)) {
    first = Math.imul(first ^ byte, 0x01000193) >>> 0;
    second = Math.imul(second ^ byte, 0x01000193) >>> 0;
  }
  return first.toString(16).padStart(8, "0") + second.toString(16).padStart(8, "0");
}

/** Whether `attested`, the var's value, is the table's fingerprint of the level's scopes. A connector that is not enforced needs none. */
export function scopesHold(connector: string, level: PermissionLevel, attested: string | undefined): boolean {
  if (!ENFORCED.has(connector)) {
    return true;
  }
  const scopes = levelScopes(connector, level);
  return scopes !== undefined && attested === scopeSetId(scopes);
}

/**
 * How the scopes a Composio connection was granted are read from the provider itself, for a connector in `ENFORCED`: one request through Composio's
 * proxy, whose answer carries them in a response `header` (Slack's `x-oauth-scopes`) and says in its JSON body whether the token is a bot's (`botMarker`,
 * a member only a bot token's answer has). Nothing the operator wrote or Composio showed about a config is what this reads: it is the grant.
 */
export interface GrantProbe {
  readonly url: string;
  readonly header: string;
  readonly botMarker: string;
  /** The members of the JSON answer that together name who the grant is of (Slack's workspace and user), so the same person connecting again is the same account. */
  readonly subject: readonly string[];
}

export const GRANT_PROBES: Readonly<Record<string, GrantProbe>> = Object.freeze({
  slack: { url: "https://slack.com/api/auth.test", header: "x-oauth-scopes", botMarker: "bot_id", subject: ["team_id", "user_id"] },
});

/** The probe of `connector`'s grant: only for one whose levels are held to the table. */
export function grantProbe(connector: string): GrantProbe | undefined {
  return ENFORCED.has(connector) && Object.hasOwn(GRANT_PROBES, connector) ? GRANT_PROBES[connector] : undefined;
}

/**
 * What a grant probe found: the grant is within the level's table, is wider than it (`wide`: a person's token that lists a scope outside the table, which is the
 * normal state of a provider's shared app, where the grant is the union of every scope ever granted to it), is a bot's token (`bot`: not a person's grant, which
 * the connector's tools cannot use), the provider answered about the grant but states no scopes (`unread`: the call failed with `ok` false, or went through and
 * listed none), or no usable answer came (`unasked`: not a 200, truncated, not the provider's JSON). A connect refuses a bot's and the last two; it keeps a
 * `wide` grant, as the level is held by what your Sylo calls and not by what the token could do. A reconcile lapses `bot` and `unread` and leaves a connection
 * alone on `unasked`, as an outage says nothing of a grant.
 */
export type GrantCheck = "within" | "wide" | "bot" | "unread" | "unasked";

/** The provider's answer to a probe, as the proxy gives it. */
export interface ProbeAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
  readonly truncated: boolean;
}

/**
 * Judges a probe's answer against `level`'s table: `within` only when the answer is the provider's own, says the call went through, names a user token
 * and lists scopes (at least one) that are all the level's; `wide` for a scope outside the table; `bot` for a bot's token; `unread` when the provider answered
 * about the grant and states no scopes; `unasked` for anything that is not an answer about the grant.
 */
export function judgeGrant(connector: string, level: PermissionLevel, answer: ProbeAnswer): GrantCheck {
  const probe = grantProbe(connector);
  const table = levelScopes(connector, level);
  if (probe === undefined || table === undefined || answer.status !== 200 || answer.truncated) {
    return "unasked";
  }
  let body: unknown;
  try {
    body = JSON.parse(answer.text);
  } catch {
    return "unasked";
  }
  if (typeof body !== "object" || body === null) {
    return "unasked";
  }
  const said = Reflect.get(body, "ok");
  if (said === false) {
    return "unread";
  }
  if (said !== true) {
    return "unasked";
  }
  if (Reflect.has(body, probe.botMarker)) {
    return "bot";
  }
  const header = answer.headers[probe.header];
  const granted = (header ?? "")
    .split(",")
    .map((scope) => scope.trim())
    .filter((scope) => scope !== "");
  // No list, or an empty one, is no evidence of a narrow grant (a user token is never granted nothing): `within` needs a list, all of it the level's.
  if (granted.length === 0) {
    return "unread";
  }
  const allowed = new Set(table);
  return granted.every((scope) => allowed.has(scope)) ? "within" : "wide";
}

/** Who the provider says a probed grant is of: the probe's `subject` members of its JSON answer, each text, joined; undefined when any is missing or the answer is not the provider's own. */
export function probeSubject(connector: string, answer: ProbeAnswer): string | undefined {
  const probe = grantProbe(connector);
  if (probe === undefined || answer.status !== 200 || answer.truncated) {
    return undefined;
  }
  let body: unknown;
  try {
    body = JSON.parse(answer.text);
  } catch {
    return undefined;
  }
  if (typeof body !== "object" || body === null) {
    return undefined;
  }
  const parts = probe.subject.map((member) => Reflect.get(body as object, member));
  const joined = parts.every((part) => typeof part === "string" && part !== "") ? parts.join(":") : undefined;
  return joined !== undefined && joined.length <= 128 ? joined : undefined;
}
