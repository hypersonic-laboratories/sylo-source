// The device's half of a sealed Sylo (client protocol, rules 45 and 46; crypto objects spec, rules 67 to 74): when your Sylo's `welcome` or
// `rekey` names its activation key, the device signs a session intent for that activation with its background key, silently, and seals the
// `core` and `conversation` keys to it, which it sends as a `session` frame. It writes each intent it signs to the person's Unlock Log (backend
// API spec, rule 76). An app on a phone does the same with its hardware keys; this is the terminal client's dev device, whose keys are a file.
import type { BundleChain, DevDevice, SyloCrypto, TapeMap } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { SessionFrame } from "@sylo/protocol/client/frames";
import type { SessionSigner } from "@sylo/protocol/client/session";
import { loadCore } from "./core-module.ts";
import { type DeviceInput, deviceCore, savedDevice } from "./enroll.ts";

/** The scopes a session names: what your Sylo reads and writes in the conversation (crypto objects spec, rule 68). */
export const SESSION_SCOPES = ["conversation", "core"] as const;
/** A session's lifetime, the longest rule 69 allows; your Sylo asks for another before it ends. */
const SESSION_MS = 3_600_000;
/** The reads a session's root may spend at the backend (backend API spec, rule 28). */
const SESSION_READS = 10_000;
/** The longest a sub-intent naming `peers` lasts (crypto objects spec, rule 344), and the reads the app gives one. */
const PEERS_MS = 60_000;
const PEERS_READS = 1000;

/** Where an intent the device signed goes: the person's Unlock Log. Fire and forget: the session doesn't wait for it. */
export type IntentLog = (intent: Uint8Array, device: SigningDevice) => void;

/** What a device's keys do here: the terminal's dev device does it itself, and a scripted phone's keys do too (./chats-phone.ts). */
export type SigningKeys = Pick<DevDevice, "sign" | "seal" | "open" | "sealIntentKeys" | "logEntry" | "deposit">;

/** A device that holds the account's keys and signs sessions for your Sylo. */
export class SigningDevice implements SessionSigner {
  readonly crypto: SyloCrypto;
  readonly device: SigningKeys;
  readonly chain: BundleChain;
  readonly account: Uint8Array;
  readonly #now: () => number;
  readonly #log: IntentLog | undefined;

  constructor(input: {
    readonly crypto: SyloCrypto;
    readonly device: SigningKeys;
    readonly chain: BundleChain;
    readonly now?: () => number;
    readonly log?: IntentLog;
  }) {
    this.crypto = input.crypto;
    this.device = input.device;
    this.chain = input.chain;
    this.account = input.chain.last().account;
    this.#now = input.now ?? Date.now;
    this.#log = input.log;
  }

  /**
   * A session intent for the activation `activationKey` names, naming the current epoch of each session scope by the device's own chain, and
   * the scopes' keys sealed to the activation. Undefined for a key that isn't an activation key, or a scope with no current epoch.
   */
  session(activationKey: string): SessionFrame | undefined {
    return this.#released(activationKey, SESSION_SCOPES, SESSION_MS, { kind: "session", reads: SESSION_READS });
  }

  /**
   * A sub-intent that names `peers` alone, for a minute (crypto objects spec, rule 344): the secret your Sylo seals an item to a contact with, or opens what
   * came with. Asked for by name (./people-requests.ts) and never as the chat's own `subIntent`, so the chat client releases it to no ask.
   */
  peers(activationKey: string): SessionFrame | undefined {
    return this.#released(activationKey, ["peers"], PEERS_MS, { kind: "sub", reads: PEERS_READS, parent: new Uint8Array(32) });
  }

