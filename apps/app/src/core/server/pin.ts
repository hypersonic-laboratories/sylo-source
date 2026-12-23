// The server an install was pointed at by the person (crypto objects spec, rule 365): its identity key, the origin the person confirmed it at,
// and the newest proof's addresses, release and how it gives sign-in codes. Public values only, written after the crypto core passed a proof,
// and kept under one fixed name outside every namespace (core/platform/environment-store.ts), read before anything else at start.
import type { Environment } from "../config/endpoints.ts";
import type { DeviceStore } from "../platform/device-store.ts";

/** Where the pin is kept: one name, outside every namespace. */
export const PIN_KEY = "sylo.server";

/** Where the last server's address and fingerprint are kept after it was left, so a later setup at that address that meets another key says so. */
export const LEFT_KEY = "sylo.server.left";

export type CodeDelivery = "email" | "printed";

export interface Pin {
  /** The environment the server checks under, which is always the build's: the core refuses a proof of another. */
  readonly env: Environment;
  /** The server's identity public key, base64url of 32 bytes. */
  readonly identity: string;
  /** Its key id, as the core computed it: names the install's namespace and goes to every core instance as its server. */
  readonly keyId: string;
  /** The fingerprint the core computed and the server prints at each start, in four groups of five. */
  readonly fingerprint: string;
  /** The origin the person confirmed the server at, as the core normalised it. */
  readonly origin: string;
  /** The edge's WebSocket address and the backend's origin, from the newest proof that passed: both on the origin's host. */
  readonly connect: string;
  readonly api: string;
  /** The server image's release, for Settings and for "needs a newer server". */
  readonly release: string;
  /** The backend API spec's `major.minor` the server implements. */
  readonly apiVersion: string;
  readonly code: CodeDelivery;
}

/** What was left: the address and the fingerprint the install had before the person left that server. */
export interface LeftServer {
  readonly origin: string;
  readonly fingerprint: string;
}

const B64U_32 = /^[A-Za-z0-9_-]{43}$/;
// the pairing code's alphabet, four groups of five (crypto objects spec, rule 366)
const FINGERPRINT = /^[2-9A-HJ-NP-Z]{5}(?:-[2-9A-HJ-NP-Z]{5}){3}$/;
const API_VERSION = /^[0-9]{1,4}\.[0-9]{1,4}$/;
const ENVIRONMENTS: readonly Environment[] = ["local", "staging", "production"];

/** The pin in `text`, or undefined for text that is not one: a pin of any other shape is never taken, so nothing is read from half of one. */
export function readPinText(text: string | undefined): Pin | undefined {
  if (text === undefined) {
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  // Destructured, not read by quoted names: the web font's subset check takes a quoted word that is also an icon's name for a use of that icon.
  const { env, identity, keyId, fingerprint, origin, connect, api, release, apiVersion, code } = value as Record<string, unknown>;
  if (
    !ENVIRONMENTS.includes(env as Environment) ||
    typeof identity !== "string" ||
    !B64U_32.test(identity) ||
    typeof keyId !== "string" ||
    !B64U_32.test(keyId) ||
    typeof fingerprint !== "string" ||
    !FINGERPRINT.test(fingerprint) ||
    !isOrigin(origin, "https:") ||
    !isConnect(connect) ||
    !isOrigin(api, "https:") ||
    typeof release !== "string" ||
    release.length < 1 ||
    release.length > 64 ||
    typeof apiVersion !== "string" ||
    !API_VERSION.test(apiVersion) ||
    (code !== "email" && code !== "printed") ||
    !sameHost(origin, connect, api)
  ) {
    return undefined;
  }
  return { env: env as Environment, identity, keyId, fingerprint, origin, connect, api, release, apiVersion, code };
}

export function pinText(pin: Pin): string {
  const { env, identity, keyId, fingerprint, origin, connect, api, release, apiVersion, code } = pin;
  return JSON.stringify({ env, identity, keyId, fingerprint, origin, connect, api, release, apiVersion, code });
}

/** The pin kept in `raw`, the install's store as it is (no namespace). A store that refuses throws, so a refusal is never read as "no pin". */
export async function loadPin(raw: DeviceStore): Promise<Pin | undefined> {
  return readPinText(await raw.get(PIN_KEY));
}

export function savePin(raw: DeviceStore, pin: Pin): Promise<void> {
  return raw.set(PIN_KEY, pinText(pin));
}

export function forgetPin(raw: DeviceStore): Promise<void> {
  return raw.delete(PIN_KEY);
}

export async function loadLeft(raw: DeviceStore): Promise<LeftServer | undefined> {
  const text = await raw.get(LEFT_KEY).catch(() => undefined);
  if (text === undefined) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(text);
    const origin = typeof value === "object" && value !== null ? Reflect.get(value, "origin") : undefined;
    const fingerprint = typeof value === "object" && value !== null ? Reflect.get(value, "fingerprint") : undefined;
    return isOrigin(origin, "https:") && typeof fingerprint === "string" && FINGERPRINT.test(fingerprint) ? { origin, fingerprint } : undefined;
  } catch {
    return undefined;
  }
}

export function saveLeft(raw: DeviceStore, left: LeftServer): Promise<void> {
  return raw.set(LEFT_KEY, JSON.stringify({ origin: left.origin, fingerprint: left.fingerprint }));
}

function isOrigin(value: unknown, protocol: "https:"): value is string {
  if (typeof value !== "string" || value.length > 255) {
    return false;
  }
  const url = URL.parse(value);
  return url !== null && url.protocol === protocol && url.username === "" && url.password === "" && url.origin === value;
}

// The core already refuses a proof whose addresses leave the origin's host; a kept pin that says otherwise was not written by this app.
function sameHost(origin: string, connect: string, api: string): boolean {
  const host = URL.parse(origin)?.hostname;
  return host !== undefined && URL.parse(connect)?.hostname === host && URL.parse(api)?.hostname === host;
}

function isConnect(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 300) {
    return false;
  }
  const url = URL.parse(value);
  return url !== null && url.protocol === "wss:" && url.username === "" && url.password === "" && url.pathname === "/connect" && url.search === "";
}
