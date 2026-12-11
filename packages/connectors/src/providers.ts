// The connector table (connectors spec, rules 7 and 46): every connector your Sylo can connect, from the entries in `allowlist/`, which your
// Sylo and the apps both read, so a device checks a consent URL against the endpoint your Sylo built it from. The provider table is the
// native definitions among them. A new connector is an entry there and a row here, and nothing else changes.
import { DROPBOX_CONNECTOR } from "./allowlist/dropbox.ts";
import { GITHUB_CONNECTOR } from "./allowlist/github.ts";
import { GMAIL, GMAIL_CONNECTOR } from "./allowlist/gmail.ts";
import { GOOGLE_CALENDAR_CONNECTOR } from "./allowlist/google-calendar.ts";
import { GOOGLE_DOCS_CONNECTOR } from "./allowlist/google-docs.ts";
import { GOOGLE_DRIVE_CONNECTOR } from "./allowlist/google-drive.ts";
import { GOOGLE_SHEETS_CONNECTOR } from "./allowlist/google-sheets.ts";
import { GOOGLE_TASKS_CONNECTOR } from "./allowlist/google-tasks.ts";
import { NOTION_CONNECTOR } from "./allowlist/notion.ts";
import { ONEDRIVE_CONNECTOR } from "./allowlist/onedrive.ts";
import { OUTLOOK_CONNECTOR } from "./allowlist/outlook.ts";
import { SLACK_CONNECTOR } from "./allowlist/slack.ts";
import { TODOIST_CONNECTOR } from "./allowlist/todoist.ts";
import type { ProviderDefinition } from "./definition.ts";
import type { ConnectorEntry } from "./entry.ts";

export {
  DROPBOX_CONNECTOR,
  GITHUB_CONNECTOR,
  GMAIL,
  GMAIL_CONNECTOR,
  GOOGLE_CALENDAR_CONNECTOR,
  GOOGLE_DOCS_CONNECTOR,
  GOOGLE_DRIVE_CONNECTOR,
  GOOGLE_SHEETS_CONNECTOR,
  GOOGLE_TASKS_CONNECTOR,
  NOTION_CONNECTOR,
  ONEDRIVE_CONNECTOR,
  OUTLOOK_CONNECTOR,
  SLACK_CONNECTOR,
  TODOIST_CONNECTOR,
};

/** A table of connectors, and the views your Sylo and the apps read it by. */
export interface ConnectorTable {
  /** Every connector, by id. */
  readonly CONNECTORS: ReadonlyMap<string, ConnectorEntry>;
  /** Every connector that has our own client, by id: its definition. */
  readonly PROVIDERS: ReadonlyMap<string, ProviderDefinition>;
  /** The connector of id `id`, if the table has one (`unknown_provider` otherwise: client protocol, rule 109). */
  connectorFor(id: string): ConnectorEntry | undefined;
  /** The connectors that serve `namespace`, whichever backend. */
  connectorsServing(namespace: string): ConnectorEntry[];
  /** The native definition of the connector of id `id`, if it has one. */
  providerFor(id: string): ProviderDefinition | undefined;
  /** The native definitions that serve `namespace`. */
  providersServing(namespace: string): ProviderDefinition[];
}

/** The table of `entries`; tests build one with a fake connector in it. */
export function connectorTable(entries: readonly ConnectorEntry[]): ConnectorTable {
  const connectors: ReadonlyMap<string, ConnectorEntry> = new Map(entries.map((entry) => [entry.id, entry]));
  const providers: ReadonlyMap<string, ProviderDefinition> = new Map(
    entries.flatMap((entry) => (entry.native === undefined ? [] : [[entry.id, entry.native] as const])),
  );
  return Object.freeze({
    CONNECTORS: connectors,
    PROVIDERS: providers,
    connectorFor: (id: string) => connectors.get(id),
    connectorsServing: (namespace: string) => [...connectors.values()].filter((entry) => entry.serves.includes(namespace)),
    providerFor: (id: string) => providers.get(id),
    providersServing: (namespace: string) => [...providers.values()].filter((definition) => definition.namespaces.includes(namespace)),
  });
}

const TABLE = connectorTable([
  GMAIL_CONNECTOR,
  GOOGLE_CALENDAR_CONNECTOR,
  OUTLOOK_CONNECTOR,
  NOTION_CONNECTOR,
  TODOIST_CONNECTOR,
  GITHUB_CONNECTOR,
  GOOGLE_DRIVE_CONNECTOR,
  GOOGLE_DOCS_CONNECTOR,
  GOOGLE_SHEETS_CONNECTOR,
  GOOGLE_TASKS_CONNECTOR,
  ONEDRIVE_CONNECTOR,
  DROPBOX_CONNECTOR,
  SLACK_CONNECTOR,
]);

export const { CONNECTORS, PROVIDERS } = TABLE;

export function connectorFor(id: string): ConnectorEntry | undefined {
  return TABLE.connectorFor(id);
}

export function connectorsServing(namespace: string): ConnectorEntry[] {
  return TABLE.connectorsServing(namespace);
}

export function providerFor(id: string): ProviderDefinition | undefined {
  return TABLE.providerFor(id);
}

export function providersServing(namespace: string): ProviderDefinition[] {
  return TABLE.providersServing(namespace);
}
