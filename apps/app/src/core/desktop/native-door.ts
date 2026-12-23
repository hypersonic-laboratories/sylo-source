// The desktop window's way to its native side for the crypto core and this computer's keys (apps/desktop/src-tauri/src/native.rs and
// device.rs): what the page's device code calls synchronously goes through a synchronous request to the app's own scheme, as the WebAssembly
// core in a browser answers at once; what waits on the person or the system (a key made, a presence signature behind its check, a vault
// key's ECDH, a card's send) goes through the window's commands. Nothing here holds a key: the page passes aliases, messages, prompts, public
// points and tapes, and gets back public keys, DER signatures, x-coordinates and tapes. Pure: the request and the command are given, so the
// tests run it against fakes.

import type { NativeInstance } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { Biometrics, CheckedSignature, HeldLockOpen, KeyLevel, KeyPurpose, PlatformKeys, PresenceHold } from "../device/key-store.ts";

/**
 * The window's commands for this computer as a device: exactly what capabilities/device.json grants. `link_open` is sent by core/links, and
 * `window_server` by ./shown-server.ts, not by this door.
 */
export const DEVICE_COMMANDS = [
  "keys_generate",
  "keys_sign",
  "keys_hold_sign",
  "keys_agree",
  "lock_keep",
  "lock_open",
  "lock_forget",
  "crypto_card_pay",
  "crypto_import_pick",
  "crypto_import_erase",
  "link_open",
  "window_server",
] as const;
export type DeviceCommand = (typeof DEVICE_COMMANDS)[number];

/** How a command reaches the native side: Tauri's `invoke`, in the window alone. */
export type DeviceInvoke = (command: DeviceCommand, args: Readonly<Record<string, unknown>>) => Promise<unknown>;

/** One synchronous request to the app's scheme: its path under it, its body, and the answer's status and text. */
export type Door = (path: string, body: Uint8Array | string) => { readonly status: number; readonly text: string };

/** What a synchronous request needs of `XMLHttpRequest`, so the tests can stand in for it. */
export interface SyncRequest {
  open(method: "POST", url: string, async: false): void;
  send(body: Uint8Array | string): void;
  readonly status: number;
  readonly responseText: string;
}

/** Where the app's scheme answers the window: `https://sylo.localhost/` on Windows, whose web view serves the app over https, else `sylo://localhost/`. */
export function schemeBase(pageProtocol: string): string {
  return pageProtocol === "https:" ? "https://sylo.localhost/" : "sylo://localhost/";
}

/** The door over synchronous requests made with `make`, to `base`. */
export function requestDoor(make: () => SyncRequest, base: string): Door {
  return (path, body) => {
    const request = make();
    request.open("POST", `${base}${path}`, false);
    request.send(body);
    return { status: request.status, text: request.responseText };
  };
}

/** Thrown where the native side couldn't answer: the scheme refused, or an answer wasn't what it owes. */
export class NativeUnavailable extends Error {
  override readonly name = "NativeUnavailable";
}

function json(door: Door, path: string, body: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const answer = door(path, JSON.stringify(body));
  if (answer.status !== 200) {
    throw new NativeUnavailable(`the app refused ${path} (HTTP ${answer.status})`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer.text);
  } catch (error) {
    throw new NativeUnavailable(`the app's answer to ${path} isn't JSON`, { cause: error });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new NativeUnavailable(`the app's answer to ${path} isn't a map`);
  }
  return parsed as Record<string, unknown>;
}

/** Bytes a native answer gave as an array of numbers, of `length` when given. */
function bytesOf(value: unknown, length?: number): Uint8Array {
  if (
    !Array.isArray(value) ||
    (length !== undefined && value.length !== length) ||
    !value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
  ) {
    throw new NativeUnavailable("the app answered without the bytes it owes");
  }
  return Uint8Array.from(value as number[]);
}

/** Base64url the app sent, as bytes. */
function decoded(text: string): Uint8Array {
  const bytes = decodeBase64url(text);
  if (bytes === undefined) {
    throw new NativeUnavailable("the app answered with text that isn't base64url");
  }
  return bytes;
}

/** A native instance's call answer: its status digit, then its output tape in base64url. */
function outcome(text: string): { readonly status: number; readonly output: Uint8Array } {
  const status = Number(text.slice(0, 1));
  if (!(status === 0 || status === 1 || status === 2)) {
    throw new NativeUnavailable("the app answered a call without its status");
  }
  return { status, output: decoded(text.slice(1)) };
}

