// What reading the Unlock Log asks of the crypto core on this device (backend API spec, rules 66 to 78; crypto objects spec, rule 87): each
// entry opened with a `core` secret and its body decoded, a carried log pin's signature, the chain's check, logged intents and receipts
// decoded, and receipts checked with the key set this build carries. Every check and every opening is the core's; this module picks the call.
import type { BundleChain, DevDevice, KeyHistory, LogFork, LogHead, PlatformDevice, ServedEntry, SyloCrypto, TapeMap } from "@sylo/crypto";
import type { KeySet } from "@sylo/protocol/keyrelease/binding";
import { receiptKey } from "@sylo/protocol/keyrelease/key-set";

export type Checked<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string };

/** What `verifyReceipt` refuses with in a build that carries no key set: nothing can check a receipt there, which isn't a receipt failing. */
export const NO_KEY_SET = "no_key_set";

/** A log pin as an entry's body carries it (rule 75). */
export interface CarriedPin {
  readonly seq: number;
  readonly hash: Uint8Array;
  readonly by: Uint8Array;
  readonly sig: Uint8Array;
}

/** What the log reader needs of the core: `AppDevice.logReader` gives it, and the tests can stand in for it. */
export interface LogReader {
  account(): Uint8Array;
  /** Opens an entry's envelope with the secret of the `core` epoch its header names, authenticated or not, and decodes its body. */
  open(envelope: Uint8Array): Checked<{ readonly body: TapeMap; readonly authenticated: boolean }>;
  /** Whether a carried pin counts: signed by a known key some head of the chain listed, and whether the last head still lists it. */
  pinSigned(pin: CarriedPin): { readonly signed: boolean; readonly current: boolean };
  /**
   * `verify_log` (rule 72), with the keys whose carried pins the person set aside here (rule 73): the new log pin, or the code it refuses
   * with and, for a fork, what found it.
   */
  verify(input: {
    readonly pin?: LogHead;
    readonly kept: readonly LogHead[];
    readonly head?: LogHead;
    readonly entries: readonly ServedEntry[];
    readonly dismissed: readonly Uint8Array[];
  }): { readonly ok: true; readonly pin: LogHead | null } | { readonly ok: false; readonly code: string; readonly fork?: LogFork };
  /** What became of a known key some head of the chain listed (rule 73): its device, and when a head stopped listing it. */
  keyHistory(kid: Uint8Array): KeyHistory | undefined;
  /** A logged intent or receipt, decoded without checking its signature (rule 75), with its id. */
  decode(type: "intent" | "receipt", bytes: Uint8Array): Checked<{ readonly object: TapeMap; readonly id: Uint8Array }>;
  /** The device whose known key `kid` is, in the last head of the chain this device holds. */
  deviceOfKey(kid: Uint8Array): Uint8Array | undefined;
  /** Checks a receipt (rule 87) with the key-release Worker's key this build carries, after the receipt before it in the chain. */
  verifyReceipt(
    receipt: Uint8Array,
    previous: { readonly id: Uint8Array; readonly seq: number } | undefined,
  ): Checked<{ readonly id: Uint8Array; readonly seq: number }>;
}

export interface CoreReaderInput {
  readonly crypto: SyloCrypto;
  /** The device's core object for what its account's root key opens: a dev device, or one whose keys the phone holds. */
  readonly device: DevDevice | PlatformDevice;
  /** The account's chain as this device holds it now. */
  readonly chain: () => BundleChain;
  /** The key-release Worker's key set this build carries, or undefined where it carries none (key release spec, rule 4). */
  readonly keySet: KeySet | undefined;
}

export function coreLogReader({ crypto, device, chain, keySet }: CoreReaderInput): LogReader {
  const account = () => chain().last().account;
  return {
    account,
    open: (envelope) => {
      const opened = device.open({ chain: chain(), scope: "core", ctx: { use: "unlock-log", account: account() }, envelope, authenticated: false });
      if (!opened.ok) {
        return opened;
      }
      const decoded = crypto.decodeObject("unlock-log-entry", opened.plaintext);
      return decoded.ok ? { ok: true, body: decoded.object, authenticated: opened.authenticated } : decoded;
    },
    pinSigned: (pin) => {
      const checked = chain().logPinSigned(pin);
      return { signed: checked.signed, current: checked.current };
    },
    verify: (input) => {
      const checked = crypto.checkLog({ account: account(), ...input });
      if (checked.ok) {
        return checked;
      }
      return checked.fork === null ? { ok: false, code: checked.code } : { ok: false, code: checked.code, fork: checked.fork };
    },
    keyHistory: (kid) => chain().keyHistory(kid) ?? undefined,
    decode: (type, bytes) => {
      const decoded = crypto.decodeObject(type, bytes);
      return decoded.ok ? { ok: true, object: decoded.object, id: decoded.id } : decoded;
    },
    deviceOfKey: (kid) =>
      chain()
        .last()
        .devices.find((listed) => listed.keys.some((key) => sameBytes(key.kid, kid)))?.id,
    verifyReceipt: (receipt, previous) => {
      const decoded = crypto.decodeObject("receipt", receipt);
      if (!decoded.ok) {
        return decoded;
      }
      const by = decoded.object.by;
      if (keySet === undefined || !(by instanceof Uint8Array)) {
        return { ok: false, code: keySet === undefined ? NO_KEY_SET : "malformed" };
      }
      const keyreleasePk = receiptKey(keySet, by, (sign) => crypto.keyId("ed25519", sign));
      return chain().verifyReceipt({ keyreleasePk, receipt, ...(previous === undefined ? {} : { previous }) });
    },
  };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
