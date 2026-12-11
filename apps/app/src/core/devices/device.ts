// What the device list and removing a device need of this device (crypto objects spec, rules 55 to 66 and 114 to 115; backend API spec, rule
// 138): core/device/app-device.ts implements it on this device's keys, every signature and seal the crypto core's, and the tests run the real
// core. This module only names what is asked.
import type { TapeValue } from "@sylo/crypto";
import type { LineChecked, OnLine } from "../people/own-line.ts";
import type { RotatingDevice } from "../rotation/device.ts";

/** A record version's context (backend API spec, rule 32): `use`, `scope`, `kind`, `id` and `version`. */
export type RecordContext = Readonly<Record<string, string | number>>;

/** A device the last head of this device's chain lists: its id, and whether it is a dev device, which production refuses. */
export interface ListedEntry {
  readonly id: Uint8Array;
  readonly dev: boolean;
  /** A web entry (crypto objects spec, rule 246): a browser's keys in software, opened with its computer's passkey; `until` is when it ends. */
  readonly web?: { readonly until: number };
}

/** A request a proof signs: its method, its target and the exact bytes of its body (crypto objects spec, rule 96). */
export interface ProvenRequest {
  readonly method: string;
  readonly target: string;
  readonly body: Uint8Array;
}

/**
 * A removal signed (rules 114 and 115): the head after this device's last, without the device, carrying the statement its presence key signed.
 * Or why there is none: the person dismissed the check (`cancelled`), none is set up (`unavailable`), a phone's keys are still moving to its
 * hardware (`keys_moving`), the device is this one (`this_device`) or isn't listed (`not_listed`), or the crypto core's code.
 */
export type SignedRemoval =
  | {
      readonly ok: true;
      readonly head: Uint8Array;
      /** On an account that has a line: the `set` statement of a head that changes the trusted set, sent with it in the one request (crypto objects spec, rule 357). */
      readonly line?: Uint8Array;
    }
  | { readonly ok: false; readonly code: string };

/** What a head says for scope wraps: the web entries it lists, the time they are judged at (the later of the head's and now), and every epoch it adds to the head before. */
export interface WebView {
  readonly at: number;
  readonly entries: readonly { readonly id: Uint8Array; readonly until: number }[];
  readonly added: readonly { readonly scope: string; readonly epoch: number }[];
}

/** What dropping the web entries that lapsed (`dropLapsed`) needs of the backend: a head stored, and the chain read when another device's head came first. */
export interface LapseRoutes {
  /** Stores a head with the backend (rule 22): `conflict` when another device's head took its place, `failed` for anything else. */
  post(head: Uint8Array): Promise<"stored" | "conflict" | "failed">;
  /** Every head of the account the backend stores, or undefined when it did not answer. */
  chain(): Promise<readonly Uint8Array[] | undefined>;
}

