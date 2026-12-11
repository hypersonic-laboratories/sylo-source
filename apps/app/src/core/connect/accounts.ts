// This device's part in the person's connected accounts: the epoch of `connectors` their tokens are sealed to, which a device makes sure the
// bundle lists before it connects one (connectors spec, rule 13), and reading the connections from their records (rule 11), as only a device
// holding the account's keys can. A token is opened with the record and dropped at once: never shown, copied or logged.

import { entryOfRecord } from "@sylo/connectors/catalogue-entry";
import { allowedClasses, offeredClasses } from "@sylo/connectors/permissions";
import { responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url } from "@sylo/protocol/base64url";
import {
  CONNECTION_KIND,
  CONNECTION_SCOPE,
  decodeConnectionRecord,
  type GrantReach,
  type PermissionLevel,
  permissionsOf,
  type RecordBackend,
  reachOf,
  recordBackend,
  widerOf,
} from "@sylo/protocol/connectors/record";
import { homeRouted } from "../home/records.ts";
import { PagingRefused, readPages } from "../paging.ts";
import { type BackendTarget, BackendUnreachable, fetchChain, postHead } from "../recovery/backend.ts";
import { listCustomServers } from "./custom-accounts.ts";
import type { CustomServer } from "./custom-types.ts";
import { named } from "./numbered.ts";

/** One of the person's connected accounts, as the app shows it: never its tokens. */
export interface ConnectionView {
  readonly id: string;
  readonly provider: string;
  /** What the apps call the provider, from this build's table; for one it doesn't list, the name your Sylo's `connectors` gives, else the provider's id. */
  readonly providerName: string;
  /** How the person knows the account, such as its email address. */
  readonly label: string;
  readonly level: PermissionLevel;
  /** The provider refused its tokens, or its grant at Composio ended: the person connects it again (rules 26 and 77). */
  readonly lapsed: boolean;
  readonly connectedAt: number;
  /** Where its calls go through (rule 48): our own client, or Composio, which the app says in a small note. Always set from a record. */
  readonly backend?: RecordBackend;
  /** The classes its connector offers through its backend, lowest first (connectors spec, rule 85); none for a connector this build lacks. */
  readonly offered?: readonly PermissionLevel[];
  /** The classes the person allows your Sylo here (rule 86), and that set's version: 0 for a record kept without permissions. */
  readonly allow?: readonly PermissionLevel[];
  readonly permissionsVersion?: number;
  /** How wide the provider's grant may be by what your Sylo asked it for (from connectors 1.32): what a disconnect of a connector that cannot narrow a grant asks of the provider. */
  readonly reach?: GrantReach;
  /** The provider showed a grant wider than the connection's level, the last time it was asked (connectors 1.34): shown in words, nothing it may do changes. */
  readonly wider?: boolean;
  /** Told by your Sylo in the clear to a browser (client protocol, rule 1038): no address, level or permissions here, and nothing can be changed from it. */
  readonly held?: true;
}

/** What turning a class on asks of this device (connectors spec, rule 90): the change it signs, and the words its check shows. */
export interface PermissionsAsk {
  readonly connector: string;
  readonly connection: string;
  readonly requestId: string;
  readonly offered: readonly PermissionLevel[];
  readonly wanted: readonly PermissionLevel[];
  readonly from: number;
  /** What the person is asked to confirm: "Confirm it's you to let your Sylo …". */
  readonly prompt: string;
  /** The device's words for each class, kept in the object as each field's label. */
  readonly label: (cls: PermissionLevel) => string;
}

/** A raise signed (the action object and its approval, in base64url), or why not. */
export type PermissionsSigned =
  | { readonly ok: true; readonly action: string; readonly approval: string }
  | { readonly ok: false; readonly reason: "cancelled" | "unavailable" | "keys_moving" | "not_signed" };

/**
 * What setting a connection's pre-approval asks of this device (crypto objects spec, rule 220): the account, its permissions version as the
 * device read it, the cap a day and the days the person picked, and the words its presence check shows.
 */
export interface PreapprovalAsk {
  readonly connection: string;
  readonly perms: number;
  readonly perDay: number;
  readonly days: number;
  /** What the person is asked to confirm: "Confirm it's you to pre-approve …". */
  readonly prompt: string;
}

