// The backend's routes the Unlock Log reads with the person's backend token (backend API spec, rules 25 and 69): the log a page at a time,
// and the devices' registrations, which say each device's platform. Neither takes a request proof: both are reads.
import { responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { type BackendTarget, BackendUnreachable } from "../recovery/backend.ts";

/** One entry as the backend serves it (rule 69). */
export interface ServedLogEntry {
  readonly seq: number;
  readonly at: number;
  readonly writer: string;
  readonly prev: Uint8Array | null;
  readonly envelope: Uint8Array;
}

export interface LogPage {
  readonly entries: readonly ServedLogEntry[];
  readonly head?: { readonly seq: number; readonly hash: Uint8Array };
  readonly next?: number;
}

const REQUEST_TIMEOUT_MS = 15_000;
const PAGE_LIMIT = 100;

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

/** The entries after `after`, at most a page, with the log's head and where the next page starts. */
export async function fetchLogPage(target: BackendTarget, after: number): Promise<LogPage> {
  const answer = await get(target, `/v1/unlock-log?after=${after}&limit=${PAGE_LIMIT}`);
  const parsed = answer.status === 200 ? responseSchemas.get_unlock_log.safeParse(answer.json) : undefined;
  if (parsed?.success !== true) {
    throw new BackendUnreachable(`get_unlock_log answered ${answer.status}`);
  }
  const entries: ServedLogEntry[] = [];
  for (const entry of parsed.data.entries) {
    const envelope = decodeBase64url(entry.envelope);
    const prev = entry.prev === undefined ? null : decodeBase64url(entry.prev);
    if (envelope === undefined || prev === undefined) {
      throw new BackendUnreachable("get_unlock_log answered bytes that aren't base64url");
    }
    entries.push({ seq: entry.seq, at: entry.at, writer: entry.writer, prev, envelope });
  }
  const { head, next } = parsed.data;
  const hash = head === undefined ? undefined : decodeBase64url(head.hash);
  return {
    entries,
    ...(head === undefined || hash === undefined ? {} : { head: { seq: head.seq, hash } }),
    ...(next === undefined ? {} : { next }),
  };
}

/** Each registered device's platform, by its id in base64url (rule 25); a device registered nowhere has none. */
export async function fetchPlatforms(target: BackendTarget): Promise<ReadonlyMap<string, string>> {
  const answer = await get(target, "/v1/devices");
  const parsed = answer.status === 200 ? responseSchemas.get_devices.safeParse(answer.json) : undefined;
  if (parsed?.success !== true) {
    throw new BackendUnreachable(`get_devices answered ${answer.status}`);
  }
  return new Map(parsed.data.devices.map((device) => [device.device, device.platform]));
}