  #released(activationKey: string, names: readonly string[], lasts: number, as: TapeMap): SessionFrame | undefined {
    const keyObject = decodeBase64url(activationKey);
    const decoded = keyObject === undefined ? undefined : this.crypto.decodeObject("activation-key", keyObject);
    if (keyObject === undefined || decoded === undefined || !decoded.ok) {
      return undefined;
    }
    const now = this.#now();
    const scopes: { scope: string; epoch: number }[] = [];
    for (const scope of names) {
      const current = this.chain.currentEpoch(scope, now);
      if (!current.ok) {
        return undefined;
      }
      scopes.push({ scope, epoch: current.epoch });
    }
    const members: TapeMap = { ...as, account: this.account, bundle: this.chain.last().head, scopes, nbf: now, exp: now + lasts, aud: decoded.id };
    const signed = this.device.sign("intent", members, "background");
    const sealed = signed.ok ? this.device.sealIntentKeys({ activationKey: keyObject, intent: signed.signed }) : undefined;
    if (!signed.ok || sealed === undefined || !sealed.ok) {
      return undefined;
    }
    this.#log?.(signed.signed, this);
    return { type: "session", intent: encodeBase64url(signed.signed), sealedKeys: encodeBase64url(sealed.sealed) };
  }

  /** The Unlock Log's entry for an intent this device signed outside a session (a routine's), fire and forget as a session's is. */
  logIntent(intent: Uint8Array): void {
    this.#log?.(intent, this);
  }

  /** A request proof for a POST of `body` to `path`, signed with the background key (backend API spec, rule 100); undefined when the core refuses. */
  requestProof(path: string, body: Uint8Array): Uint8Array | undefined {
    const now = this.#now();
    const request = this.crypto.requestDigest({ method: "POST", target: path, body });
    const proof = this.device.sign("request-proof", { account: this.account, bundle: this.chain.last().head, request, at: now }, "background");
    return proof.ok ? proof.signed : undefined;
  }

  /** An authenticated envelope of `scope`, opened in the crypto core with the scope's key under `ctx`; undefined when the core refuses it. */
  openRecord(scope: string, ctx: Readonly<Record<string, string | number>>, envelope: Uint8Array): Uint8Array | undefined {
    const opened = this.device.open({ chain: this.chain, scope, ctx, envelope, authenticated: true });
    return opened.ok ? opened.plaintext : undefined;
  }
}

/** The user's saved dev device, with its own chain (the genesis it signed), in a crypto core instance of its own. */
export async function loadSigningDevice(input: DeviceInput, log?: IntentLog): Promise<SigningDevice> {
  const crypto = deviceCore(await loadCore(), input);
  const { device, genesis } = savedDevice(crypto, input);
  const opened = crypto.openChain({ heads: [genesis], pinned: null });
  if (!opened.ok) {
    throw new Error(`the saved genesis doesn't open: ${opened.code}`);
  }
  return new SigningDevice({
    crypto,
    device,
    chain: opened.chain,
    ...(input.now === undefined ? {} : { now: input.now }),
    ...(log === undefined ? {} : { log }),
  });
}

export interface UnlockLogTarget {
  /** The backend's origin. */
  readonly api: string;
  /** The person's backend token, renewed as it nears its end. */
  readonly backendToken: () => Promise<string>;
  readonly fetch?: typeof fetch;
  /** Told the HTTP status of each append, or 0 when it couldn't be made: content-free. */
  readonly appended?: (status: number) => void;
}

/**
 * Appends an `intent` entry for each intent the device signs (backend API spec, rules 68 and 76): sealed authenticated to `core`, sent with a
 * request proof by the device. A failed append is told and dropped: it records the intent, and never holds back the session.
 */
export function unlockLog(target: UnlockLogTarget): IntentLog {
  return (intent, device) => {
    appendIntent(target, intent, device).then(
      (status) => target.appended?.(status),
      () => target.appended?.(0),
    );
  };
}

async function appendIntent(target: UnlockLogTarget, intent: Uint8Array, signing: SigningDevice): Promise<number> {
  const now = Date.now();
  const entry = signing.device.logEntry({ chain: signing.chain, intent, at: now, now });
  if (!entry.ok) {
    return 0;
  }
  const path = "/v1/unlock-log";
  const body = new TextEncoder().encode(
    JSON.stringify({ id: encodeBase64url(crypto.getRandomValues(new Uint8Array(16))), envelope: encodeBase64url(entry.envelope) }),
  );
  const request = signing.crypto.requestDigest({ method: "POST", target: path, body });
  const proof = signing.device.sign("request-proof", { account: signing.account, bundle: signing.chain.last().head, request, at: now }, "background");
  if (!proof.ok) {
    return 0;
  }
  const response = await (target.fetch ?? fetch)(new URL(path, target.api), {
    method: "POST",
    headers: {
      authorization: `Bearer ${await target.backendToken()}`,
      "content-type": "application/json",
      "sylo-proof": encodeBase64url(proof.signed),
    },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  await response.body?.cancel();
  return response.status;
}