/** A pre-approval signed, in base64url, or why not. */
export type PreapprovalSigned =
  | { readonly ok: true; readonly preapproval: string }
  | { readonly ok: false; readonly reason: "cancelled" | "unavailable" | "keys_moving" | "not_signed" };

/**
 * What renewing one asks (rule 221): the pre-approval's id in base64url, its own window's length and the latest any renewal of it may end.
 * Signed with the background key, so nothing asks the person.
 */
export interface RenewalAsk {
  readonly parent: string;
  readonly period: number;
  readonly ceiling: number;
}

/** A renewal signed, in base64url, or why not. */
export type RenewalSigned =
  | { readonly ok: true; readonly renewal: string }
  | { readonly ok: false; readonly reason: "unavailable" | "keys_moving" | "not_signed" };

/** What reading connections and adding an epoch need from the device: the crypto core's work, which the tests can stand in for. */
export interface ConnectionsDevice {
  hasEpoch(scope: string): boolean;
  headAddingEpoch(scope: string): { readonly head: Uint8Array; keep(): Promise<void> } | undefined;
  /** Drops the web entries that lapsed in a head of their own, which this one would be refused without (crypto objects spec, rule 251). */
  dropLapsedAt(target: BackendTarget): Promise<boolean>;
  adoptChain(heads: readonly Uint8Array[]): Promise<boolean>;
  openRecord(scope: string, ctx: Readonly<Record<string, string | number>>, envelope: Uint8Array): Uint8Array | undefined;
  /** Signs a raise of a connection's permissions (rule 90) with the presence key; absent where the device holds none. */
  signPermissions?(ask: PermissionsAsk): Promise<PermissionsSigned>;
  /** Signs a connection's pre-approval with the presence key; absent where the device holds none. */
  signPreapproval?(ask: PreapprovalAsk): Promise<PreapprovalSigned>;
  /** Signs a renewal of one with the background key. */
  signPreapprovalRenewal?(ask: RenewalAsk): Promise<RenewalSigned>;
}

/** The device's part in connecting accounts, as the connect core uses it. */
export interface ConnectDevice {
  /** Makes sure the bundle lists a current epoch of `connectors`, signing and storing a head that adds one when it doesn't. */
  ensureEpoch(): Promise<boolean>;
  /** The person's connections, from their records at the backend. */
  list(): Promise<readonly ConnectionView[]>;
  /** The person's custom servers, from their `custom` and `custom_tools` records (./custom-accounts). */
  listCustom?(): Promise<readonly CustomServer[]>;
  /** Signs a raise of a connection's permissions with this device's presence key; absent on a device that holds none. */
  signPermissions?(ask: PermissionsAsk): Promise<PermissionsSigned>;
  /** Signs a connection's pre-approval with this device's presence key; absent on a device that holds none. */
  signPreapproval?(ask: PreapprovalAsk): Promise<PreapprovalSigned>;
  /** Signs a renewal of a pre-approval with this device's background key. */
  signPreapprovalRenewal?(ask: RenewalAsk): Promise<RenewalSigned>;
}

const REQUEST_TIMEOUT_MS = 15_000;

export function connectDevice(input: { readonly device: () => Promise<ConnectionsDevice | undefined>; readonly target: BackendTarget }): ConnectDevice {
  return {
    ensureEpoch: async () => {
      const device = await input.device();
      return device !== undefined && (await ensureEpoch(device, input.target, CONNECTION_SCOPE));
    },
    list: async () => {
      const device = await input.device();
      if (device === undefined) {
        throw new BackendUnreachable("this device can't read the account's records");
      }
      return listConnections(input.target, device);
    },
    listCustom: async () => {
      const device = await input.device();
      if (device === undefined) {
        throw new BackendUnreachable("this device can't read the account's records");
      }
      return listCustomServers(input.target, { device, get });
    },
    signPermissions: async (ask) => {
      const device = await input.device();
      return device?.signPermissions === undefined ? { ok: false, reason: "unavailable" } : device.signPermissions(ask);
    },
    signPreapproval: async (ask) => {
      const device = await input.device();
      return device?.signPreapproval === undefined ? { ok: false, reason: "unavailable" } : device.signPreapproval(ask);
    },
    signPreapprovalRenewal: async (ask) => {
      const device = await input.device();
      return device?.signPreapprovalRenewal === undefined ? { ok: false, reason: "unavailable" } : device.signPreapprovalRenewal(ask);
    },
  };
}

