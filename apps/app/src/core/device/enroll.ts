// Enrolling this device as the account's first device, as the terminal client's dev device does: the device's genesis head goes to the backend
// (backend API spec, rule 22), which starts the account under the identity the sign-in named, and the device registers itself with a request
// proof it signs (rule 24). Every key operation runs in the crypto core; this module moves bytes and talks HTTP.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { type DesktopSystem, desktopSystem } from "../desktop/system.ts";
import { sendRegistration } from "./registration.ts";

/** What enrolling needs from the device: the crypto core's work, behind a narrow interface the tests can stand in for. */
export interface EnrollingDevice {
  /** The device's id: 16 bytes. */
  readonly id: Uint8Array;
  /** The genesis head, made once and kept with the device, so a retry posts the same bytes. */
  readonly genesis: Uint8Array;
  /** The account id the genesis starts: its head's id, 32 bytes. */
  account(): Uint8Array;
  /** A request proof for an app write (rule 85), signed with the device's background key. */
  requestProof(request: { readonly method: string; readonly target: string; readonly body: Uint8Array; readonly account: Uint8Array }): Uint8Array;
  /** `requestProof` with the signature made off the JavaScript thread; a device without it signs with `requestProof`. */
  requestProofAsync?(request: {
    readonly method: string;
    readonly target: string;
    readonly body: Uint8Array;
    readonly account: Uint8Array;
  }): Promise<Uint8Array>;
  /** The version its crypto core says, which its registration reports (rule 24, from 1.51); undefined for a core that says none. */
  readonly coreVersion?: number | undefined;
}

/** A request proof from `device`, signed off the JavaScript thread where the device can. */
export async function proveRequest(
  device: { requestProof: EnrollingDevice["requestProof"]; requestProofAsync?: EnrollingDevice["requestProofAsync"] },
  request: { readonly method: string; readonly target: string; readonly body: Uint8Array; readonly account: Uint8Array },
): Promise<Uint8Array> {
  return device.requestProofAsync === undefined ? device.requestProof(request) : device.requestProofAsync(request);
}

export type EnrollProblem =
  /** Another device's genesis started the account: this one can't start it again. */
  | "account_exists"
  /** This device's genesis started another person's account: it is in use there, and can't start this one. */
  | "account_taken"
  /** The sign-in named another identity than this device's: sign in again from this device. */
  | "identity_mismatch"
  | "network"
  | "refused";

/**
 * How enrolling went. `no_device` is a phone that couldn't make its device, with the content-free code of why (`no_check` for one with no screen
 * lock): it signs in, but starts no account until it can.
 */
export type EnrollResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly problem: EnrollProblem }
  | { readonly ok: false; readonly problem: "no_device"; readonly code: string };

/**
 * What a phone that couldn't make its device can do about it: set a screen lock; nothing on this phone, which has no secure hardware for the
 * keys (Android before 12, or no TEE: the key module refuses software keys outside staging and local builds, launch check 124); or nothing
 * for now (another key failure).
 */
export type DeviceProblem = "no_screen_lock" | "no_secure_hardware" | "no_keys";

/** The problem a failed open's code (`no_check`, `keys:<step>:ERR_NO_SECURE_HARDWARE`, `keys:…`) says. */
export function deviceProblemOf(code: string): DeviceProblem {
  if (code === "no_check") {
    return "no_screen_lock";
  }
  return /^keys:\w+:ERR_NO_SECURE_HARDWARE$/.test(code) ? "no_secure_hardware" : "no_keys";
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/** The platforms the app registers a device as (rule 24). */
export type DevicePlatform = "web" | "ios" | "android" | "windows" | "macos" | "linux";

/**
 * What a device registers as, from React Native's `Platform.OS` and the desktop window's system: its phone platform, the desktop app's
 * system, or the web for every other one the app builds for.
 */
export function devicePlatform(os: string, desktop: DesktopSystem | undefined = desktopSystem()): DevicePlatform {
  if (os === "ios" || os === "android") {
    return os;
  }
  return desktop ?? "web";
}

const REQUEST_TIMEOUT_MS = 15_000;

export async function enrollDevice(input: {
  readonly origin: string;
  readonly backendToken: string;
  readonly device: EnrollingDevice;
  readonly platform: DevicePlatform;
  readonly fetch?: FetchFn;
}): Promise<EnrollResult> {
  const send = async (method: string, target: string, body: string, headers: Readonly<Record<string, string>> = {}) => {
    const response = await (input.fetch ?? ((url: string, init: RequestInit) => fetch(url, init)))(`${input.origin}${target}`, {
      method,
      headers: { ...headers, authorization: `Bearer ${input.backendToken}`, "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const json: unknown = await response.json().catch(() => undefined);
    return { status: response.status, error: field(json, "error"), detail: field(json, "detail") };
  };
  try {
    const stored = await send("POST", "/v1/bundle", JSON.stringify({ head: encodeBase64url(input.device.genesis) }));
    if (stored.status === 409 && stored.error === "head_conflict") {
      return { ok: false, problem: "account_exists" };
    }
    if (stored.status === 409 && stored.error === "account_taken") {
      return { ok: false, problem: "account_taken" };
    }
    if (stored.status === 400 && stored.error === "bundle_refused" && stored.detail === "key_mismatch") {
      return { ok: false, problem: "identity_mismatch" };
    }
    if (stored.status !== 200) {
      return { ok: false, problem: "refused" };
    }
    const target = `/v1/devices/${encodeBase64url(input.device.id)}`;
    const registered = await sendRegistration(
      input.platform,
      input.device.coreVersion,
      async (body) => {
        const proof = await proveRequest(input.device, { method: "PUT", target, body: new TextEncoder().encode(body), account: input.device.account() });
        return send("PUT", target, body, { "sylo-proof": encodeBase64url(proof) });
      },
      (answer) => answer.status === 400,
    );
    return registered.status === 200 ? { ok: true } : { ok: false, problem: "refused" };
  } catch {
    return { ok: false, problem: "network" };
  }
}

function field(json: unknown, name: string): string | undefined {
  const value = typeof json === "object" && json !== null ? Reflect.get(json, name) : undefined;
  return typeof value === "string" ? value : undefined;
}