export interface DevicesDevice {
  readonly id: Uint8Array;
  /**
   * Told the names the person's Chrome links carry in the sealed records (their rename, rule 138), by grant id (base64url), each time the list is
   * read and after a rename. The grant is signed and keeps the name its approval gave it; this device shows the record's name where the grant's
   * would show (rule 144): the sign-in card and the offer to take over a task in that Chrome.
   */
  readonly chromeNames?: (names: ReadonlyMap<string, string>) => void;
  /** The account, 32 bytes. */
  account(): Uint8Array;
  /** The devices the last head of this device's chain lists, in the head's order. */
  listed(): readonly ListedEntry[];
  /** The `seq` and id of this device's last head: its pin. */
  pin(): { readonly seq: number; readonly head: Uint8Array };
  /** Every head of the account this device holds, from its genesis. */
  heads(): readonly Uint8Array[];
  /** Takes `heads` (from the genesis) as this device's chain when they keep its pin; false, keeping nothing, when they don't (rule 66). */
  adoptChain(heads: readonly Uint8Array[]): Promise<boolean>;
  /** Takes a head this device signed as its chain's newest. */
  keepHead(head: Uint8Array): Promise<void>;
  /** A head's `seq` and id, as the crypto core decodes it, checking no signature; undefined for bytes that aren't a head. */
  headOf(head: Uint8Array): { readonly seq: number; readonly id: Uint8Array } | undefined;
  /** Why this device can't sign a removal now (`keys_moving`, `unavailable`), or undefined when it can ask the person. */
  removalBlocked(): string | undefined;
  /** This device's part in "Remove and lock out" (crypto objects spec, rule 340), or undefined where its core makes no rotation (a dev device). */
  rotation?(): RotatingDevice | undefined;
  /**
   * Whether this device's chain has moved to an identity it doesn't hold (crypto objects spec, rules 338 and 343): a rotation on another
   * device removed it, and it pairs again: the identity moved and the one device the rotation kept carries none of this device's keys.
   * Read from the chain this device verified, never from a server's word.
   */
  lockedOut?(): boolean;
  /**
   * Whether the chain moved to another identity and its last head lists this device's own keys, under a new id: this device's own rotation
   * (crypto objects spec, rule 336). Such a device is neither removed nor locked out, whatever it still keeps of that rotation.
   */
  keptByRotation?(): boolean;
  /** Signs the removal of `device`, after the person's presence check, which shows `prompt`; nothing is sent. A web entry's goes with the rotation (crypto objects rule 257). */
  signRemoval(device: Uint8Array, prompt: string, line?: OnLine): Promise<SignedRemoval>;
  /** The core's check of a served line against this device's own chain (crypto objects spec, rule 358). */
  checkLine?(statements: readonly Uint8Array[]): LineChecked;
  /** Whether `head`, signed after this device's last, changes the trusted set or rotates: a head the account's line must state (rule 357). */
  movesLine?(head: Uint8Array): boolean;
  /**
   * Why removing `device` here can't be done, when it would move a line no statement can be signed on: `use_phone` at a place that
   * signs none, or the code of a line that wasn't taken. Said before the person is asked for anything. Undefined otherwise.
   */
  strands?(device: Uint8Array, line: OnLine): string | undefined;
  /**
   * The web entries `head` lists and the epochs it adds to the head before it, read from the head as this device's chain holds it
   * (crypto objects rules 256 and 257); undefined when `head` is not one of this device's chain's.
   */
  webView?(head: Uint8Array): WebView | undefined;
  /**
   * A scope wrap (crypto objects rule 256) of `scope`'s epoch `epoch` for the web entry `web` of this device's chain's last head, sealed by
   * the core to the recipient that head lists; undefined when the core refuses it.
   */
  sealScopeWrap?(web: Uint8Array, scope: string, epoch: number): Uint8Array | undefined;
  /** The device the chain's last head names as the computer that hosts the Sylo, or null for a Sylo in the cloud (crypto objects spec, rule 265). */
  home?(): Uint8Array | null;
  /**
   * Signs the head that brings the Sylo back to the cloud without its computer (client protocol, rule 997), after the person's presence check,
   * which shows `prompt`; nothing is sent.
   */
  signDrop?(prompt: string): Promise<SignedRemoval>;
  /** Drops the web entries past their `until` in a head of their own, before the head a removal signs (crypto objects spec, rules 251 and 257); true when none lapsed or it went. */
  dropLapsed?(routes: LapseRoutes): Promise<boolean>;
  /** A request proof with the background key, for the writes that take one (backend API spec, rule 85). */
  requestProof(request: ProvenRequest): Uint8Array;
  /** `plaintext` sealed authenticated to `scope`'s current epoch with `ctx`, as a record version is written; undefined when the core refuses. */
  sealRecord(scope: string, ctx: RecordContext, plaintext: Uint8Array): Uint8Array | undefined;
  /** A record of `scope` opened requiring authentication, with the context of the address and version asked for; undefined when it doesn't open. */
  openRecord(scope: string, ctx: RecordContext, envelope: Uint8Array): Uint8Array | undefined;
  /** `value` as canonical CBOR, from the crypto core; undefined when it isn't a value of the profile. */
  encodeValue(value: TapeValue): Uint8Array | undefined;
  /** One canonical CBOR value of at most `limit` bytes, from the crypto core; undefined when it isn't one. */
  decodeValue(data: Uint8Array, limit: number): TapeValue | undefined;
}