/**
 * Makes sure the last head lists a current epoch of `scope` (rules 13 and 24): when it doesn't, signs the next head adding one and stores it, and
 * when another device's head took that place first, takes the chain the backend serves and looks again.
 */
export async function ensureEpoch(device: ConnectionsDevice, target: BackendTarget, scope: string): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (device.hasEpoch(scope)) {
      return true;
    }
    if (!(await device.dropLapsedAt(target))) {
      return false;
    }
    const next = device.headAddingEpoch(scope);
    if (next === undefined) {
      return false;
    }
    const stored = await postHead(target, next.head);
    if (stored === "stored") {
      await next.keep();
    } else if (stored === "conflict") {
      if (!(await device.adoptChain(await fetchChain(target)))) {
        return false;
      }
    } else {
      return false;
    }
  }
  return device.hasEpoch(scope);
}

/** Every connection record the backend holds, opened at the address asked for and decoded (rule 10); one that doesn't open is left out. */
export async function listConnections(backend: BackendTarget, device: ConnectionsDevice): Promise<ConnectionView[]> {
  // a Sylo on the person's computer keeps the connections' records there: listed through the channel (client protocol, rule 956)
  const target = homeRouted(backend);
  try {
    const views = await readPages<ConnectionView, string>(
      async (after) => {
        const path = `/v1/records/${CONNECTION_SCOPE}/${CONNECTION_KIND}${after === undefined ? "" : `?after=${after}`}`;
        const answer = await get(target, path);
        const parsed = answer.status === 200 ? responseSchemas.list_records.safeParse(answer.json) : undefined;
        if (parsed?.success !== true) {
          throw new BackendUnreachable(`list_records answered ${answer.status}`);
        }
        const items = parsed.data.records.flatMap((record) => viewOf(device, record) ?? []);
        return { items, held: parsed.data.records.length, ...(parsed.data.next === undefined ? {} : { next: parsed.data.next }) };
      },
      { order: "rising" },
    );
    return named(views);
  } catch (error) {
    if (error instanceof PagingRefused) {
      throw new BackendUnreachable(`list_records was refused: ${error.message}`, { code: `list:${error.reason}`, cause: error });
    }
    throw error;
  }
}

/** A record opened at the address asked for and decoded (rule 10), as the app shows it: its tokens dropped here, never kept. */
function viewOf(device: ConnectionsDevice, record: { readonly id: string; readonly version: number; readonly envelope?: string }): ConnectionView | undefined {
  const envelope = record.envelope === undefined ? undefined : decodeBase64url(record.envelope);
  const ctx = { use: "record", scope: CONNECTION_SCOPE, kind: CONNECTION_KIND, id: record.id, version: record.version };
  const opened = envelope === undefined ? undefined : device.openRecord(CONNECTION_SCOPE, ctx, envelope);
  const decoded = opened === undefined ? undefined : decodeConnectionRecord(new TextDecoder().decode(opened), record.id);
  if (decoded?.ok !== true) {
    return undefined;
  }
  const { record: read } = decoded;
  const { connection, provider, label, level, lapsed, connectedAt } = read;
  const entry = entryOfRecord(read);
  const backend = recordBackend(read);
  const offered = entry === undefined ? [] : offeredClasses(entry, backend);
  const allowed = allowedClasses(offered, level, permissionsOf(read));
  const providerName = entry?.name ?? provider;
  const classes = { offered, allow: allowed.allow, permissionsVersion: allowed.version };
  const reach = reachOf(read);
  return {
    id: connection,
    provider,
    providerName,
    label,
    level,
    lapsed: lapsed === true,
    connectedAt,
    backend,
    ...classes,
    ...(reach === undefined ? {} : { reach }),
    ...(widerOf(read) ? { wider: true } : {}),
  };
}

async function get(target: BackendTarget, path: string): Promise<{ readonly status: number; readonly json: unknown }> {
  const send = target.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  let response: Response;
  try {
    response = await send(`${target.origin}${path}`, {
      method: "GET",
      headers: { authorization: `Bearer ${await target.backendToken()}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new BackendUnreachable("the backend couldn't be reached", { cause: error });
  }
  return { status: response.status, json: await response.json().catch(() => undefined) };
}
