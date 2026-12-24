// Each intent this device signs goes to the person's Unlock Log (backend API spec, rules 68 and 76), as the terminal client's dev device does:
// an `intent` entry sealed authenticated to `core`, sent with a request proof the device signs. The core seals and signs; this moves bytes.
import type { LogHead } from "@sylo/crypto";
import { responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { randomBytes } from "../platform/random.ts";
import { type FetchFn, proveRequest } from "./enroll.ts";

/** What appending needs from the device: the crypto core's work, behind a narrow interface the tests can stand in for. */
export interface LoggingDevice {
  account(): Uint8Array;
  /** The sealed `intent` entry for an intent this device signed, carrying `pin` signed, or undefined when the core refuses one. */
  logEntry(intent: Uint8Array, at: number, pin?: LogHead): Promise<Uint8Array | undefined>;
  requestProof(request: { readonly method: string; readonly target: string; readonly body: Uint8Array; readonly account: Uint8Array }): Uint8Array;
  /** `requestProof` with the signature made off the JavaScript thread; a device without it signs with `requestProof`. */
  requestProofAsync?(request: {
    readonly method: string;
    readonly target: string;
    readonly body: Uint8Array;
    readonly account: Uint8Array;
  }): Promise<Uint8Array>;
}

export interface UnlockLogTarget {
  /** The backend's origin. */
  readonly origin: string;
  /** The person's backend token, renewed as it nears its end. */
  readonly backendToken: () => Promise<string>;
  readonly fetch?: FetchFn;
  readonly now?: () => number;
  /** Told the HTTP status of each append, or 0 when it couldn't be made: content-free. */
  readonly appended?: (status: number) => void;
  /** Told the `seq` and hash of each entry the backend took, which the device keeps and checks the log against (rule 71). */
  readonly kept?: (account: Uint8Array, entry: { readonly seq: number; readonly hash: Uint8Array }) => void;
  /** This device's log pin, which each entry it writes carries signed (rule 75); undefined while it has verified no log. */
  readonly pin?: (account: Uint8Array) => Promise<LogHead | undefined>;
}

const PATH = "/v1/unlock-log";
const REQUEST_TIMEOUT_MS = 15_000;
const ENTRY_ID_BYTES = 16;

/** Appends each intent it's given, without waiting: a failed append is told and dropped, and never holds back the session it records. */
export function unlockLog(target: UnlockLogTarget, device: LoggingDevice): (intent: Uint8Array) => void {
  return (intent) => {
    appendIntent(target, device, intent).then(
      (status) => target.appended?.(status),
      () => target.appended?.(0),
    );
  };
}

/** Appends the `intent` entry for one intent this device signed: the HTTP status, or 0 when the core sealed none. */
export async function appendIntent(target: UnlockLogTarget, device: LoggingDevice, intent: Uint8Array): Promise<number> {
  // The entry's seal and its proof wait for the caller's turn to end, so the welcome that signed the session returns before they start.
  await Promise.resolve();
  // An entry without its pin is still the record the person reads, so a store that can't be read costs the pin alone.
  const pin = await target.pin?.(device.account()).catch(() => undefined);
  const envelope = await device.logEntry(intent, (target.now ?? Date.now)(), pin);
  if (envelope === undefined) {
    return 0;
  }
  const id = encodeBase64url(randomBytes(ENTRY_ID_BYTES));
  const body = JSON.stringify({ id, envelope: encodeBase64url(envelope) });
  const proof = await proveRequest(device, { method: "POST", target: PATH, body: new TextEncoder().encode(body), account: device.account() });
  const send = target.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  const response = await send(`${target.origin}${PATH}`, {
    method: "POST",
    headers: { authorization: `Bearer ${await target.backendToken()}`, "content-type": "application/json", "sylo-proof": encodeBase64url(proof) },
    body,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const answer = response.status === 200 ? responseSchemas.post_unlock_log.safeParse(await response.json().catch(() => undefined)) : undefined;
  const hash = answer?.success === true ? decodeBase64url(answer.data.hash) : undefined;
  if (answer?.success === true && hash !== undefined) {
    target.kept?.(device.account(), { seq: answer.data.seq, hash });
  } else if (answer === undefined) {
    await response.body?.cancel();
  }
  return response.status;
}