/**
 * A maker of native instances of the crypto core for `SyloCrypto.fromNative`: each made through the scheme, its calls' tapes through it, a
 * card's send through the window's command, and ended through it. Each instance is the app's (crypto/native's, the phones' own), with its
 * refusals of every call that would move key material to the page.
 */
export function nativeInstances(door: Door, invoke: DeviceInvoke): () => NativeInstance {
  return () => {
    const made = json(door, "crypto/make", {});
    const instance = made.instance;
    if (typeof instance !== "number" || !Number.isSafeInteger(instance) || instance <= 0) {
      throw new NativeUnavailable("the app made no instance of the crypto core");
    }
    let ended = false;
    return {
      call: (request) => {
        const answer = door(`crypto/call/${instance}`, request);
        if (answer.status !== 200) {
          throw new NativeUnavailable(`the app refused a call to the crypto core (HTTP ${answer.status})`);
        }
        return outcome(answer.text);
      },
      // The export file's path is the app's alone: the page holds only the token of the pick the person made in the system's chooser, and the core
      // reads that file itself, so no password in it passes through here (crypto objects spec, rule 194).
      importLogins: (token, request) => {
        if (!/^[1-9][0-9]{0,19}$/.test(token)) {
          throw new NativeUnavailable("the app holds no such pick of an export file");
        }
        const answer = door(`crypto/import/${instance}/${token}`, request);
        if (answer.status !== 200) {
          throw new NativeUnavailable(`the app refused the import of a file (HTTP ${answer.status})`);
        }
        return outcome(answer.text);
      },
      cardPay: async (request) => {
        // The tape is copied into the command's arguments before this returns, so the caller may wipe it.
        const answer = await invoke("crypto_card_pay", { instance, tape: Array.from(request) });
        const status = typeof answer === "object" && answer !== null ? Reflect.get(answer, "status") : undefined;
        const output = typeof answer === "object" && answer !== null ? Reflect.get(answer, "output") : undefined;
        if (typeof status !== "number" || typeof output !== "string" || Reflect.get(answer as object, "ok") !== true) {
          throw new NativeUnavailable("the app didn't send the card");
        }
        return { status, output: decoded(output) };
      },
      end: () => {
        if (ended) {
          return;
        }
        ended = true;
        door(`crypto/end/${instance}`, "");
      },
    };
  };
}

/** A key operation the native side refused, with the phone module's code (`ERR_CANCELLED`, `ERR_KEY_FAILURE`, …) and the system's status. */
export class DesktopKeyError extends Error {
  override readonly name = "DesktopKeyError";
  readonly code: string;

  constructor(code: string, status: string | undefined) {
    super(status === undefined ? `the key operation failed: ${code}` : `the key operation failed: ${status}`);
    this.code = code;
  }
}

function refusal(answer: Record<string, unknown>): DesktopKeyError {
  const code = typeof answer.code === "string" && /^ERR_[A-Z_]{1,40}$/.test(answer.code) ? answer.code : "ERR_KEY_FAILURE";
  const status = typeof answer.status === "string" ? answer.status : undefined;
  return new DesktopKeyError(code, status);
}

function asked(answer: unknown): Record<string, unknown> {
  if (typeof answer !== "object" || answer === null || Array.isArray(answer)) {
    throw new NativeUnavailable("the app answered a key command with something other than a map");
  }
  const map = answer as Record<string, unknown>;
  if (map.ok !== true) {
    throw refusal(map);
  }
  return map;
}

const LEVELS: readonly string[] = ["secure-enclave", "tpm", "software"] satisfies readonly KeyLevel[];
const BIOMETRICS: readonly string[] = ["available", "not-enrolled", "unavailable"] satisfies readonly Biometrics[];

/** A presence signature's answer as the device code takes it: the signature, or why there is none, never a thrown error. */
async function checked(signing: Promise<unknown>): Promise<CheckedSignature> {
  try {
    return { ok: true, signature: bytesOf(asked(await signing).signature) };
  } catch (error) {
    const code = error instanceof DesktopKeyError ? error.code : "";
    switch (code) {
      case "ERR_CANCELLED":
        return { ok: false, reason: "cancelled" };
      case "ERR_UNAVAILABLE":
        return { ok: false, reason: "unavailable" };
      case "ERR_INVALIDATED":
      case "ERR_NO_KEY":
        return { ok: false, reason: "invalidated" };
      default:
        return { ok: false, reason: "failed" };
    }
  }
}

