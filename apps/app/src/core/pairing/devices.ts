// What the pairing core needs of a device (crypto objects spec, rules 105 to 113): the joining phone's part and the approving phone's, each in
// its own instance of the crypto core, which makes every share, box, statement and head. The core moves bytes between them and the backend;
// core/device/app-device.ts implements both on this device's keys, and the tests stand in for neither: they run the real core.
import type { ChainSummary, OpenedOffer, Pairing, PairingKind, PairingTerms, Result, TapeMap } from "@sylo/crypto";
import type { JoiningDevice } from "../device/app-device.ts";
import type { PresenceCheck } from "../device/keyholder.ts";
import type { DevicesRoutes } from "../devices/backend.ts";
import type { DevicesDevice } from "../devices/device.ts";
import type { PendingRecord } from "../devices/pending-records.ts";
import type { LineChecked, OnLine } from "../people/own-line.ts";
import type { ProvenRequest } from "./backend.ts";

/** A pairing this side made and shows the code of: its id and the code's secret, made in the core, and this side's share. */
export interface MadePairing {
  readonly pairing: Pairing;
  readonly id: Uint8Array;
  readonly secret: string;
  readonly share: Uint8Array;
}

/** A pairing this side joined by its code: the other side's terms and the code's secret went in, this side's share came out. */
export interface JoinedTerms {
  readonly pairing: Pairing;
  readonly share: Uint8Array;
}

/**
 * The new phone's part, for one pairing screen's life: one instance of the core, the pairings made or joined in it, and the keys made for an
 * offer, which are the phone's hardware keys as enrolment makes them (a dev device's on the web build).
 */
export interface JoinerDevice {
  create(exp: number): MadePairing;
  join(terms: PairingTerms & { readonly secret: string }): JoinedTerms;
  /** The offer (rule 109): this device's label and its new keys, made now; the entry its head must list. */
  offer(pairing: Pairing, label: string): Promise<Result<{ readonly box: Uint8Array; readonly entry: TapeMap }>>;
  /** Whether `head`, as the backend serves it, lists the device `id`: how the transfer's head is told apart from those before it. */
  lists(head: Uint8Array, id: Uint8Array): boolean;
  /** Opens the transfer (rule 112) with the account's chain up to the head before the transfer's. Nothing is kept or used yet. */
  open(pairing: Pairing, box: Uint8Array, heads: readonly Uint8Array[]): Result<OpenedTransfer>;
  /** Drops what wasn't kept: the instance's pairings and any keys made for an offer that didn't join. */
  drop(): void;
}

/** A transfer opened: the head it pins this device to, and the device, bound only to that head's bytes as the backend stored them. */
export interface OpenedTransfer {
  /** The account, and the seq and id of the transfer's head: this device's pin, which came through the box. */
  readonly summary: ChainSummary;
  /** The transfer's head as the box carried it: what this device stores with the backend as it claims (backend API spec, rule 133). */
  readonly head: Uint8Array;
  /** The joined device, once `head` is the transfer's head (`wrong_head` otherwise): kept nowhere until its `keep()`. */
  bind(head: Uint8Array): Result<{ readonly joining: JoiningDevice }>;
  drop(): void;
}

/** A device approved (rule 111): the head adding it, carrying the presence key's statement, and the transfer sealed for it. */
export type ApprovedDevice =
  | {
      readonly ok: true;
      readonly head: Uint8Array;
      readonly transfer: Uint8Array;
      readonly device: Uint8Array;
      /**
       * On an account that has a line, when the head changes the trusted set: its `set` statement, which the approving phone sends to the
       * backend with the head in the one request (crypto objects spec, rule 357). The new device then finds the head stored.
       */
      readonly line?: Uint8Array;
    }
  | { readonly ok: false; readonly code: string };

/** How long a web login lasts, as the person picks it (crypto objects spec, rule 116): a shared computer's 12 hours, or their own's 30 days. */
export type WebLength = "shared" | "mine";

/** Each length's `exp` after `nbf`, in milliseconds (rule 116). */
export const WEB_LOGIN_MS: Readonly<Record<WebLength, number>> = Object.freeze({ shared: 43_200_000, mine: 2_592_000_000 });

/**
 * A web login approved (rule 111): the grant and its id, which names the login's sealed record (backend API spec, rule 138), its deposit for
 * the key-release Worker, and the transfer sealing the grant for the browser. While the Sylo lives on a computer there is no deposit: that
 * computer's keeper releases the grant's keys (backend API spec, rule 163).
 */
export type ApprovedBrowser =
  | { readonly ok: true; readonly grant: Uint8Array; readonly id: Uint8Array; readonly deposit: Uint8Array | undefined; readonly transfer: Uint8Array }
  | { readonly ok: false; readonly code: string };

/**
 * How long the Chrome extension's grant lasts (crypto objects spec, rules 200 and 264): 180 days from the approving device's clock, well inside the 3650
 * days a hands grant that carries `!lasting` may name (which grants made earlier still hold). A Chrome whose grant ran out pairs again by itself.
 */
export const HANDS_LOGIN_MS = 15_552_000_000;
/** What an extension of an older version is signed for, which refuses a longer grant and pairs again at once: the week it always had (rule 69). */
export const HANDS_WEEK_MS = 604_800_000;

/** A `hands` grant approved (rule 116): the grant and its id, and the transfer sealing the grant and the account's head for the extension. It opens no data, so there is no deposit. */
export type ApprovedHands =
  | { readonly ok: true; readonly grant: Uint8Array; readonly id: Uint8Array; readonly transfer: Uint8Array }
  | { readonly ok: false; readonly code: string };

