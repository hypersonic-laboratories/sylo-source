// Reading one of the person's blobs with their own backend token (backend API spec, rules 47 and 50): `get_blob` answers the bytes as they
// were uploaded, sealed. A kept call's recording parts are read this way, one at a time, and opened on this device; the bytes are checked by the
// crypto core and the call record before any of them is played. Nothing here logs: a blob's id names the person's call.
import { homeRouted } from "../home/records.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import type { BlobRead } from "./recording.ts";

/** How long one blob may take: a 15-minute part is about 14 MB. */
const BLOB_TIMEOUT_MS = 60_000;
/** The largest blob the backend stores (rule 47): anything longer is not one of its answers. */
const MAX_BLOB_BYTES = 67_108_864;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Reads blob `id`: its bytes, or a content-free code (`blob_not_found`, `unauthenticated`, `network`, `http_<status>`, `too_large`). */
export async function readBlob(backend: BackendTarget, id: string): Promise<BlobRead> {
  // a Sylo on the person's computer keeps its blobs there: read through the channel (client protocol, rule 956)
  const target = homeRouted(backend);
  if (!ID.test(id)) {
    return { ok: false, code: "invalid" };
  }
  let bearer: string;
  try {
    bearer = await target.backendToken();
  } catch {
    return { ok: false, code: "unauthenticated" };
  }
  const send = target.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  let response: Response;
  try {
    response = await send(`${target.origin}/v1/blobs/${id}`, {
      method: "GET",
      headers: { authorization: `Bearer ${bearer}` },
      signal: AbortSignal.timeout(BLOB_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, code: "network" };
  }
  if (response.status !== 200) {
    const body: unknown = await response.json().catch(() => undefined);
    const error = typeof body === "object" && body !== null ? Reflect.get(body, "error") : undefined;
    return { ok: false, code: typeof error === "string" && /^[a-z_]{1,40}$/.test(error) ? error : `http_${response.status}` };
  }
  const bytes = new Uint8Array(await response.arrayBuffer().catch(() => new ArrayBuffer(0)));
  if (bytes.length === 0) {
    return { ok: false, code: "network" };
  }
  return bytes.length > MAX_BLOB_BYTES ? { ok: false, code: "too_large" } : { ok: true, bytes };
}
