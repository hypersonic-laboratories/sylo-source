// What the export reads from the backend with the person's backend token, as a device on their account: a kind's records a page at a time
// (backend API spec, rule 45), the devices' registrations (rule 25) and how many records are sealed to each epoch (rule 54), for an
// estimate of how much there is to read. Nothing here takes a request proof: all of it is reads. Records are opened by this device's keys
// at the address asked for (rule 32), never the one an answer is labelled with.
import { responseSchemas } from "@sylo/protocol/api/routes";
import { homeRouted } from "../home/records.ts";
import { type BackendTarget, BackendUnreachable } from "../recovery/backend.ts";

/** A record as a listing gives it: its envelope still sealed. */
export interface ListedRecord {
  readonly id: string;
  readonly version: number;
  readonly at: number;
  /** Base64url; absent for one the backend withheld. */
  readonly envelope?: string;
}

export interface RecordPage {
  readonly records: readonly ListedRecord[];
  /** What to list after for the next page; absent on the last. */
  readonly next?: string;
}

/** A record's address, as its envelope's context names it (backend API spec, rule 32). */
export type RecordAddress = Readonly<Record<string, string | number>>;

/** What the export reads records with: the backend's listing, and this device's keys to open them. */
export interface ExportRecords {
  list(scope: string, kind: string, after: string | undefined): Promise<RecordPage>;
  open(scope: string, ctx: RecordAddress, envelope: Uint8Array): Uint8Array | undefined;
}

/** A device the backend lists for the account. */
export interface ListedDevice {
  /** Its id, base64url. */
  readonly device: string;
  readonly platform: string;
  /** When it registered. */
  readonly at: number;
  /** Whether the account's newest head lists it. */
  readonly listed: boolean;
}

/** What opening records needs of the device: `AppDevice` has it. */
export interface RecordOpener {
  openRecord(scope: string, ctx: RecordAddress, envelope: Uint8Array): Uint8Array | undefined;
}

/** The backend refused the session's token (401): the session ended, or the account's purge has begun (backend API, rule 121). */
export class TokenRefused extends Error {
  override readonly name = "TokenRefused";
}

const REQUEST_TIMEOUT_MS = 30_000;
/** The most a listing page holds (rule 45). */
export const PAGE_LIMIT = 100;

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

/** The backend's records, opened with `device`'s keys. */
export function backendRecords(backend: BackendTarget, device: RecordOpener): ExportRecords {
  // a Sylo on the person's computer keeps its records there: listed through the channel (client protocol, rule 956)
  const target = homeRouted(backend);
  return {
    list: async (scope, kind, after) => {
      const query = `?limit=${PAGE_LIMIT}${after === undefined ? "" : `&after=${encodeURIComponent(after)}`}`;
      const answer = await get(target, `/v1/records/${encodeURIComponent(scope)}/${encodeURIComponent(kind)}${query}`);
      if (answer.status === 401) {
        throw new TokenRefused("list_records answered 401");
      }
      const parsed = answer.status === 200 ? responseSchemas.list_records.safeParse(answer.json) : undefined;
      if (parsed?.success !== true) {
        throw new BackendUnreachable(`list_records answered ${answer.status}`);
      }
      const records = parsed.data.records.map(({ id, version, at, envelope }) => ({ id, version, at, ...(envelope === undefined ? {} : { envelope }) }));
      return { records, ...(parsed.data.next === undefined ? {} : { next: parsed.data.next }) };
    },
    open: (scope, ctx, envelope) => device.openRecord(scope, ctx, envelope),
  };
}

/** The devices the backend has registered for the account (rule 25). */
export async function fetchDevices(target: BackendTarget): Promise<readonly ListedDevice[]> {
  const answer = await get(target, "/v1/devices");
  const parsed = answer.status === 200 ? responseSchemas.get_devices.safeParse(answer.json) : undefined;
  if (parsed?.success !== true) {
    throw new BackendUnreachable(`get_devices answered ${answer.status}`);
  }
  return parsed.data.devices.map(({ device, platform, at, listed }) => ({ device, platform, at, listed }));
}

/** How many records are sealed to the epochs of `scopes` (rule 54): about how many the export reads, or undefined when that isn't known. */
export async function fetchRecordCount(target: BackendTarget, scopes: readonly string[]): Promise<number | undefined> {
  const answer = await get(homeRouted(target), "/v1/epochs").catch(() => undefined);
  const parsed = answer?.status === 200 ? responseSchemas.get_epochs.safeParse(answer.json) : undefined;
  if (parsed?.success !== true) {
    return undefined;
  }
  // an epoch the newest head no longer lists names no scope: its records are counted, as they may still be listed
  return parsed.data.epochs.reduce((sum, epoch) => sum + (epoch.scope === undefined || scopes.includes(epoch.scope) ? epoch.records : 0), 0);
}
