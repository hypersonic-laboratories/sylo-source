// The backend's routes for deleting an account (backend API spec, rules 117 to 120), with the person's backend token: asking for it and
// cancelling it, each with a request proof a presence key signed for exactly that request, and reading it, its signed proof included.
import { i18n } from "@lingui/core";
import { responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { NoCredentials } from "../chat/connection.ts";
import type { BackendTarget } from "../recovery/backend.ts";

/** Where a deletion is asked for, cancelled and read: one per account. */
export const DELETION_PATH = "/v1/deletion";
const REQUEST_TIMEOUT_MS = 15_000;

/** A deletion as the backend answers it: when it was asked for and is due, the device that asked, its signed proof, and whether the purge began. */
export interface Deletion {
  readonly requested: number;
  readonly due: number;
  readonly device: Uint8Array;
  readonly proof: Uint8Array;
  readonly started: boolean;
}

/**
 * What a call came to: the deletion (or none), `{}` for a cancel; the session gone (the backend no longer takes it, as after the purge); the
 * backend's refusal with its code, and detail when it gave one; or no answer worth more than asking again.
 */
export type DeletionAnswer =
  | { readonly kind: "deletion"; readonly deletion: Deletion | undefined }
  | { readonly kind: "signed_out" }
  | { readonly kind: "refused"; readonly code: string; readonly detail?: string }
  | { readonly kind: "unreachable" };

async function call(target: BackendTarget, method: "GET" | "POST" | "DELETE", proof?: Uint8Array): Promise<DeletionAnswer> {
  let token: string;
  try {
    token = await target.backendToken();
  } catch (error) {
    return error instanceof NoCredentials && error.reason === "signed_out" ? { kind: "signed_out" } : { kind: "unreachable" };
  }
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, "accept-language": i18n.locale || "en" };
  if (proof !== undefined) {
    headers["sylo-proof"] = encodeBase64url(proof);
  }
  const send = target.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  let response: Response;
  try {
    response = await send(`${target.origin}${DELETION_PATH}`, { method, headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    return { kind: "unreachable" };
  }
  const json: unknown = await response.json().catch(() => undefined);
  return answerOf(method, response.status, json);
}

function answerOf(method: "GET" | "POST" | "DELETE", status: number, json: unknown): DeletionAnswer {
  if (status === 401 && member(json, "error") === "unauthenticated") {
    return { kind: "signed_out" };
  }
  if (status === 200) {
    return method === "DELETE" ? cancelled(json) : deletionOf(json);
  }
  const code = member(json, "error");
  if (status >= 400 && status < 500 && code !== undefined) {
    const detail = member(json, "detail");
    return { kind: "refused", code, ...(detail === undefined ? {} : { detail }) };
  }
  return { kind: "unreachable" };
}

function cancelled(json: unknown): DeletionAnswer {
  return responseSchemas.delete_deletion.safeParse(json).success ? { kind: "deletion", deletion: undefined } : { kind: "unreachable" };
}

// `post_deletion` and `get_deletion` answer alike (rule 120).
function deletionOf(json: unknown): DeletionAnswer {
  const parsed = responseSchemas.get_deletion.safeParse(json);
  if (!parsed.success) {
    return { kind: "unreachable" };
  }
  const held = parsed.data.deletion;
  if (held === undefined) {
    return { kind: "deletion", deletion: undefined };
  }
  const device = decodeBase64url(held.device);
  const proof = decodeBase64url(held.proof);
  return device === undefined || proof === undefined
    ? { kind: "unreachable" }
    : { kind: "deletion", deletion: { requested: held.requested, due: held.due, device, proof, started: held.started } };
}

function member(json: unknown, name: string): string | undefined {
  const value = typeof json === "object" && json !== null ? Reflect.get(json, name) : undefined;
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,40}$/.test(value) ? value : undefined;
}

/**
 * Whether the backend purged `account` (base64url), by its own record (rule 123), asked with no credential: the purge ended every session of the
 * account's. Undefined when it didn't say: out of reach, or a backend older than the route.
 */
export async function readPurged(target: Pick<BackendTarget, "origin" | "fetch">, account: string): Promise<boolean | undefined> {
  const send = target.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  try {
    const response = await send(`${target.origin}/v1/purged/${account}`, { method: "GET", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const parsed = response.status === 200 ? responseSchemas.get_purged.safeParse(await response.json()) : undefined;
    return parsed?.success === true ? parsed.data.purged : undefined;
  } catch {
    return undefined;
  }
}

/** The account's deletion, or none (rule 120). */
export function readDeletion(target: BackendTarget): Promise<DeletionAnswer> {
  return call(target, "GET");
}

/** Asks for the account's deletion (rule 118), with a presence key's proof for exactly this request. */
export function askDeletion(target: BackendTarget, proof: Uint8Array): Promise<DeletionAnswer> {
  return call(target, "POST", proof);
}

/** Cancels the account's pending deletion (rule 119), with a presence key's proof for exactly this request. */
export function cancelDeletion(target: BackendTarget, proof: Uint8Array): Promise<DeletionAnswer> {
  return call(target, "DELETE", proof);
}
