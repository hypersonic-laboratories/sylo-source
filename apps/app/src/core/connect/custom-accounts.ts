// The person's custom servers, read from their `custom` and `custom_tools` records (connectors spec, "Custom connectors"): opened at their own address and
// decoded, a record that doesn't open or decode left out. A token is dropped here at once: only what the screens show leaves this file.
import { responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url } from "@sylo/protocol/base64url";
import {
  CUSTOM_KIND,
  CUSTOM_SCOPE,
  CUSTOM_TOOLS_KIND,
  type CustomRecord,
  type CustomToolsRecord,
  decodeCustomRecord,
  decodeCustomToolsRecord,
} from "@sylo/protocol/connectors/custom-record";
import { homeRouted } from "../home/records.ts";
import { PagingRefused, readPages } from "../paging.ts";
import { type BackendTarget, BackendUnreachable } from "../recovery/backend.ts";
import type { CustomServer, CustomTool } from "./custom-types.ts";

/** What reading needs of the device and of the backend: handed in by ./accounts, which this file must not import. */
export interface CustomReads {
  readonly device: { openRecord(scope: string, ctx: Readonly<Record<string, string | number>>, envelope: Uint8Array): Uint8Array | undefined };
  readonly get: (target: BackendTarget, path: string) => Promise<{ readonly status: number; readonly json: unknown }>;
}

type Listed = { readonly id: string; readonly version: number; readonly envelope?: string };

async function readKind(backend: BackendTarget, { device, get }: CustomReads, kind: string): Promise<{ id: string; text: string }[]> {
  const target = homeRouted(backend);
  try {
    return await readPages<{ id: string; text: string }, string>(
      async (after) => {
        const answer = await get(target, `/v1/records/${CUSTOM_SCOPE}/${kind}${after === undefined ? "" : `?after=${after}`}`);
        const parsed = answer.status === 200 ? responseSchemas.list_records.safeParse(answer.json) : undefined;
        if (parsed?.success !== true) {
          throw new BackendUnreachable(`list_records answered ${answer.status}`);
        }
        const items = parsed.data.records.flatMap((record) => openText(device, kind, record) ?? []);
        return { items, held: parsed.data.records.length, ...(parsed.data.next === undefined ? {} : { next: parsed.data.next }) };
      },
      { order: "rising" },
    );
  } catch (error) {
    if (error instanceof PagingRefused) {
      throw new BackendUnreachable(`list_records was refused: ${error.message}`, { code: `list:${error.reason}`, cause: error });
    }
    throw error;
  }
}

function openText(device: CustomReads["device"], kind: string, record: Listed): { id: string; text: string } | undefined {
  const envelope = record.envelope === undefined ? undefined : decodeBase64url(record.envelope);
  const ctx = { use: "record", scope: CUSTOM_SCOPE, kind, id: record.id, version: record.version };
  const opened = envelope === undefined ? undefined : device.openRecord(CUSTOM_SCOPE, ctx, envelope);
  return opened === undefined ? undefined : { id: record.id, text: new TextDecoder().decode(opened) };
}

export async function listCustomServers(backend: BackendTarget, reads: CustomReads): Promise<CustomServer[]> {
  const [accounts, snapshots] = await Promise.all([readKind(backend, reads, CUSTOM_KIND), readKind(backend, reads, CUSTOM_TOOLS_KIND)]);
  const records = accounts.flatMap(({ id, text }) => {
    const decoded = decodeCustomRecord(text, id);
    return decoded.ok ? [decoded.record] : [];
  });
  const tools = new Map<string, CustomToolsRecord>();
  for (const { text } of snapshots) {
    const decoded = decodeCustomToolsRecord(text);
    if (decoded.ok) {
      tools.set(decoded.record.server, decoded.record);
    }
  }
  return serversOf(records, tools);
}

/** The records of each server together: one row of the screens per server, its accounts in the order they were connected. */
export function serversOf(records: readonly CustomRecord[], snapshots: ReadonlyMap<string, CustomToolsRecord>): CustomServer[] {
  const by = new Map<string, CustomRecord[]>();
  for (const record of records) {
    by.set(record.server, [...(by.get(record.server) ?? []), record]);
  }
  return [...by].map(([server, group]) => {
    const ordered = group.toSorted((a, b) => a.connectedAt - b.connectedAt);
    const first = ordered[0] as CustomRecord;
    const snapshot = snapshots.get(server);
    return {
      server,
      title: first.title,
      host: hostOf(first.endpoint),
      ...(first.auth.kind === "oauth" ? { authHost: hostOf(first.auth.authorize) } : {}),
      runs: "sylo" as const,
      added: { by: first.added.by, at: first.added.at, ...(first.added.source === undefined ? {} : { source: first.added.source }) },
      accounts: ordered.map((r) => ({
        id: r.connection,
        label: r.label,
        level: r.level,
        lapsed: r.lapsed === true,
        connectedAt: r.connectedAt,
        generation: r.generation,
      })),
      tools: (snapshot?.tools ?? []).map((t): CustomTool => ({ name: t.tool, description: t.description, class: t.class })),
      reachable: true,
    };
  });
}

function hostOf(address: string): string {
  try {
    return new URL(address).host;
  } catch {
    return address;
  }
}