/** The approving phone's part: the device signed in, in its own instance of the core, against its own chain. */
export interface ApproverDevice {
  create(kind: PairingKind, exp: number): MadePairing;
  join(terms: PairingTerms & { readonly secret: string }): JoinedTerms;
  /** Opens the joiner's offer against this device's chain (rule 110): what the person is shown before they approve. */
  openOffer(pairing: Pairing, box: Uint8Array): Result<OpenedOffer>;
  /** One presence check, which shows `prompt`, for the approval's one presence signature. Ended by the approval as soon as it is made or isn't. */
  check(prompt: string): PresenceCheck;
  /**
   * After the person's presence check: the change statement adding `entry`, the head carrying it, and the transfer sealed with the account's
   * root key inside the core. Not signed when the person dismisses the check (`cancelled`) or has none set up (`unavailable`), nor by a
   * phone whose keys are still moving (`keys_moving`).
   */
  approveDevice(pairing: Pairing, entry: TapeMap, check: PresenceCheck, line?: OnLine): Promise<ApprovedDevice>;
  /** The core's check of a served line against this device's own chain (crypto objects spec, rule 358). */
  checkLine?(statements: readonly Uint8Array[]): LineChecked;
  /** This device's account. */
  account?(): Uint8Array;
  /**
   * As `approveDevice`, for a web entry (crypto objects spec, rules 111 and 255): the same statement and head, and a transfer that carries the
   * secrets of the scopes the join asked for, derived in the core from the account's root key, and never the root key itself.
   */
  approveWebDevice(pairing: Pairing, entry: TapeMap, check: PresenceCheck, line?: OnLine): Promise<ApprovedDevice>;
  /** How many web entries the last head of this device's chain lists (crypto objects rule 246 allows 4): what says one more can't be added. */
  webEntries(): number;
  /**
   * The grant naming the browser's session key `browser` for `length` (rule 116), signed with the background key so no check of the person is asked
   * (crypto objects rule 32), its deposit sealed to the key-release Worker's recipient this build carries, and the transfer sealing the grant. No
   * deposit while this device's chain says the Sylo lives on a computer. Not signed with no recipient in this build where one is needed
   * (`no_key_set`), nor by a phone whose keys are still moving (`keys_moving`).
   */
  approveBrowser(pairing: Pairing, browser: Uint8Array, length: WebLength): Promise<ApprovedBrowser>;
  /**
   * The `hands` grant, signed with the background key so no check of the person is asked (crypto objects rule 32): naming the extension's session key `browser` and the name the person gave its computer,
   * for `HANDS_LOGIN_MS` from now (carrying `!lasting`, rule 264) when the extension's offer said it accepts a grant that lasts (`lasting`), else for
   * `HANDS_WEEK_MS` with no `!lasting`, and the transfer sealing the grant with the account's current head. It holds no data scope, so nothing is deposited.
   */
  approveHands(pairing: Pairing, browser: Uint8Array, label: string, lasting: boolean): Promise<ApprovedHands>;
  /** Appends a grant's `intent` entry to the Unlock Log (backend API spec, rules 76 and 135), as for a routine: a record, never a gate. */
  logIntent(intent: Uint8Array): Promise<void>;
  /** Takes the account's chain as the backend serves it, when it keeps this device's pin: the head the new device stored among it. */
  adoptChain(heads: readonly Uint8Array[]): Promise<boolean>;
  /** This device as the device list writes through it: the sealed record naming a device it added (rule 138). */
  listing(): DevicesDevice;
  /** Keeps a record that didn't go, to be written at the device list's next look (a web device's `scopes` are in it alone). */
  keepRecord(record: PendingRecord): Promise<void>;
  /**
   * Notes the wraps `head`'s epochs owe a web entry it adds, and puts the ones due (crypto objects rule 256): so a browser just approved opens its vault at once, without
   * waiting for the device list's next look. Whether none is left owed; what stays owed is put at that look.
   */
  owePaysWraps?(head: Uint8Array, routes: DevicesRoutes): Promise<boolean>;
  /** Whether this device seals talk wraps for a browser (a full device's native core of change `web-talk`): only then does the sheet offer it chats. */
  readonly wrapsTalk?: boolean;
  /** A request proof with the background key, for the routes that take one. */
  requestProof(request: ProvenRequest): Uint8Array;
}

/** This device's pairing seams (core/device/this-device.ts): the new device's part, keeping what it joined, and the approver's. */
export interface PairingDevices {
  /** What a joined device registers as (backend API spec, rule 24). */
  readonly platform: string;
  /** A new device's part for one pairing screen, or undefined where the crypto core can't run here. */
  joiner(): Promise<JoinerDevice | undefined>;
  /** Keeps a device that joined as this device from now on, the one before set aside, as a device that joined with the words is. */
  joined(joining: JoiningDevice): Promise<void>;
  /** This device approving, when it is the account the person's session names; undefined otherwise. */
  approver(backendToken: () => Promise<string>): Promise<ApproverDevice | undefined>;
  /**
   * Where this build has chats: posts a talk wrap of every talk record of the account for the web device `browser`, with the session's backend token
   * (core/people/talk-wraps.ts `postTalkWraps`). Left out, no browser is given chats.
   */
  talkWraps?(
    backendToken: () => Promise<string>,
  ): (browser: Uint8Array) => Promise<{ readonly ok: true; readonly count: number } | { readonly ok: false; readonly code: string }>;
}
