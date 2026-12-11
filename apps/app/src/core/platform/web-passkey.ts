// The browser's own check that it is the person at the keyboard: a WebAuthn assertion with user verification required, from this browser's
// platform authenticator (Touch ID on a Mac, Windows Hello, the phone's screen lock), against a passkey this browser made for it the first
// time; the authenticator data must say the person was verified. The check is local, as a phone's is: nothing of it goes to the server.
// Used to confirm a change your Sylo asked for (features/vault/passkey.ts) and to show a secret on the web and desktop builds, whose device
// keys are software keys that ask nobody (core/vault/page-check.ts).
import { isDesktopWindow } from "../companion/web-login.ts";
import { randomBytes } from "./random.ts";

export type WebPasskeyResult = "ok" | "failed" | "cancelled" | "unable";

/** Where this browser keeps the id of the passkey it made for these checks: an id alone, no secret. */
const CREDENTIAL_KEY = "sylo.vault-requests.passkey";
/** The user-verified bit of the authenticator data's flags (WebAuthn, 6.1). */
const UV = 0x04;
const TIMEOUT_MS = 60_000;

type WebAuthnClass = { isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean> };

/** Whether this browser has a platform authenticator that verifies the person (a Mac's Touch ID, Windows Hello, a screen lock). False off the web. */
export async function webPasskeyAvailable(): Promise<boolean> {
  const pkc = Reflect.get(globalThis, "PublicKeyCredential") as WebAuthnClass | undefined;
  if (pkc?.isUserVerifyingPlatformAuthenticatorAvailable === undefined || typeof navigator === "undefined" || navigator.credentials === undefined) {
    return false;
  }
  return pkc.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
}

/** Whether this page runs in the Sylo desktop app's window rather than a browser tab. */
export function inDesktopApp(): boolean {
  const address: unknown = Reflect.get(globalThis, "location");
  if (typeof address !== "object" || address === null) {
    return false;
  }
  const protocol: unknown = Reflect.get(address, "protocol");
  const hostname: unknown = Reflect.get(address, "hostname");
  return typeof protocol === "string" && typeof hostname === "string" && isDesktopWindow({ protocol, hostname });
}

function challenge(): Uint8Array<ArrayBuffer> {
  return new Uint8Array(randomBytes(32));
}

function toBase64url(bytes: ArrayBuffer): string {
  let text = "";
  for (const byte of new Uint8Array(bytes)) {
    text += String.fromCharCode(byte);
  }
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  const raw = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

/** Whether authenticator data says the person was verified, not only present. */
function verified(authData: ArrayBuffer | undefined): boolean {
  if (authData === undefined || authData.byteLength < 33) {
    return false;
  }
  return ((new Uint8Array(authData)[32] ?? 0) & UV) !== 0;
}

function stored(): string | undefined {
  try {
    return globalThis.localStorage?.getItem(CREDENTIAL_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function forget(): void {
  try {
    globalThis.localStorage?.removeItem(CREDENTIAL_KEY);
  } catch {
    // nothing kept to forget
  }
}

/** The first time: this browser makes a passkey for these checks, which itself asks the person to verify. */
async function makePasskey(): Promise<WebPasskeyResult> {
  const made = (await navigator.credentials.create({
    publicKey: {
      challenge: challenge(),
      rp: { name: "Sylo" },
      user: { id: challenge().slice(0, 16), name: "Sylo Vault", displayName: "Sylo Vault" },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged" },
      timeout: TIMEOUT_MS,
    },
  })) as PublicKeyCredential | null;
  const response = made?.response as AuthenticatorAttestationResponse | undefined;
  // a browser too old to hand over the authenticator data can't show the person was verified: it has no passkey check to give
  if (made !== null && made !== undefined && typeof response?.getAuthenticatorData !== "function") {
    return "unable";
  }
  if (made === null || made === undefined || !verified(response?.getAuthenticatorData())) {
    return "failed";
  }
  globalThis.localStorage?.setItem(CREDENTIAL_KEY, toBase64url(made.rawId));
  return "ok";
}

/** Every later time: an assertion against the passkey made, with the person verified. */
async function assertPasskey(id: string): Promise<WebPasskeyResult> {
  const got = (await navigator.credentials.get({
    publicKey: {
      challenge: challenge(),
      allowCredentials: [{ type: "public-key", id: fromBase64url(id) }],
      userVerification: "required",
      timeout: TIMEOUT_MS,
    },
  })) as PublicKeyCredential | null;
  const response = got?.response as AuthenticatorAssertionResponse | undefined;
  return got !== null && got !== undefined && verified(response?.authenticatorData) ? "ok" : "failed";
}

export async function webPasskeyCheck(): Promise<WebPasskeyResult> {
  if (!(await webPasskeyAvailable())) {
    return "unable";
  }
  const id = stored();
  try {
    return id === undefined ? await makePasskey() : await assertPasskey(id);
  } catch (error) {
    // the person dismissed the browser's sheet, it timed out, or the passkey this browser made is gone: nothing is written, the request stays
    // open, and the next try makes a passkey anew (which asks the person to verify too), so a deleted one never leaves them stuck
    if (error instanceof DOMException && error.name === "NotAllowedError") {
      if (id !== undefined) {
        forget();
      }
      return "cancelled";
    }
    return "failed";
  }
}
