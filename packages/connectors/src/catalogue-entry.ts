// The generic entry (docs/specs/connectors/v1.md, rule 133, operation `generic_entry`): a connector entry computed from a catalogue row by one
// function, the only maker, so a toolkit nobody wrote an entry for connects and lists its own tools through Composio (rule 117).
import { type CatalogueMark, type ConnectionRecord, catalogueMarkOf } from "@sylo/protocol/connectors/record";
import { type CatalogueRow, catalogueId, catalogueRow } from "./catalogue.ts";
import type { ConnectorData, ConnectorEntry } from "./entry.ts";
import { connectorFor } from "./providers.ts";

export type GenericAuth = CatalogueMark["auth"];
export type { CatalogueMark };

const AUTH_OF: Readonly<Record<string, GenericAuth | undefined>> = { m: "managed", d: "open", k: "key" };

/** The sign-in kind of a row, or undefined for one that needs an OAuth app of ours (`o`, rule 139). */
export function authOf(row: Pick<CatalogueRow, "access">): GenericAuth | undefined {
  return AUTH_OF[row.access];
}

/** The entry of the toolkit `mark` names, which the catalogue may no longer list (rule 135). */
export function entryFromMark(id: string, name: string, mark: CatalogueMark): ConnectorEntry {
  const data: ConnectorData = {
    id,
    name,
    serves: ["app"],
    composio: { toolkit: mark.toolkit, version: mark.version, auth: mark.auth, levels: ["read", "act"], via: { kind: "tools", tools: [] } },
    generic: true,
  };
  return Object.freeze(data) as ConnectorEntry;
}

/** The generic entry of `row`, or undefined for a row that needs an app of ours (`own_app_needed`). */
export function genericEntry(row: CatalogueRow): ConnectorEntry | undefined {
  const auth = authOf(row);
  return auth === undefined ? undefined : entryFromMark(catalogueId(row.slug), row.name, { toolkit: row.slug, version: row.version, auth });
}

/** The generic entry for connector id `id`, from the catalogue, or undefined. */
export function genericEntryFor(id: string): ConnectorEntry | undefined {
  const row = catalogueRow(id);
  return row === undefined ? undefined : genericEntry(row);
}

/** The mark a record of this entry carries (`ext.catalogue`). */
export function markOf(entry: ConnectorEntry): CatalogueMark | undefined {
  const binding = entry.composio;
  if (entry.generic !== true || binding === undefined || binding.auth === "own") {
    return undefined;
  }
  return { toolkit: binding.toolkit, version: binding.version, auth: binding.auth };
}

/**
 * The connector of id `id` (rule 133): the build's table first, then the catalogue; for a connection's record, where the catalogue no longer has the row
 * (re-recorded, renamed), the entry rebuilt from the record's own mark so the connection never disappears because a file changed (rule 135).
 */
export function connectorOf(id: string, record?: Pick<ConnectionRecord, "ext" | "label">): ConnectorEntry | undefined {
  const curated = connectorFor(id);
  if (curated !== undefined) {
    return curated;
  }
  const row = catalogueRow(id);
  const mark = record === undefined ? undefined : catalogueMarkOf(record);
  if (row !== undefined) {
    return genericEntry(row) ?? (mark === undefined ? undefined : entryFromMark(id, row.name, mark));
  }
  return record === undefined || mark === undefined ? undefined : entryFromMark(id, record.label, mark);
}

/**
 * The entry a connection's calls are made with: the row's own entry at the **current** row's version when the catalogue has the row (one re-record moves
 * everyone), else the record's (rule 135).
 */
export function entryOfRecord(record: Pick<ConnectionRecord, "provider" | "ext" | "label">): ConnectorEntry | undefined {
  return connectorOf(record.provider, record);
}