/** How a native refusal of the Locked copy's check reads to the world: a dismissed check, no copy or no check to ask, or a failure. */
function lockReason(code: string): "cancelled" | "none" | "failed" {
  if (code === "ERR_CANCELLED") {
    return "cancelled";
  }
  return code === "ERR_UNAVAILABLE" || code === "ERR_NO_KEY" || code === "ERR_INVALIDATED" ? "none" : "failed";
}

/** The Locked copy opened under the hold `handle`, so the statement signed next rides the same check. */
async function heldLockOpen(invoke: DeviceInvoke, handle: number, alias: string | undefined, prompt: string): Promise<HeldLockOpen> {
  if (alias === undefined) {
    return { ok: false, reason: "none" };
  }
  try {
    const bytes = asked(await invoke("lock_open", { alias, prompt, hold: handle })).bytes;
    const valid = Array.isArray(bytes) && bytes.every((one) => Number.isInteger(one) && one >= 0 && one < 256);
    return valid ? { ok: true, bytes: Uint8Array.from(bytes as number[]) } : { ok: false, reason: "failed" };
  } catch (error) {
    return { ok: false, reason: lockReason(error instanceof DesktopKeyError ? error.code : "") };
  }
}

/**
 * This computer's keys as the device code takes them (`PlatformKeys`): the Secure Enclave's on a Mac, the TPM's behind Windows Hello on a PC,
 * or Linux's, kept in software behind the account's password. A device made with keys this computer kept in software is marked so in its
 * bundle entry (`marksSoftware`): `soft`, or `dev` for a development build's (`softwareFallback`).
 */
export function desktopKeys(door: Door, invoke: DeviceInvoke): PlatformKeys {
  const sync = (path: string, body: Readonly<Record<string, unknown>> = {}) => {
    const answer = json(door, path, body);
    if (answer.ok !== true) {
      throw refusal(answer);
    }
    return answer;
  };
  return {
    generate: async (alias: string, purpose: KeyPurpose) => {
      const made = asked(await invoke("keys_generate", { alias, purpose }));
      if (typeof made.level !== "string" || !LEVELS.includes(made.level)) {
        throw new NativeUnavailable("the app named no level this page knows");
      }
      return { publicKey: bytesOf(made.publicKey, 65), level: made.level as KeyLevel };
    },
    publicKey: (alias) => {
      const found = sync("keys/public", { alias }).publicKey;
      return found === null ? undefined : bytesOf(found, 65);
    },
    signNow: (alias, message) => bytesOf(sync("keys/sign_now", { alias, message: encodeBase64url(message) }).signature),
    sign: (alias, message, prompt) => checked(invoke("keys_sign", { alias, message: Array.from(message), prompt })),
    hold: (prompt, purpose): PresenceHold | undefined => {
      let handle: unknown;
      try {
        handle = sync("keys/hold_begin", purpose === undefined ? { prompt } : { prompt, purpose }).handle;
      } catch {
        return undefined;
      }
      if (typeof handle !== "number") {
        return undefined;
      }
      return {
        sign: (alias, message) => checked(invoke("keys_hold_sign", { hold: handle, alias, message: Array.from(message), prompt })),
        openLock: (alias, lockPrompt) => heldLockOpen(invoke, handle, alias, lockPrompt),
        end: () => {
          json(door, "keys/hold_end", { handle });
        },
      };
    },
    agree: async (alias, point) => bytesOf(asked(await invoke("keys_agree", { alias, point: Array.from(point) })).shared, 32),
    remove: (alias) => {
      sync("keys/remove", { alias });
    },
    store: (name, bytes) => {
      sync("keys/store", { name, bytes: encodeBase64url(bytes) });
    },
    load: (name) => {
      const found = sync("keys/load", { name }).bytes;
      return found === null ? undefined : bytesOf(found);
    },
    erase: (name) => {
      sync("keys/erase", { name });
    },
    biometrics: () => {
      const said = sync("keys/biometrics").biometrics;
      return typeof said === "string" && BIOMETRICS.includes(said) ? (said as Biometrics) : "unavailable";
    },
    asksPerson: (alias) => sync("keys/asks_person", { alias }).asksPerson === true,
    userVerified: (alias) => sync("keys/user_verified", { alias }).userVerified === true,
    softwareFallback: () => sync("keys/software_fallback").softwareFallback === true,
    legacy: () => sync("keys/legacy").legacy === true,
    marksSoftware: true,
  };
}
