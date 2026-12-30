// The app as a device: the crypto core (WebAssembly in the page, native code on phones) with this device's keys. On phones the keys are the
// platform's (the Secure Enclave, StrongBox or the TEE, through modules/sylo-keys) and what the device keeps between launches (the account's
// root key, its id, its keys' public halves) is sealed to the phone's vault key, stored on the phone only; the heads of its account's chain it
// knows are kept in the device's store. The web build's device is the core's dev device, its file in the page's storage, which production
// refuses. Every signature and seal is the core's or the phone's hardware's: this module picks what to sign and moves bytes and handles.

import { plural, t } from "@lingui/core/macro";
import { permissionsTool } from "@sylo/connectors/entry";
import { PERMISSIONS_ACTION_VERSION, permissionsActionFields } from "@sylo/connectors/permissions";
import type {
  BundleChain,
  CallCaps,
  CardCode,
  RotationMade as CoreRotation,
  DevDevice,
  DeviceMarker,
  DeviceSigned,
  Environment,
  KeyRole,
  LineActBegun,
  LogHead,
  Pairing,
  PersonChecked,
  Pinned,
  PlatformDevice,
  PlatformKey,
  ProvenActivation,
  Result,
  Rotation,
  SyloCrypto,
  TalkCard,
  TalkMade,
  TapeMap,
} from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ListedRoutine, Schedule, SessionFrame } from "@sylo/protocol/client/frames";
import { MAX_MAILBOX_ITEM_BYTES, type MailboxPutFrame } from "@sylo/protocol/client/home";
import type { PeersReason } from "@sylo/protocol/client/requests";
import { type RoutineAllowance, routineAllowanceSchema } from "@sylo/protocol/client/routine-allow";
import type { SessionSigner } from "@sylo/protocol/client/session";
import { drawId } from "@sylo/protocol/ids";
import type { KeySet } from "@sylo/protocol/keyrelease/binding";
import { HandsRegistry } from "../browser/hands-registry.ts";
import type { SealedViewDevice } from "../browser/sealed.ts";
import { sealedViewDevice } from "../browser/sealed-device.ts";
import { CACHE_SCOPE, CHATS_SCOPE, cacheContext } from "../cache/device-sealer.ts";
import { type CallSigned, type CallsDevice, ENVELOPE_MS } from "../calls/device.ts";
import { type BlobRead, partBlobContext, RECORDING_SCOPE } from "../calls/recording.ts";
import { type AccountLabel, type AccountLabels, type ApprovalDevice, type ApprovalSigned, type ApprovalWords, approvalWords } from "../chat/approval.ts";
import type { PermissionsAsk, PermissionsSigned, PreapprovalAsk, PreapprovalSigned, RenewalAsk, RenewalSigned } from "../connect/accounts.ts";
import { devicesRoutes } from "../devices/backend.ts";
import type { DevicesDevice, LapseRoutes, ListedEntry, SignedRemoval, WebView } from "../devices/device.ts";
import { oweWraps, payWraps } from "../devices/lapsed-wraps.ts";
import { keepRecord } from "../devices/pending-records.ts";
import { readRecords, recordId, writeRecord } from "../devices/records.ts";
import { removeDevice, resumeRemoval } from "../devices/removal.ts";
import type { HeadsRead, HomeDevice, VerifiedHomeTicket } from "../home/device.ts";
import {
  type ApprovedBrowser,
  type ApprovedDevice,
  type ApprovedHands,
  type ApproverDevice,
  HANDS_LOGIN_MS,
  HANDS_WEEK_MS,
  type JoinerDevice,
  type OpenedTransfer,
  WEB_LOGIN_MS,
  type WebLength,
} from "../pairing/devices.ts";
import type { PinPlace } from "../people/furthest-pins.ts";
import type { LinksDevice } from "../people/link-context.ts";
import { isOnLine, type LineChecked, type LineSigner, type OnLine, USE_PHONE } from "../people/own-line.ts";
import { GROUPS_CORE, PEERS_CORE, TALK_CORE, WEB_TALK_CORE } from "../people/peers-core.ts";
import type { PinChecked, PinSigned, PinsDevice, SignPinInput } from "../people/pin-keeper.ts";
import type { EpochStand, TalkDevice, TalkMadeHere } from "../people/talk-keys.ts";
import type { TalkWrapDevice } from "../people/talk-wraps.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import { randomBytes } from "../platform/random.ts";
import { type BackendTarget, BackendUnreachable, fetchChain, postHead, registerDevice } from "../recovery/backend.ts";
import type { PendingRotation, RotatingDevice, RotationMade, RotationPlan, RotationSigners } from "../rotation/device.ts";
import { isLookShaped } from "../routines/look.ts";
import { ConnectionProofs, type ProofChecked } from "../server/connection.ts";
import { boundCore, type ServerCore } from "../server/core.ts";
import { coreLogReader, type LogReader } from "../unlock-log/core-reader.ts";
import type { CardKeys, HeldCode, PurchaseSigned } from "../vault/card-keys.ts";
import type { Answer, BiometricCheck, PresenceClass, VaultKeys } from "../vault/keys.ts";
import { keptBorneOut } from "./borne-out.ts";
import { CancelKeeper } from "./cancel-keeper.ts";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes crypto.native.ts on phones and crypto.ts on the web.
import { openCrypto } from "./crypto";
import type { DevicePlatform, EnrollingDevice } from "./enroll.ts";
import { type KeyLevel, LOCKED_ANSWER, type PlatformKeys } from "./key-store.ts";
import { devKeyholder, type Keyholder, keyAlias, type Naming, type PresenceCheck, platformKeyholder } from "./keyholder.ts";
import type { OpenCrypto } from "./open-crypto.ts";
import { APP_FRONT, PeersReleases, readPeersTimes } from "./peers-release.ts";
import type { PhoneChats } from "./phone-chats.ts";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes platform-keys.native.ts on phones and platform-keys.ts on the web.
import { platformKeys } from "./platform-keys";
import type { RemoteGrantDevice } from "./remote-grant.ts";
import {
  againName,
  copyRecord,
  dropCopy,
  dropForDeletedAccount,
  dropForLeftServer,
  dropSuperseded,
  hasRecord,
  type KeptAt,
  keepMade,
  keepsNext,
  keptStake,
  markStored,
  mendVault,
  readKept,
  rewriteVault,
  settleStored,
  vaultName,
} from "./rotation-keep.ts";
import { DEVICE_KEY, shelve } from "./shelf.ts";
import type { RotationStake } from "./this-device.ts";
import type { LoggingDevice } from "./unlock-log.ts";
import { noteChainRefusal } from "./update-required.ts";

/** The scopes session intents name (crypto objects spec, rule 68). */
const SESSION_SCOPES = ["conversation", "core"] as const;
/** An item id that names nothing, for the call that finds whether the core can adopt a pod copy. */
const PROBE_ITEM = "AAAAAAAAAAAAAAAAAAAAAA";
/**
 * The scopes every account lists an epoch of, in scope order (crypto objects spec, rule 44): the session's, `connectors` for tokens, `files` for
 * the person's Files, `profile` for the browser's site logins, `vault` for the person's logins and `workspace` for the backups of the home folder
 * of your Sylo's box. A new account's genesis lists them, and with `vault` the core puts the
 * vault's security version in it (rule 119); a device adds those an account made before lacks (`missingScopes`), the vault apart.
 */
const GENESIS_SCOPES = ["connectors", "conversation", "core", "files", "profile", "vault", "workspace"] as const;
/**
 * The scopes this device signs a sub-intent for without asking the person, its policy (crypto objects spec, rule 32; client protocol, rule
 * 103): `connectors` for a command using a connected account, `files` for a file a task keeps, `profile` for a browser task's logins,
 * `workspace` for restoring the box's home folder, whose one backup's key your Sylo then wraps to the box (crypto objects spec, rule 235), and `logins` for
 * the pod copies of "On its own" logins while this device is connected (rule 68; the chat asks for it only while its Vault holds one, `ChatStore.holdLoginsLease`). Never `vault`.
 * A phone whose native core predates `workspace` refuses to sign one, so it signs nothing and another device may answer.
 */
const SILENT_SCOPES: readonly string[] = ["connectors", "files", "logins", "profile", "workspace"];
/** A session's lifetime, the longest rule 69 allows; your Sylo asks for another before it ends. */
const SESSION_MS = 3_600_000;
/** The scope whose keys another person seals to (crypto objects spec, rule 344): only a sub-intent names it, never a session. */
const PEERS_SCOPE = "peers";
/** How long a sub-intent that names `peers` lasts: your Sylo keeps that secret a minute at most (the people spec, rule 43). */
const PEERS_SUB_MS = 60_000;
/** The reads a session's root may spend at the backend (backend API spec, rule 28). */
const SESSION_READS = 10_000;
/** A one-turn intent's window, its longest (crypto objects spec, rule 277): a message left at 23:00 is answered when the computer wakes at 07:00. */
const ONE_TURN_MS = 43_200_000;
/** A one-turn intent's read budget: the least there is, since the computer reads its own store and spends none (the home spec, rule 37). */
const ONE_TURN_READS = 1;
/** The largest one-turn intent and sealed keys a `mailbox_put` carries (client protocol, rule 953). */
const MAX_MAILBOX_INTENT_BYTES = 4096;
const MAX_MAILBOX_KEYS_BYTES = 8192;
/** The reads a sub-intent may spend: your Sylo reads the person's connections, or their browser's logins, under it. */
const SUB_INTENT_READS = 1000;
/** How far before its head an added epoch is current, so a Sylo whose clock is behind this device's can seal to it at once. */
const EPOCH_LEAD_MS = 120_000;
/** The longest an approval may last, `exp` after `nbf` (crypto objects spec, rule 77). */
const APPROVAL_MS = 86_400_000;
/** How long a raise of a connection's permissions may wait to be sent once signed: it names one change of one version. */
const PERMISSIONS_APPROVAL_MS = 600_000;
/** The longest a routine intent lasts, `exp` after `nbf` (crypto objects spec, rule 69): what this device signs. */
const ROUTINE_MS = 400 * 86_400_000;
const DAY_MS = 86_400_000;
/** The release budget's cap, and the read budget's (crypto objects spec, rule 67). */
const MAX_RELEASES = 100_000;
const MAX_READS = 1_000_000;
/** Reads a routine may make for each release (the key release spec, rule 16, provisional). */
const READS_PER_RELEASE = 200;
/** The random tag a platform device's keys and vault are named by, so a new device's never replace those of the one before it. */
const TAG_BYTES = 9;
/** What a presence key's check says on the phone's sheet. */
const routinePrompt = (): string => t`Confirm it's you to let your Sylo run this routine`;
/** The longest a task key lasts, `exp` after `nbf` (crypto objects spec, rule 69), in days. */
const TASK_MAX_DAYS = 31;
/** Releases a task key may make (the key release spec, rule 69). */
const TASK_RELEASES = 1000;
/** The scopes a task key may name (the key release spec, rule 70): never files, workspace, vault or a routine's. `logins` is the pod copies of "On its own" logins, asked of a browser task. */
const TASK_SCOPES: ReadonlySet<string> = new Set(["core", "conversation", "connectors", "logins", "profile"]);
/** The longest a task's title runs on the phone's sheet. */
const TASK_TITLE_CHARS = 60;
/** What a presence key's check says for the Transcendence envelope. */
const envelopePrompt = (): string => t`Confirm it's you to let your Sylo place calls without asking`;
/** What a presence key's check says for the Remote grant that turns Remote on. */
const remoteGrantPrompt = (): string => t`Confirm it's you to let your Sylo reach your computers`;
/** Another device's head landing between a move's fetch and its post: fetched again and signed on top of it, this many times at most. */
/** How many times a lapse head is tried while other devices' heads keep landing first. */
const LAPSE_ATTEMPTS = 3;
const MOVE_ATTEMPTS = 3;
/** How long a Mac's old device waits for the Chrome links it signed before it is removed anyway: a link ends with its signer (crypto objects spec, rule 200). */
const RETIRE_WAIT_MS = 7 * 86_400_000;
/** Where the person asks for their account's deletion, which the deletion's proof is for (backend API spec, rule 118). */
const DELETION_TARGET = "/v1/deletion";
/** What the biometric check's request proof names: a target no backend route serves, so the proof is good for nothing but the check. */
const BIOMETRIC_CHECK_TARGET = "/check/biometric";

/** The scopes a web login's grant names, of those the last head lists (crypto objects spec, rule 116): never `vault` or a routine's. */
const WEB_SCOPES: ReadonlySet<string> = new Set(["connectors", "conversation", "core", "files"]);

/** The scopes a web device may hold (crypto objects spec, rule 253): the six, `vault` among them. A head dropping a web entry adds an epoch of each it lists (rule 257). */
const WEB_HOLDABLE: readonly string[] = ["connectors", "conversation", "core", "files", "profile", "vault"];

/** Every presence signature but Locked's reads a check that was shown and not passed, or a key that stopped opening, as the check not given: only Locked's statements carry the reason on (spec 2.3.9). */
function unasked<R extends string>(reason: R): Exclude<R, "failed" | "invalidated"> | "unavailable" {
  return reason === "failed" || reason === "invalidated" ? "unavailable" : (reason as Exclude<R, "failed" | "invalidated">);
}

/** Why a device can't sign for Locked (spec 2.3.9): its keys are moving, the platform has no check, its keys are not in secure hardware, ask nobody, or stopped opening. */
export type LockWhy = "keys_moving" | "no_lock" | "no_hardware" | "asks_nobody" | "invalidated";

/** Whether this device can sign for Locked now, or the one reason it can't. */
export type LockSigner = { readonly ok: true } | { readonly ok: false; readonly why: LockWhy };

/** What a Locked statement names (crypto objects spec, rule 305), for `AppDevice.signLock`. */
export type LockStatementAsk = {
  readonly lock: Uint8Array;
  readonly kid: Uint8Array;
  readonly nbf: number;
  readonly exp: number;
} & (
  | { readonly kind: "open"; readonly items: readonly string[]; readonly work: string; readonly activation: Uint8Array }
  | { readonly kind: "put"; readonly items: readonly string[] }
  | { readonly kind: "set" | "remove"; readonly seq: number; readonly generation: number; readonly request?: Uint8Array }
);

/** What approving a web login needs besides this device: the key-release Worker's recipient its deposit is sealed to, and the Unlock Log. */
export interface WebApproval {
  /** The recipient this build carries (key release spec, rule 5), or undefined where it carries none: no web login is approved then. */
  readonly recipient: Uint8Array | undefined;
  /** Appends the `intent` entry for a grant this device signed (backend API spec, rule 76). */
  readonly log: (intent: Uint8Array) => Promise<void>;
}

/** A routine intent or renewal this device signed: its bytes, its id and its routine. */
export interface SignedRoutine {
  readonly routine: string;
  readonly intent: Uint8Array;
  readonly id: Uint8Array;
}

/** What a routine card asks a device to sign (client protocol, rule 111). */
export interface RoutineAsk {
  readonly schedule: Schedule;
  readonly scopes: readonly string[];
  /** The routine a change is for; absent for a new routine, whose id this device makes. */
  readonly routine?: string;
  /** The routine's allowances object in base64url, as the card carries it (client protocol, rule 793): the intent names its id. */
  readonly allow?: string;
  /**
   * A routine that can only look (client protocol, rule 988): signed with the background key and no check of the person, with the critical extension `!look`
   * that says so (crypto objects spec, rules 32 and 67). This device and the core both refuse it for any scope past the four, and for allowances or skills.
   */
  readonly look?: true;
}

/** What a `task_key` request asks a device to sign (client protocol, rule 1022): the task's id, the scopes it named and the most days. */
export interface TaskAsk {
  /** The task's id, 22 characters, as the request carries it: this device never draws its own. */
  readonly task: string;
  readonly scopes: readonly string[];
  readonly days: number;
  /** The run's title when this device has it, so the check names the task. */
  readonly title?: string;
}

/**
 * A signed routine, or why this device signs none: the crypto core's code, or `cancelled` (the person dismissed the check, and nothing was
 * signed) or `unavailable` (no biometrics or passcode set up on this device).
 */
export type RoutineSigned = ({ readonly ok: true } & SignedRoutine) | { readonly ok: false; readonly code: string };

/** A device's signer for the chat: its sessions, the approvals of the approval cards it can read, and how it reaches a Sylo on a computer. */
export interface DeviceSigner extends SessionSigner {
  readonly approvals?: ApprovalDevice;
  readonly home?: HomeDevice;
  /** The proofs of a connection a pinned install opens to its server (client protocol, rules 1168 and 1169), on this device's core. */
  readonly connection?: DeviceConnection;
  /** What this device's releases of the `peers` secret rest on (the people spec, rule 67). */
  readonly peers?: PeersMoments;
}

/** What the person did on this very device, which its releases of the `peers` secret rest on, and when a wait for one is over (the people spec, rule 67). */
export interface PeersMoments {
  /** The person wrote a message or tapped a card's button here. */
  acted(): void;
  /** The app came to the front, or left it. */
  front(inFront: boolean): void;
  /** When a release for `reason` may next be made with nothing more from the person, or undefined with no wait running. */
  dueAt(reason: PeersReason): number | undefined;
}

/**
 * One proven connection at a time, on the device's own crypto instance (crypto objects spec, rules 364 and 369): the sessions and sub-intents the device signs
 * while one is open are sealed to, and name, the activation its proofs proved last, never an activation's bytes.
 */
export interface DeviceConnection {
  /** A new connection's nonce for its `hello`, the one before dropped; undefined where the core gives none (an instance with no server). */
  opened(origin: string): string | undefined;
  /** The core's check of a `welcome`'s or a `rekey`'s proof on the connection open now; `no_connection` where none is. */
  check(activationKey: string, proof: string): ProofChecked;
  closed(): void;
}

/** A session this device signed: the frame for your Sylo, and the intent's bytes for the Unlock Log. */
export interface SignedSession {
  readonly frame: SessionFrame;
  readonly intent: Uint8Array;
}

/** Thrown when the crypto core refuses this device's own objects, or the phone can't make or open its keys; `code` says which, content-free. */
export class DeviceUnavailable extends Error {
  override readonly name = "DeviceUnavailable";
  readonly code: string | undefined;

  constructor(message: string, options: ErrorOptions & { readonly code?: string } = {}) {
    super(message, options);
    this.code = options.code;
  }
}

/**
 * How moving a phone's dev device to the platform's keys went: the device it moved to, or the step that failed as a content-free code
 * (`no_check` when the phone has neither biometrics nor a passcode set up, `keys:…`, `post:…`, `chain:…`, `network`, `keep:…` and others).
 */
export type Moved = { readonly ok: true; readonly device: AppDevice } | { readonly ok: false; readonly failure: string };

/** Where this device's keys are and what an approval asks for, as a tester reads it without a debugger. */
export interface Custody {
  /** The platform's keys and where it made the weakest of them (unknown for a device kept before that was), or a dev device's software keys. */
  readonly keys: { readonly kind: "platform"; readonly level: KeyLevel | undefined } | { readonly kind: "dev" };
  /** The presence key an approval asks with now, or `none` for a dev device, whose software key asks nobody. */
  readonly approvals: KeyRole | "none";
  /** Whether this is a phone's dev device still to move to the platform's keys. */
  readonly movable: boolean;
  /** Why its last move failed, a content-free code; absent before a try. */
  readonly moveFailure?: string;
}

/** What joining an account with the recovery words starts from (backend API spec, rule 98): the account's chain, and the wrap and words. */
export interface JoinInput {
  /** Every head of the account the backend serves, from its genesis. */
  readonly heads: readonly Uint8Array[];
  /** The words, as the crypto objects spec's rule 30 reads them: 24, lower case, joined by single spaces. */
  readonly words: string;
  readonly wrap: Uint8Array;
  /**
   * Whether the joining head carries the words' trust statement where the chain commits a recovery key (crypto objects spec, rule 334),
   * which makes this device a trusted signer of a rotation: only in a build that offers one. Left out, the head is plain, as before.
   */
  readonly trust?: boolean;
  /**
   * The account's served line, when the build reads one (`RELEASE.peers`): a join the words sign for is then made with its `set`
   * statement (crypto objects spec, rule 357). The core checks it against the chain before anything is signed.
   */
  readonly line?: OnLine;
}

/** A head made with the line statement that states it (crypto objects spec, rule 357), or a head the line needn't state, alone. */
type Lined = { readonly ok: true; readonly head: Uint8Array; readonly line?: Uint8Array } | { readonly ok: false; readonly code: string };

/** A device joining an account: made in memory with the account's root key, and kept only once its head is stored. */
export interface JoiningDevice {
  /** The `set` statement that goes to the backend with `head` in the one request, when the head moves the account's line (rule 357). */
  readonly line?: Uint8Array;
  readonly id: Uint8Array;
  /** The head adding it to the account's devices, which the backend must store before the device is kept. */
  readonly head: Uint8Array;
  /** The head dropping the web entries that lapsed, which `head` follows: stored first. Absent when none lapsed. */
  readonly lead?: Uint8Array;
  account(): Uint8Array;
  requestProof(request: { readonly method: string; readonly target: string; readonly body: Uint8Array; readonly account: Uint8Array }): Uint8Array;
  /** The version its crypto core says, which its registration reports (backend API spec, rule 24); undefined for a core that says none. */
  readonly coreVersion?: number | undefined;
  /** Keeps it in the device's store as this device from now on; refused (`slot_taken`) while another device is kept as the current one. */
  keep(): Promise<AppDevice>;
  /** Drops its keys from memory, keeping nothing. */
  drop(): void;
}

/** A head this device signed adding epochs, and how to keep it once the backend stored it. */
export interface AddedHead {
  readonly head: Uint8Array;
  keep(): Promise<void>;
}

/** Why a join was refused: the crypto core's code (rule 30's for the words, rule 90's for the wrap, rule 65's for the chain). */
export type JoinRefusal = { readonly ok: false; readonly code: string };

/**
 * Where this device keeps itself: a dev device's file, or the tag a platform device's keys and vault are named by. A phone's core never gives
 * out a dev device's file (`dev.export` is refused there), so a dev device keeps the bytes it was kept with, to keep again with newer heads.
 */
type Kept =
  | { readonly kind: "dev"; readonly device: DevDevice; readonly file: Uint8Array }
  | { readonly kind: "platform"; readonly tag: string; readonly keys: PlatformKeys; readonly level?: KeyLevel | undefined };

/** How a device opens: the clock, the core's instance, and the phone's keys (`null` for none, as on the web; left out, the platform's). */
export interface OpenOptions {
  readonly now?: () => number;
  readonly crypto?: OpenCrypto;
  readonly keys?: PlatformKeys | null | undefined;
  /** Where the device is kept: the current device's slot when left out, or another this phone keeps (shelf.ts). */
  readonly slot?: string;
  /** Told why the device kept in the slot didn't open, a content-free code, once it was set aside for a new one (`gone:vault`, `unread`). */
  readonly onSetAside?: (reason: string) => void;
  /**
   * Told once a new device was made and kept: its id and how long making it took (its keys, its genesis, keeping it), for the onboarding's
   * Keys step to say (making.ts). Only told: it is called after the device is made and kept, what it throws is dropped, and nothing it
   * returns is read, so it changes nothing about how or when a device is made or what is kept.
   */
  readonly onMade?: (made: { readonly id: Uint8Array; readonly ms: number }) => void;
}

/** Where a device is kept, and its clock. */
interface Home {
  readonly store: DeviceStore;
  readonly slot: string;
  readonly clock: () => number;
}

/** A kept device that didn't open now, and why, content-free. */
interface Unopened {
  readonly unopened: string;
}

export class AppDevice implements EnrollingDevice, LoggingDevice {
  readonly #crypto: SyloCrypto;
  /** The codes held in the core for a purchase, behind the handle the card store holds (crypto objects spec, rule 161). */
  readonly #cardCodes = new WeakMap<HeldCode, CardCode>();
  readonly #holder: Keyholder;
  #kept: Kept;
  readonly #store: DeviceStore;
  /** The `hands` grants this device made, which a sealed view takes the extension's key from. */
  readonly #hands: HandsRegistry;
  /** The names the person's Chrome links carry in their sealed records, by grant id (base64url): what a rename changed, which the grant itself cannot. */
  #chromeNames: ReadonlyMap<string, string> = new Map();
  /** The intents this device signed a cancel for: what it checks a key an extension signed against (rule 206). */
  readonly #cancels: CancelKeeper;
  /** The store key this device's record is under now: it moves when the device is set aside or becomes the current one again. */
  #slot: string;
  readonly #now: () => number;
  /** Whether the core has `adoptPodLogin`, once known (`#adoptsPod`). */
  #adoptPodKnown: boolean | undefined;
  /** The phone's keys, for a phone whose device is still a dev device: it moves to them once it can reach the backend. */
  readonly #movesTo: PlatformKeys | undefined;
  /** Why the last move failed, until one works. */
  #moveFailure: string | undefined;
  /** A signature found the presence keys invalidated (the screen lock or biometrics changed): no Locked statement is tried again until the app starts. */
  #lockInvalid: boolean = false;
  /**
   * The keys of a Mac whose device was made under software keys (files) before its app could make the system's: it moves to them once it
   * reaches the backend (`movable`, `move`). Undefined for every other device.
   */
  readonly #hardens: PlatformKeys | undefined;
  /** A move that made this device and has not yet removed the device it replaced (`retire`); undefined when none is under way. */
  #retire: MoveNote | undefined;
  /**
   * The backend session (its `sid`) this device's genesis was sent under, kept in its record so it survives being set aside: an answer lost may still have
   * landed, and only a retry under the same session is the same enrolment. Undefined when it was never sent.
   */
  #sentUnder: string | undefined;
  /** The account's chain as this device knows it, from the heads it kept: opened once, on first use. */
  #chain: BundleChain | undefined;
  #heads: readonly Uint8Array[];
  /**
   * The change of heads under way: each waits for the one before, so a chain adopted is checked against the heads kept by then. Checked before
   * an earlier change's write lands, a chain fetched before a head this device kept would replace that head once its own write lands.
   */
  #keeping: Promise<unknown> = Promise.resolve();
  /** Told each time this device keeps other heads: a connection made where the chain said before goes where it says now (../home). */
  readonly #headsMoved = new Set<() => void>();
  /** This instance completed a rotation: the device kept in its slot is the one opened again, which this instance must never erase. */
  #superseded: boolean = false;
  #phoneChats: PhoneChats | undefined;
  /** Whether the core makes rotations (`#coreRotates`), once asked. */
  #rotates: boolean | undefined;
  /** This device's part in the account's talk keys, once asked for: one object for this instance's life. */
  #talk: TalkDevice | undefined;
  /** The id of the session intent this device signed last: what a sub-intent names as its `parent` (rule 67). */
  #lastSession: Uint8Array | undefined;
  /**
   * The proven connection open now to the pinned server (client protocol, rule 1168): what this device's sessions are sealed to. `unopened` when one was asked
   * for and the core gave no nonce: this device then signs nothing for that connection.
   */
  #connection: ConnectionProofs | "unopened" | undefined;
  /** This run's sealing of the kept record again once the core marked this device (crypto objects spec, rule 369), while it runs or once it ran. */
  #markKept: Promise<void> | undefined;
  /** When this device may sign a sub-intent that names `peers`, for each reason (the people spec, rule 67). */
  readonly #peersReleases = new PeersReleases(APP_FRONT);
  readonly peersMoments: PeersMoments = {
    acted: () => this.#peersReleases.acted(this.#now()),
    front: (inFront) => this.#peersReleases.front(inFront),
    dueAt: (reason) => this.#peersReleases.dueAt(reason, this.#now()),
  };
  /** The read of its times as the device kept them, once asked. */
  #peersRead: Promise<void> | undefined;
  readonly id: Uint8Array;
  readonly identity: Uint8Array;
  /** The account's genesis: this device's own when it started the account, kept so a retry posts the same bytes. */
  readonly genesis: Uint8Array;

  private constructor(crypto: SyloCrypto, holder: Keyholder, kept: Kept, heads: readonly Uint8Array[], home: Home, movesTo?: PlatformKeys) {
    this.#crypto = crypto;
    this.#holder = holder;
    this.#kept = kept;
    this.#store = home.store;
    this.#hands = new HandsRegistry(home.store, `${home.slot}.hands`, home.clock);
    this.#cancels = new CancelKeeper(home.store, home.clock);
    this.#slot = home.slot;
    this.#now = home.clock;
    this.#movesTo = movesTo;
    this.#hardens = hardensTo(kept);
    this.id = holder.id;
    this.identity = holder.identity;
    const [genesis] = heads;
    if (genesis === undefined) {
      throw new DeviceUnavailable("a device with no head of its account");
    }
    this.#heads = heads;
    this.genesis = genesis;
  }

  /**
   * This device: the one kept from before, opened in a new instance of the core, or a new one with its genesis, kept at once, so the sign-in
   * names its identity and a retry posts the same genesis. On a phone a new device's keys are the platform's; a phone that kept a dev
   * device's file opens it as before and moves to the platform's keys once it can reach the backend (`movable`, `move`). A kept device
   * that doesn't open is set aside under its account (shelf.ts), never written over, before a new one is made.
   */
  static async open(store: DeviceStore, environment: Environment, options: OpenOptions = {}): Promise<AppDevice> {
    const home: Home = { store, slot: options.slot ?? DEVICE_KEY, clock: options.now ?? Date.now };
    const crypto = await (options.crypto ?? openCrypto)(environment);
    const keys = options.keys === null ? undefined : (options.keys ?? platformKeys());
    const text = await store.get(home.slot);
    const reopened = await AppDevice.#reopen(crypto, keys, text, home);
    if (reopened instanceof AppDevice) {
      return reopened;
    }
    if (reopened !== undefined && text !== undefined) {
      // Never written over: what didn't open now may later (a key the platform answers for again, a build with its key module), and the
      // record is the only thing that names its keys. A sign-in to its account tries it again.
      // the cache of a rotation it keeps goes with it, written first: the slot it leaves is then free for another device
      await shelve(store, keptAccount(crypto, text), async (aside) => {
        await copyRecord(store, home.slot, aside);
        await store.set(aside, text);
      });
      await store.delete(home.slot);
      options.onSetAside?.(reopened.unopened);
    }
    const started = Date.now();
    const made = keys === undefined ? await AppDevice.#makeDev(crypto, home) : await AppDevice.#makePlatform(crypto, keys, home);
    tellMade(options.onMade, made.id, Date.now() - started);
    return made;
  }

  /**
   * Whether the device kept in `slot` keeps a new root key of a rotation it hasn't seen through, asked without opening it: what stops the
   * erase of a device kept aside that doesn't open now. False where nothing reads as a platform device there.
   */
  static async keepsRotation(store: DeviceStore, slot: string, keys: PlatformKeys | undefined = platformKeys()): Promise<boolean> {
    const saved = parseSaved(await store.get(slot));
    return saved?.kind === "platform" && keys !== undefined && keepsNext(keys, saved.tag);
  }

  /**
   * What the device kept in `slot` puts at stake if leaving anyway erases its kept rotation, read without opening it (rotation-keep.ts
   * `keptStake`): "none" where it keeps none, or isn't a phone's.
   */
  static async rotationStake(store: DeviceStore, slot: string, keys: PlatformKeys | undefined = platformKeys()): Promise<RotationStake> {
    // a store that won't be read throws on, so the caller says the worst ("unknown"), never "none"
    const saved = parseSaved(await store.get(slot));
    if (saved?.kind !== "platform" || keys === undefined) {
      return "none";
    }
    const kept = await keptStake(store, slot, keys, saved.tag).catch(() => "unread" as const);
    if (kept === undefined) {
      return "none";
    }
    if (kept === "unread") {
      return "unknown";
    }
    if (kept.newWords) {
      return "new_words";
    }
    return kept.wrap ? "typed" : "no_wrap";
  }

  /**
   * Leaving a server anyway (session/owner.ts `leaveServerAnyway`): the device kept in `slot` that doesn't open now, erased without opening
   * it, by the tag its record names in the clear. Its keys go first (a kept rotation's new key, the vault, the tag's keys), then the record
   * that names the tag, so a stop between them leaves a record this erases again. A record that doesn't read names no tag: it is erased,
   * and whatever keys it had stay where the platform keeps them, as they do where there is no key module.
   */
  static async forgetUnopened(store: DeviceStore, slot: string, keys: PlatformKeys | undefined = platformKeys()): Promise<void> {
    const saved = parseSaved(await store.get(slot));
    if (saved?.kind === "platform" && keys !== undefined) {
      await dropForLeftServer({ store, slot, keys, tag: saved.tag });
      eraseVault(keys, saved.tag);
      removeKeys(keys, saved.tag);
    }
    await store.delete(slot);
    await clearNote(store, slot);
  }

  /** The device kept in `options.slot` opened again, or undefined when none is kept there or it doesn't open now: nothing is made or moved. */
  static async reopen(store: DeviceStore, environment: Environment, options: OpenOptions = {}): Promise<AppDevice | undefined> {
    const home: Home = { store, slot: options.slot ?? DEVICE_KEY, clock: options.now ?? Date.now };
    const crypto = await (options.crypto ?? openCrypto)(environment);
    const keys = options.keys === null ? undefined : (options.keys ?? platformKeys());
    const reopened = await AppDevice.#reopen(crypto, keys, await store.get(home.slot), home);
    return reopened instanceof AppDevice ? reopened : undefined;
  }

  /**
   * The device kept as `text`, opened again: a phone's from its vault, a dev device from its file. Undefined when nothing is kept; why it
   * doesn't open when it doesn't (a record that doesn't read, a file that won't import, a vault or key the phone doesn't hold now, no key
   * module). A vault the phone holds that fails to open now throws, so a passing failure never sets the device aside.
   */
  static async #reopen(crypto: SyloCrypto, keys: PlatformKeys | undefined, text: string | undefined, home: Home): Promise<AppDevice | Unopened | undefined> {
    if (text === undefined) {
      return undefined;
    }
    const saved = parseSaved(text);
    if (saved === undefined) {
      return { unopened: "unread" };
    }
    if (saved.kind === "platform") {
      if (keys === undefined) {
        return { unopened: "no_key_module" };
      }
      // A rotation whose head the backend holds, stopped before this device took the new root key as its own, goes on from here: the vault
      // opened below is then the new one, and the head is pinned (crypto objects spec, rule 340).
      // A record that doesn't read is not settled now and not a reason to have no device: it and the new key's vault stay as they are,
      // the device opens on the heads it kept, and the device list says so (`pending` throws there).
      const { opened, heads } = await openSettled(crypto, keys, saved, home);
      if ("failed" in opened) {
        throw new DeviceUnavailable("this phone's vault didn't open");
      }
      if ("gone" in opened) {
        return { unopened: `gone:${opened.gone}` };
      }
      const kept: Kept = { kind: "platform", tag: saved.tag, keys, level: saved.level };
      const reopened = new AppDevice(crypto, platformKeyholder(opened.device, keys, saved.tag), kept, heads, home);
      // A move that made this device and stopped before it removed the one it replaced goes on from here.
      const note = await readNote(home.store, home.slot);
      reopened.#retire = note?.tag === saved.tag ? note : undefined;
      reopened.#sentUnder = saved.sentUnder;
      return reopened;
    }
    const imported = crypto.importDevDevice(saved.file);
    if (!imported.ok) {
      return { unopened: `import:${imported.code}` };
    }
    const kept: Kept = { kind: "dev", device: imported.device, file: saved.file };
    const reopened = new AppDevice(crypto, devKeyholder(imported.device), kept, saved.heads, home, keys);
    reopened.#sentUnder = saved.sentUnder;
    return reopened;
  }

  /** A new account's dev device and its genesis, kept at once: the web build's, and a test's. */
  static async #makeDev(crypto: SyloCrypto, home: Home): Promise<AppDevice> {
    const now = home.clock();
    const device = crypto.createDevDevice();
    const genesis = device.genesis({ at: now, epochs: GENESIS_SCOPES.map((scope) => ({ scope, epoch: 1, from: now })) });
    if (!genesis.ok) {
      throw new DeviceUnavailable(`the crypto core refused a genesis: ${genesis.code}`);
    }
    const kept: Kept = { kind: "dev", device, file: device.export() };
    await keep(home.store, home.slot, kept, [genesis.head]);
    return new AppDevice(crypto, devKeyholder(device), kept, [genesis.head], home);
  }

  /** A new account's device with keys the platform makes, its genesis, and its vault, kept at once. */
  static async #makePlatform(crypto: SyloCrypto, keys: PlatformKeys, home: Home): Promise<AppDevice> {
    const now = home.clock();
    const epochs = GENESIS_SCOPES.map((scope) => ({ scope, epoch: 1, from: now }));
    const made = await makeKeys(keys);
    const created = crypto.createDevice({ keys: made.keys, ...markerOf(keys, made) });
    const genesis = created.ok ? created.device.genesis({ at: now, epochs }) : created;
    if (!created.ok || !genesis.ok) {
      removeKeys(keys, made.tag);
      throw new DeviceUnavailable(`the crypto core refused a new device: ${genesis.ok ? "" : genesis.code}`);
    }
    const kept: Kept = { kind: "platform", tag: made.tag, keys, level: made.level };
    await keepVault(keys, made, created.device);
    await keep(home.store, home.slot, kept, [genesis.head]);
    return new AppDevice(crypto, platformKeyholder(created.device, keys, made.tag), kept, [genesis.head], home);
  }

  /**
   * A new device for the account `input.heads` is, from its recovery words and wrap (backend API spec, rule 98; crypto objects spec, rule 90):
   * the core checks the chain from its genesis, reads the words, opens the wrap and checks the root key against the chain's identity, then makes
   * the device (on a phone, with the platform's new keys) and signs the head adding it, every other member as the last head has it. Nothing is
   * kept until `keep()`.
   */
  static async join(
    store: DeviceStore,
    environment: Environment,
    input: JoinInput,
    options: OpenOptions = {},
  ): Promise<{ readonly ok: true; readonly joining: JoiningDevice } | JoinRefusal> {
    const clock = options.now ?? Date.now;
    const crypto = await (options.crypto ?? openCrypto)(environment);
    const keys = options.keys === null ? undefined : (options.keys ?? platformKeys());
    let made: MadeKeys | undefined;
    const refused = (code: string): JoinRefusal => {
      if (made !== undefined && keys !== undefined) {
        removeKeys(keys, made.tag);
      }
      crypto.dropAll();
      return { ok: false, code };
    };
    const opened = crypto.openChain({ heads: [...input.heads], pinned: null });
    if (!opened.ok) {
      // the account's own chain, which this build's core can't follow (a head with a critical extension it predates): update-required
      noteChainRefusal(opened.code);
      return refused(opened.code);
    }
    let holder: Keyholder;
    let kept: Kept;
    // A platform device's vault is sealed once its head is stored, as the dev device's file is kept then.
    let sealVault: () => Promise<void> = async () => undefined;
    if (keys === undefined) {
      const recovered = crypto.recoverDevDevice({ chain: opened.chain, words: input.words, wrap: input.wrap });
      if (!recovered.ok) {
        return refused(recovered.code);
      }
      holder = devKeyholder(recovered.device);
      kept = { kind: "dev", device: recovered.device, file: recovered.device.export() };
    } else {
      const platformMade = await makeKeys(keys);
      made = platformMade;
      const recovered = crypto.recoverDevice({
        chain: opened.chain,
        words: input.words,
        wrap: input.wrap,
        keys: platformMade.keys,
        ...markerOf(keys, platformMade),
      });
      if (!recovered.ok) {
        return refused(recovered.code);
      }
      holder = platformKeyholder(recovered.device, keys, platformMade.tag);
      kept = { kind: "platform", tag: platformMade.tag, keys, level: platformMade.level };
      sealVault = () => keepVault(keys, platformMade, recovered.device);
    }
    const built = signedJoin(crypto, holder, opened.chain, input.heads, clock(), input.trust === true ? input.words : undefined, input.line);
    if (!built.ok) {
      return refused(built.code);
    }
    const { lapse, signed, heads } = built;
    const joined = new AppDevice(crypto, holder, kept, heads, { store, slot: DEVICE_KEY, clock });
    const tag = made?.tag;
    return {
      ok: true,
      joining: {
        id: joined.id,
        head: signed.head,
        ...(signed.line === undefined ? {} : { line: signed.line }),
        ...(lapse === null ? {} : { lead: lapse }),
        account: () => joined.account(),
        requestProof: (request) => joined.requestProof(request),
        coreVersion: crypto.coreVersion,
        keep: async () => {
          await refuseTaken(store, DEVICE_KEY);
          await sealVault();
          await keep(store, DEVICE_KEY, kept, heads);
          if (lapse !== null) {
            await oweWraps(store, lapse).catch(() => undefined);
          }
          return joined;
        },
        drop: () => {
          if (tag !== undefined && keys !== undefined) {
            removeKeys(keys, tag);
          }
          crypto.dropAll();
        },
      },
    };
  }

  /**
   * A new device joining an account through one of its devices (crypto objects spec, rules 105 to 113), for one pairing screen's life: its
   * own instance of the core, in which each pairing is made or joined. Its offer's keys are made the way a new account's are (on a phone, the
   * platform's; on the web build, a dev device's), and the device it opens from the transfer is kept only through `bind(head).joining.keep()`,
   * once the backend holds the transfer's head. Keys made for an offer that never joined are removed by the next offer or by `drop()`.
   */
  static async pairingJoiner(store: DeviceStore, environment: Environment, options: OpenOptions = {}): Promise<JoinerDevice> {
    const clock = options.now ?? Date.now;
    const crypto = await (options.crypto ?? openCrypto)(environment);
    const keys = options.keys === null ? undefined : (options.keys ?? platformKeys());
    let made: MadeKeys | undefined;
    let isKept = false;
    const removeMade = () => {
      if (made !== undefined && keys !== undefined) {
        removeKeys(keys, made.tag);
      }
      made = undefined;
    };
    const opened = (
      device: PlatformDevice | DevDevice,
      transferred: Pick<OpenedTransfer, "summary" | "head">,
      before: readonly Uint8Array[],
      offeredWith: MadeKeys | undefined,
    ): OpenedTransfer => {
      const { summary } = transferred;
      return {
        summary,
        head: transferred.head,
        bind: (head) => {
          const heads = [...before, head];
          const checked = crypto.openChain({ heads, pinned: null });
          const last = checked.ok ? checked.chain.last() : undefined;
          if (checked.ok) {
            checked.chain.drop();
          } else {
            noteChainRefusal(checked.code);
          }
          const isPinned =
            last !== undefined && last.seq === summary.seq && compareBytes(last.head, summary.head) === 0 && compareBytes(last.account, summary.account) === 0;
          if (!isPinned) {
            return { ok: false, code: "wrong_head" };
          }
          let holder: Keyholder;
          let kept: Kept;
          let sealVault: () => Promise<void> = async () => undefined;
          if (offeredWith === undefined || keys === undefined) {
            const dev = device as DevDevice;
            holder = devKeyholder(dev);
            kept = { kind: "dev", device: dev, file: dev.export() };
          } else {
            const platform = device as PlatformDevice;
            holder = platformKeyholder(platform, keys, offeredWith.tag);
            kept = { kind: "platform", tag: offeredWith.tag, keys, level: offeredWith.level };
            sealVault = () => keepVault(keys, offeredWith, platform);
          }
          const joined = new AppDevice(crypto, holder, kept, heads, { store, slot: DEVICE_KEY, clock });
          return {
            ok: true,
            joining: {
              id: joined.id,
              head,
              account: () => joined.account(),
              requestProof: (request) => joined.requestProof(request),
              coreVersion: crypto.coreVersion,
              keep: async () => {
                await refuseTaken(store, DEVICE_KEY);
                await sealVault();
                await keep(store, DEVICE_KEY, kept, heads);
                isKept = true;
                return joined;
              },
              drop: () => {
                device.drop();
                removeMade();
              },
            },
          };
        },
        drop: () => device.drop(),
      };
    };
    return {
      create: (exp) => crypto.createPairing({ kind: "device", me: "joiner", exp }),
      join: (terms) => crypto.joinPairing(terms),
      offer: async (pairing, label) => {
        if (keys === undefined) {
          return pairing.offerDevDevice({ label });
        }
        removeMade();
        try {
          made = await makeKeys(keys);
        } catch (error) {
          return { ok: false, code: error instanceof DeviceUnavailable && error.code !== undefined ? error.code : `keys:${nativeCode(error)}` };
        }
        return pairing.offerDevice({ label, keys: made.keys, ...markerOf(keys, made) });
      },
      lists: (head, id) => {
        const decoded = crypto.decodeObject("bundle", head);
        const devices = decoded.ok && Array.isArray(decoded.object.devices) ? decoded.object.devices : [];
        return devices.some((entry) => compareBytes(idOf(entry), id) === 0);
      },
      open: (pairing, box, heads) => {
        const transferred = pairing.openTransfer({ box, heads: [...heads] });
        if (!transferred.ok) {
          return transferred;
        }
        if (transferred.joined !== "device") {
          // A web entry's transfer sent to a phone joining as a device (a hostile approver's) is refused, and the handles it opened are let go.
          if (transferred.joined === "web") {
            transferred.webDevice.drop();
            transferred.chain.drop();
          }
          return { ok: false, code: "invalid_object" };
        }
        transferred.chain.drop();
        return { ok: true, ...opened(transferred.device, transferred, heads, made) };
      },
      drop: () => {
        if (!isKept) {
          removeMade();
          crypto.dropAll();
        }
      },
    };
  }

  /** Whether this is a phone's dev device that moves to the platform's keys once it reaches the backend (`move`). */
  /**
   * What the Mac's own host signs as (client protocol, rule 972): the tag this device's keys were made under, the newest head it verified and the
   * account's whole chain of heads, which the host checks itself before it signs anything or links to the account (the chain must be signed by the
   * identity key this device's own vault holds). Undefined for a dev device, whose keys the page holds and no host can use.
   */
  hostDevice(): HostDeviceView | undefined {
    const head = this.#heads.at(-1);
    return this.#holder.tag === undefined || head === undefined ? undefined : { tag: this.#holder.tag, head, heads: this.#heads, moving: this.moving };
  }

  /** The version this device's crypto core says, which its registration reports (backend API spec, rule 24); undefined for a core that says none. */
  get coreVersion(): number | undefined {
    return this.#crypto.coreVersion;
  }

  get movable(): boolean {
    return (this.#holder.kind === "dev" && this.#movesTo !== undefined) || (this.#hardens !== undefined && this.#moveFailure !== NO_HARDWARE);
  }

  /** Whether this device is the one a Mac's move made and the old device it replaced is still to be removed (`retire`). */
  get retiring(): boolean {
    return this.#retire !== undefined;
  }

  /**
   * The Mac's move this device is the result of, as far as the host's link needs it (features/hands/follow-move.ts): whether the device it
   * replaced is still to be removed, and when the move began, only when the note is this Mac's own (`#backs`: the device it names is listed
   * with the software keys this Mac still holds, or is already gone). `at` is undefined for a note nothing backs, which a page that can write
   * the app's files could have planted: nothing is done on its word. Read-only; never the old device's id, tag or keys.
   */
  get moving(): { readonly retiring: boolean; readonly at: number | undefined } {
    const note = this.#retire;
    const kept = this.#kept;
    const old = note === undefined ? undefined : decodeBase64url(note.from);
    let backed = false;
    try {
      backed = note !== undefined && old !== undefined && kept.kind === "platform" && this.#backs(note, old, kept);
    } catch {
      // a chain the core won't open backs nothing
    }
    return { retiring: note !== undefined, at: backed && note !== undefined ? note.at : undefined };
  }

  /**
   * Why a phone's dev device signs no approval or routine intent, or undefined for any other device. Its software presence key asks nobody,
   * and the phone has keys that ask: `unavailable` when the move found no biometrics or passcode set up, `keys_moving` otherwise.
   */
  #unmoved(): "unavailable" | "keys_moving" | undefined {
    // Only a dev device holds back: a Mac's software-key device signs as it did, with its passcode key, until it has moved.
    if (this.#holder.kind !== "dev" || !this.movable) {
      return undefined;
    }
    return this.#moveFailure === "no_check" ? "unavailable" : "keys_moving";
  }

  /** Where this device's keys are and what an approval asks for now. */
  custody(): Custody {
    return {
      keys: this.#kept.kind === "platform" ? { kind: "platform", level: this.#kept.level } : { kind: "dev" },
      approvals: this.#holder.presenceRole() ?? "none",
      movable: this.movable,
      ...(this.#moveFailure === undefined ? {} : { moveFailure: this.#moveFailure }),
    };
  }

  /**
   * A phone's dev device moved to the platform's keys: a new device of the same account, made with them from the dev device's root key inside
   * the core, its vault sealed and kept, then added in a head it signs, which the backend stores before the new device registers and is kept
   * in place of the dev device's file. The dev device stays listed, so what it signed (routines among them) carries on; its file leaves the
   * store. When it can't move now, the failure's code, which this device also keeps for its custody; it carries on until the next try, and
   * signs no approval or routine meanwhile.
   */
  static move(device: AppDevice, target: BackendTarget, platform: DevicePlatform): Promise<Moved> {
    return device.#moveOnce(target, platform);
  }

  async #moveOnce(target: BackendTarget, platform: DevicePlatform): Promise<Moved> {
    const outcome = await this.#move(target, platform);
    const moved: Moved = outcome.ok ? outcome : { ok: false, failure: asCode(outcome.failure) };
    this.#moveFailure = moved.ok ? undefined : moved.failure;
    return moved;
  }

  async #move(target: BackendTarget, platform: DevicePlatform): Promise<Moved> {
    if (this.#hardens !== undefined) {
      return this.#moveToHardware(target, platform, this.#hardens);
    }
    const keys = this.#movesTo;
    const dev = this.#kept.kind === "dev" ? this.#kept.device : undefined;
    if (dev === undefined || keys === undefined) {
      return { ok: false, failure: "not_movable" };
    }
    let made: MadeKeys;
    try {
      made = await makeKeys(keys);
    } catch (error) {
      return { ok: false, failure: error instanceof DeviceUnavailable && error.code !== undefined ? error.code : `keys:${nativeCode(error)}` };
    }
    const created = this.#crypto.deviceFromDev({ dev, keys: made.keys, ...markerOf(keys, made) });
    if (!created.ok) {
      removeKeys(keys, made.tag);
      return { ok: false, failure: `core:${created.code}` };
    }
    const moving: Moving = { keys, made, device: created.device };
    const outcome = await this.#addMoved(target, platform, moving).catch(
      (error: unknown): Moved => ({ ok: false, failure: error instanceof BackendUnreachable ? "network" : `failed:${nativeCode(error)}` }),
    );
    if (outcome.ok) {
      // The dev device's software keys leave the core's memory last, so what still holds it signs until the new device takes over; the new
      // device shares the instance, so the instance stays.
      dev.drop();
    } else {
      created.device.drop();
      eraseVault(keys, made.tag);
      removeKeys(keys, made.tag);
    }
    return outcome;
  }

  /**
   * The moved device's vault sealed and kept, then the head adding it stored at the backend, on top of any head another device added first,
   * then the device kept in place of the dev device's file and registered. A failure leaves its keys and vault for the caller to remove.
   */
  async #addMoved(target: BackendTarget, platform: DevicePlatform, moving: Moving): Promise<Moved> {
    const { keys, made, device } = moving;
    // Sealed and kept before the head goes, so a head the backend stores never names a device whose vault this phone failed to keep.
    try {
      await keepVault(keys, made, device);
    } catch (error) {
      return { ok: false, failure: `vault:${nativeCode(error)}` };
    }
    const holder = platformKeyholder(device, keys, made.tag);
    const kept: Kept = { kind: "platform", tag: made.tag, keys, level: made.level };
    for (let attempt = 0; attempt < MOVE_ATTEMPTS; attempt += 1) {
      if (!(await this.dropLapsedAt(target))) {
        return { ok: false, failure: "lapsed" };
      }
      const outcome = await this.#addAttempt(target, platform, { holder, kept, note: moving.note });
      if (outcome !== "conflict") {
        return outcome;
      }
      // Another device's head came first: take the chain the backend serves when it keeps this device's, and sign on top of it.
      if (!(await this.adoptChain(await fetchChain(target)))) {
        return { ok: false, failure: "chain:not_adopted" };
      }
    }
    return { ok: false, failure: "chain:conflict" };
  }

  /** One try at adding the moved device: kept when the head is stored (or an earlier try's head already lists it), or `conflict` when another head came first. */
  async #addAttempt(
    target: BackendTarget,
    platform: DevicePlatform,
    moved: { readonly holder: Keyholder; readonly kept: Kept; readonly note: MoveNote | undefined },
  ): Promise<Moved | "conflict"> {
    const { holder, kept, note } = moved;
    const withNote = note === undefined ? {} : { note };
    // A head that listed this device was stored on an earlier try whose answer was lost: no second head adds it.
    if (note !== undefined && this.#lists(holder.id)) {
      return this.#keepMoved(target, platform, { holder, kept, head: undefined, ...withNote });
    }
    const head = this.#headAdding(holder, note !== undefined);
    if (head === undefined) {
      return { ok: false, failure: "head" };
    }
    const posted = await postHead(target, head);
    if (posted === "stored") {
      return this.#keepMoved(target, platform, { holder, kept, head, ...withNote });
    }
    return posted === "conflict" ? "conflict" : { ok: false, failure: `post:${posted.refused}` };
  }

  /** Whether the chain this device holds lists the device `id`. */
  #lists(id: Uint8Array): boolean {
    return this.#openedChain()
      .last()
      .devices.some((entry) => compareBytes(entry.id, id) === 0);
  }

  /**
   * A Mac's device made under software keys (files), moved to the system's own now that its app can make them (the sign-in program's F1): a
   * new device of the same account, made inside the core from this device's root key with Secure Enclave keys, its vault sealed and kept,
   * added in a head this device's root key signs, then kept in place. Nothing is asked of the person and no other device approves, as the
   * account is the same and the head adds a device of it, as a phone's dev device moves. Before the head goes, a note names the keys made,
   * so a launch that stops in between goes on with them and never makes a second device. The device it replaces stays listed until `retire`.
   */
  async #moveToHardware(target: BackendTarget, platform: DevicePlatform, keys: PlatformKeys): Promise<Moved> {
    // A move ends by erasing the keys it leaves: never while they keep a new root key of a rotation not seen through.
    if (this.#kept.kind === "platform" && keepsNext(this.#kept.keys, this.#kept.tag)) {
      return { ok: false, failure: "rotation_kept" };
    }
    const kept = this.#kept;
    const old = this.#holder.held;
    const home = this.#openedChain().home();
    if (kept.kind !== "platform" || !("sealVault" in old) || (home !== null && compareBytes(home, this.id) === 0)) {
      // The computer that hosts the Sylo can't be replaced without dropping its home (crypto objects spec, rule 267): that is the person's to do.
      return { ok: false, failure: kept.kind === "platform" ? "home" : "not_movable" };
    }
    const resumed = await this.#resumeMove(keys, kept.tag);
    const moving = resumed ?? (await this.#makeHardwareDevice(keys, kept.tag, old));
    if ("failure" in moving) {
      return { ok: false, failure: moving.failure };
    }
    const outcome = await this.#addMoved(target, platform, moving).catch(
      (error: unknown): Moved => ({ ok: false, failure: error instanceof BackendUnreachable ? "network" : `failed:${nativeCode(error)}` }),
    );
    if (outcome.ok) {
      // The software keys leave the core's memory last; their files stay until `retire` has removed this device from the account.
      old.drop();
    } else {
      // The new keys and the note stay, so the next try goes on with them: a head that was stored is never added a second time.
      moving.device.drop();
    }
    return outcome;
  }

  /** The new device's hardware keys made, its device made from `old`'s root key inside the core, its vault kept and the note written, or the step that failed. */
  async #makeHardwareDevice(keys: PlatformKeys, tag: string, old: PlatformDevice): Promise<Moving | { readonly failure: string }> {
    let made: MadeKeys;
    try {
      made = await makeKeys(keys);
    } catch (error) {
      return { failure: error instanceof DeviceUnavailable && error.code !== undefined ? error.code : `keys:${nativeCode(error)}` };
    }
    if (made.level === "software") {
      // A Mac with no Secure Enclave makes software keys under the system's store too: nothing is gained by moving, and nothing is tried again.
      removeKeys(keys, made.tag);
      return { failure: NO_HARDWARE };
    }
    const created = this.#crypto.deviceFromPlatform({ device: old, keys: made.keys, ...markerOf(keys, made) });
    if (!created.ok) {
      removeKeys(keys, made.tag);
      return { failure: `core:${created.code}` };
    }
    const note: MoveNote = { from: encodeBase64url(this.id), fromTag: tag, tag: made.tag, level: made.level, at: this.#now() };
    try {
      await keepVault(keys, made, created.device);
      await keepNote(this.#store, this.#slot, note);
    } catch (error) {
      created.device.drop();
      eraseVault(keys, made.tag);
      removeKeys(keys, made.tag);
      return { failure: `vault:${nativeCode(error)}` };
    }
    return { keys, made, device: created.device, note };
  }

  /** The move a note says was under way, opened again from its vault; a failure when its keys exist but won't open now; none when there is nothing to go on with. */
  async #resumeMove(keys: PlatformKeys, tag: string): Promise<Moving | { readonly failure: string } | undefined> {
    const note = await readNote(this.#store, this.#slot);
    if (note === undefined || note.tag === tag) {
      return undefined;
    }
    if (note.from !== encodeBase64url(this.id)) {
      // A note of another device's move, left by a record that was replaced: nothing here is its to go on with.
      await clearNote(this.#store, this.#slot);
      return undefined;
    }
    const opened = await openPlatform(this.#crypto, keys, note.tag);
    if ("gone" in opened) {
      eraseVault(keys, note.tag);
      removeKeys(keys, note.tag);
      await clearNote(this.#store, this.#slot);
      return undefined;
    }
    const vaultPk = "device" in opened ? keys.publicKey(keyAlias(note.tag, "vault")) : undefined;
    if (!("device" in opened) || vaultPk === undefined) {
      if ("device" in opened) {
        opened.device.drop();
      }
      return { failure: "resume" };
    }
    const made: MadeKeys = { tag: note.tag, keys: opened.device.info().keys.map((key) => ({ role: key.role, pk: key.pk })), vaultPk, level: note.level };
    return { keys, made, device: opened.device, note };
  }

  /**
   * Removes the device a Mac's move replaced, once nothing needs it (the sign-in program's F1): this device re-names itself after it, signs
   * a head without it with the account's root key alone (crypto objects spec, rule 115: a head without a statement is checked by steps 1 to
   * 7), stores it and sends it to both objects, as a removal from another device is. Only when both objects take it are the old keys and
   * vault erased. A Chrome link the old device signed ends with it, so the removal waits for those up to a week (`RETIRE_WAIT_MS`), then goes
   * ahead and that Chrome pairs again. Tried at every launch until it is done; each step is safe to repeat.
   */
  static retire(device: AppDevice, target: RetireTarget): Promise<Retired> {
    return device
      .#retireOld(target)
      .catch((error: unknown): Retired => ({ ok: false, failure: error instanceof BackendUnreachable ? "network" : `failed:${nativeCode(error)}` }));
  }

  async #retireOld(target: RetireTarget): Promise<Retired> {
    const note = this.#retire;
    const kept = this.#kept;
    const old = note === undefined ? undefined : decodeBase64url(note.from);
    if (note === undefined || old === undefined || kept.kind !== "platform") {
      return { ok: true };
    }
    const routes = devicesRoutes(target);
    const fetched = await routes.chain();
    if (!fetched.ok) {
      return { ok: false, failure: "network" };
    }
    await this.adoptChain(fetched.value);
    if (!this.#backs(note, old, kept)) {
      // The note is plain storage that anyone who can write the app's files can plant: nothing it names is removed or erased on its word alone.
      await clearNote(this.#store, this.#slot);
      this.#retire = undefined;
      return { ok: false, failure: "retiring:note" };
    }
    const state = await this.#removeReplaced(routes, note, old, target);
    if (typeof state !== "string") {
      return state;
    }
    if (state === "pending") {
      return { ok: false, failure: "retiring:pending" };
    }
    eraseVault(kept.keys, note.fromTag);
    removeKeys(kept.keys, note.fromTag);
    await clearNote(this.#store, this.#slot);
    this.#retire = undefined;
    return { ok: true };
  }

  /**
   * Whether `note` is this Mac's own move: its old tag isn't this device's, and while the device it names is listed, that entry is marked as
   * software keys and its background key is the one in the files under the old tag, which only the keys this Mac still holds can show. A
   * device that is no longer listed has only a removal this device signed left to finish.
   */
  #backs(note: MoveNote, old: Uint8Array, kept: Kept & { readonly kind: "platform" }): boolean {
    if (note.fromTag === kept.tag || compareBytes(old, this.id) === 0) {
      return false;
    }
    const entry = this.#openedChain()
      .last()
      .devices.find((each) => compareBytes(each.id, old) === 0);
    if (entry === undefined) {
      return true;
    }
    const listed = entry.keys.find((key) => key.role === "background")?.pk;
    const held = kept.keys.publicKey(keyAlias(note.fromTag, "background"));
    return (entry.soft || entry.dev) && listed !== undefined && held !== undefined && compareBytes(listed, held) === 0;
  }

  /** The replaced device's removal seen as far as both objects: how it stands, or why it can't be signed yet. */
  async #removeReplaced(
    routes: ReturnType<typeof devicesRoutes>,
    note: MoveNote,
    old: Uint8Array,
    target: RetireTarget,
  ): Promise<"removed" | "pending" | "unfinished" | Retired> {
    const devices = this.devices();
    if (!this.#lists(old)) {
      // The head was signed on an earlier try: what it left undone goes on.
      const resumed = await resumeRemoval(devices, routes, this.#store);
      if (resumed === undefined) {
        return "removed";
      }
      return resumed.ok && resumed.state !== "unconfirmed" ? resumed.state : "pending";
    }
    await this.#nameAfter(devices, routes, old);
    if ((await this.#hands.liveBefore(this.id)) > 0 && this.#now() < note.at + RETIRE_WAIT_MS) {
      return { ok: false, failure: "retiring:chrome" };
    }
    // The Mac's host link is made under the device being removed until the host has followed this one (features/hands/follow-move.ts); the
    // removal ends the old link at the edge (rule 974), so it waits for the host, up to the same week, and then goes ahead.
    if (this.#now() < note.at + RETIRE_WAIT_MS && !(await (target.hostFollowed?.() ?? Promise.resolve(true)).catch(() => false))) {
      return { ok: false, failure: "retiring:host" };
    }
    const rootOnly: DevicesDevice = { ...devices, removalBlocked: () => undefined, signRemoval: (id) => this.#signRootRemoval(id) };
    const removed = await removeDevice({ device: rootOnly, routes, store: this.#store, target: old, prompt: "" });
    if (removed.ok) {
      // a root removal carries no line statement, so it is never left unconfirmed; said as pending all the same
      return removed.state === "unconfirmed" ? "pending" : removed.state;
    }
    return { ok: false, failure: asCode(`retiring:${removed.code}`) };
  }

  /** Gives this device the record the device it replaced had (its name and the computer it is), unless it has one: the person finds their Mac under the name they know it by. */
  async #nameAfter(devices: DevicesDevice, routes: ReturnType<typeof devicesRoutes>, old: Uint8Array): Promise<void> {
    const read = await readRecords(devices, routes, "device");
    if (!read.ok) {
      return;
    }
    const mine = recordId(this.id);
    const before = read.value.find((record) => record.id === recordId(old));
    if (before === undefined || read.value.some((record) => record.id === mine)) {
      return;
    }
    const names = before.names;
    const written = await writeRecord(devices, routes, { kind: "device", id: mine, version: 0 }, names).catch(() => undefined);
    if (written?.ok !== true) {
      await keepRecord(this.#store, { kind: "device", id: mine, names }).catch(() => undefined);
    }
  }

  /**
   * The head removing `device`, signed with the account's root key alone and carrying no statement: every other member as the last head has it,
   * whatever its `ext` carries but a statement that was that head's alone. The chain is opened with it, so a head the verifiers would refuse
   * is never returned.
   */
  async #signRootRemoval(device: Uint8Array): Promise<SignedRemoval> {
    if (compareBytes(device, this.id) === 0) {
      return { ok: false, code: "this_device" };
    }
    const chain = this.#openedChain();
    const last = chain.last();
    if (!last.devices.some((entry) => compareBytes(entry.id, device) === 0)) {
      return { ok: false, code: "not_listed" };
    }
    const home = chain.home();
    if (home !== null && compareBytes(home, device) === 0) {
      return { ok: false, code: "home" };
    }
    const listed = this.#crypto.decodeObject("bundle", this.#heads.at(-1) ?? new Uint8Array());
    if (!listed.ok) {
      return { ok: false, code: "invalid_object" };
    }
    const base = nextHead(listed.object, { seq: last.seq + 1, account: last.account, prev: last.head, at: this.#now() }, undefined);
    const members: TapeMap = {
      ...withCarriedExt(base, listed.object),
      devices: (base.devices as TapeMap[]).filter((entry) => compareBytes(idOf(entry), device) !== 0),
    };
    const signed = this.#holder.held.signHead(members);
    if (!signed.ok) {
      return signed;
    }
    const opened = this.#crypto.openChain({ heads: [...this.#heads, signed.head], pinned: { account: last.account, seq: last.seq, head: last.head } });
    if (!opened.ok) {
      return { ok: false, code: opened.code };
    }
    opened.chain.drop();
    return { ok: true, head: signed.head };
  }

  /** The moved device, its head stored at the backend: kept in place of the dev device's file, then registered for its requests. */
  async #keepMoved(
    target: BackendTarget,
    platform: DevicePlatform,
    moved: { readonly holder: Keyholder; readonly kept: Kept; readonly head: Uint8Array | undefined; readonly note?: MoveNote },
  ): Promise<Moved> {
    const heads = moved.head === undefined ? [...this.#heads] : [...this.#heads, moved.head];
    try {
      await keep(this.#store, this.#slot, moved.kept, heads, this.#sentUnder);
    } catch (error) {
      // The backend lists the new device now, but this phone couldn't keep it: it moves again, as another device, next time.
      return { ok: false, failure: `keep:${nativeCode(error)}` };
    }
    const device = new AppDevice(this.#crypto, moved.holder, moved.kept, heads, { store: this.#store, slot: this.#slot, clock: this.#now });
    device.#retire = moved.note;
    device.#sentUnder = this.#sentUnder;
    const prove = (request: { readonly method: string; readonly target: string; readonly body: Uint8Array }) =>
      device.requestProof({ ...request, account: device.account() });
    await registerDevice(target, device.id, platform, prove, device.coreVersion).catch(() => false);
    return { ok: true, device };
  }

  /**
   * The next head of the account adding `holder`'s device, every other member as the last head has it, signed with the identity key. With
   * `carrying`, whatever the last head's `ext` carries goes on too (a computer that hosts the Sylo stays its host), but a statement that was
   * that head's alone.
   */
  #headAdding(holder: Keyholder, carrying = false): Uint8Array | undefined {
    const last = this.#openedChain().last();
    const listed = this.#crypto.decodeObject("bundle", this.#heads.at(-1) ?? new Uint8Array());
    if (!listed.ok) {
      return undefined;
    }
    const place = { seq: last.seq + 1, account: last.account, prev: last.head, at: this.#now() };
    const base = nextHead(listed.object, place, holder.held.deviceEntry());
    const signed = holder.held.signHead(carrying ? withCarriedExt(base, listed.object) : base);
    return signed.ok ? signed.head : undefined;
  }

  account(): Uint8Array {
    return this.#openedChain().last().account;
  }

  /**
   * A session for the activation `activationKey` names (crypto objects spec, rules 67 to 74), signed silently with the background key: an intent
   * naming the current epoch of each session scope by this device's chain, and those scopes' keys sealed to the activation. Undefined for a key
   * that isn't an activation key, or a scope with no current epoch.
   */
  signSession(activationKey: string): SignedSession | undefined {
    const prepared = this.#sessionMembers(activationKey);
    if (prepared === undefined) {
      return undefined;
    }
    const session = this.#signIntent(prepared.members, prepared.keyObject);
    this.#rememberSession(session);
    return session;
  }

  /**
   * `signSession` with the background key's signature made off the JavaScript thread (a StrongBox signature takes ~300 ms): the same members,
   * the same key, the same sealing. This device's last session is set once the signature is made, so a sub-intent signed after names it.
   */
  async signSessionAsync(activationKey: string): Promise<SignedSession | undefined> {
    const prepared = this.#sessionMembers(activationKey);
    if (prepared === undefined) {
      return undefined;
    }
    const session = await this.#signIntentAsync(prepared.members, prepared.keyObject);
    this.#rememberSession(session);
    return session;
  }

  #sessionMembers(activationKey: string): { readonly members: TapeMap; readonly keyObject: Uint8Array } | undefined {
    const keyObject = decodeBase64url(activationKey);
    const decoded = keyObject === undefined ? undefined : this.#crypto.decodeObject("activation-key", keyObject);
    if (keyObject === undefined || decoded === undefined || !decoded.ok) {
      return undefined;
    }
    const chain = this.#openedChain();
    const now = this.#now();
    const scopes: { scope: string; epoch: number }[] = [];
    for (const scope of SESSION_SCOPES) {
      const current = chain.currentEpoch(scope, now);
      if (!current.ok) {
        return undefined;
      }
      scopes.push({ scope, epoch: current.epoch });
    }
    const last = chain.last();
    const members: TapeMap = {
      kind: "session",
      account: last.account,
      bundle: last.head,
      scopes,
      nbf: now,
      exp: now + SESSION_MS,
      reads: SESSION_READS,
      aud: decoded.id,
    };
    return { members, keyObject };
  }

  #rememberSession(session: SignedSession | undefined): void {
    const signed = session === undefined ? undefined : this.#crypto.decodeObject("intent", session.intent);
    this.#lastSession = signed?.ok === true ? signed.id : this.#lastSession;
  }

  /**
   * A sub-intent naming the current epoch of `scope` alone, for the activation `activationKey` names (crypto objects spec, rules 67 to 69),
   * signed silently with the background key, its keys sealed to the activation. Undefined for a key that isn't an activation key, or a scope with
   * no current epoch.
   */
  signSubIntent(activationKey: string, scope: string): SignedSession | undefined {
    const prepared = this.#subIntentMembers(activationKey, scope);
    return prepared === undefined ? undefined : this.#signIntent(prepared.members, prepared.keyObject);
  }

  /** `signSubIntent` with the signature made off the JavaScript thread, as `signSessionAsync` does. */
  async signSubIntentAsync(activationKey: string, scope: string): Promise<SignedSession | undefined> {
    const prepared = this.#subIntentMembers(activationKey, scope);
    return prepared === undefined ? undefined : this.#signIntentAsync(prepared.members, prepared.keyObject);
  }

  #subIntentMembers(
    activationKey: string,
    scope: string,
    lasts: number = SESSION_MS,
  ): { readonly members: TapeMap; readonly keyObject: Uint8Array } | undefined {
    const keyObject = decodeBase64url(activationKey);
    const decoded = keyObject === undefined ? undefined : this.#crypto.decodeObject("activation-key", keyObject);
    const chain = this.#openedChain();
    const now = this.#now();
    const current = chain.currentEpoch(scope, now);
    if (keyObject === undefined || decoded === undefined || !decoded.ok || !current.ok) {
      return undefined;
    }
    const last = chain.last();
    const members: TapeMap = {
      kind: "sub",
      account: last.account,
      bundle: last.head,
      scopes: [{ scope, epoch: current.epoch }],
      nbf: now,
      exp: now + lasts,
      reads: SUB_INTENT_READS,
      aud: decoded.id,
      // A record for the Unlock Log that verifiers don't check: the session it widens, or none yet signed by this run of the app. Read when
      // the signature starts, so a sub-intent signed after a session's resolves names it.
      parent: this.#lastSession ?? new Uint8Array(32),
    };
    return { members, keyObject };
  }

  /**
   * A sub-intent that names `peers` alone, for a minute (crypto objects spec, rule 344), signed for `reason` when this device may release the secret for it
   * now (the people spec, rule 67), and never from a web entry, which holds no `peers` key. Undefined for any other reason or none, when it is too soon, when
   * the chain lists no `peers` epoch, or when the core refuses. The release is taken before anything is signed, so two asks at once sign one, and given back
   * when nothing was signed. The times are kept on the device, by account, so starting the app again starts no wait again.
   */
  async signPeersSubIntentAsync(activationKey: string, reason: PeersReason | undefined): Promise<SignedSession | undefined> {
    if (this.#webEntries().has(encodeBase64url(this.id))) {
      return undefined;
    }
    const key = `sylo.peers.sub.${encodeBase64url(this.account())}`;
    this.#peersRead ??= this.#store.get(key).then(
      (text) => this.#peersReleases.restore(readPeersTimes(text, this.#now())),
      () => undefined,
    );
    await this.#peersRead;
    const taken = this.#peersReleases.take(reason, this.#now());
    if (taken === undefined) {
      return undefined;
    }
    const prepared = this.#subIntentMembers(activationKey, PEERS_SCOPE, PEERS_SUB_MS);
    const signed = prepared === undefined ? undefined : await this.#signIntentAsync(prepared.members, prepared.keyObject).catch(() => undefined);
    if (signed === undefined) {
      taken.giveBack();
      return undefined;
    }
    await this.#store.set(key, JSON.stringify(taken.times)).catch(() => undefined);
    return signed;
  }

  #signIntent(members: TapeMap, keyObject: Uint8Array): SignedSession | undefined {
    const naming = this.#naming();
    return naming === undefined ? undefined : this.#sealed(this.#holder.background("intent", members, naming), keyObject, naming);
  }

  async #signIntentAsync(members: TapeMap, keyObject: Uint8Array): Promise<SignedSession | undefined> {
    // the handle is taken once, so a rekey proven while the key signs leaves this intent's seal and its `aud` on the one activation: the core then refuses it
    // as `superseded_activation`, and the session signs again for the latest
    const naming = this.#naming();
    return naming === undefined ? undefined : this.#sealed(await this.#holder.backgroundAsync("intent", members, naming), keyObject, naming);
  }

  /**
   * The activation an intent names and its keys are sealed to: on a proven connection, the one its proofs proved last (crypto objects spec, rule 369), which
   * the core writes and checks against the members, and none before one is proven (nothing is signed); with no proven connection open, the activation key
   * object's bytes, as before.
   */
  #naming(): Naming | undefined {
    const connection = this.#connection;
    if (connection === undefined) {
      return {};
    }
    const proven = connection === "unopened" ? undefined : connection.latest;
    return proven === undefined ? undefined : { proven };
  }

  #sealed(signed: Result<{ readonly signed: Uint8Array }>, keyObject: Uint8Array, naming: Naming): SignedSession | undefined {
    const to = naming.proven === undefined ? { activationKey: keyObject } : { proven: naming.proven };
    const sealed = signed.ok ? this.#holder.held.sealIntentKeys({ ...to, intent: signed.signed }) : undefined;
    if (!signed.ok || sealed === undefined || !sealed.ok) {
      return undefined;
    }
    return { frame: { type: "session", intent: encodeBase64url(signed.signed), sealedKeys: encodeBase64url(sealed.sealed) }, intent: signed.signed };
  }

  /**
   * What the chat signs with: the sessions this device signs, and the sub-intents its policy signs without asking, each one's intent
   * handed on to `signed` (the Unlock Log), and the approvals of the cards it can read, naming each account by its label in `labels`.
   */
  signer(signed?: (intent: Uint8Array) => void, labels?: AccountLabels, options: { readonly peers?: boolean } = {}): DeviceSigner {
    const logged = (intent: SignedSession | undefined) => {
      if (intent !== undefined) {
        signed?.(intent.intent);
      }
      return intent?.frame;
    };
    const approvals: ApprovalDevice = {
      read: (action) => this.readAction(action, labels?.label),
      sign: (card) => this.signApproval(card),
      connectionOf: (action) => {
        const connection = this.#ownAction(action)?.object.connection;
        return typeof connection === "string" ? connection : undefined;
      },
    };
    return {
      home: this.home(undefined, signed),
      session: (activationKey) => this.signSessionAsync(activationKey).then(logged),
      subIntent: (activationKey, scope, _confirmed, reason) => {
        if (scope === PEERS_SCOPE) {
          // only a build that publishes a card names `peers` (`RELEASE.peers`): any other signs none, as before
          return options.peers === true ? this.signPeersSubIntentAsync(activationKey, reason).then(logged) : undefined;
        }
        return SILENT_SCOPES.includes(scope) ? this.signSubIntentAsync(activationKey, scope).then(logged) : undefined;
      },
      approvals: labels === undefined ? approvals : { ...approvals, subscribe: labels.subscribe },
      peers: this.peersMoments,
      connection: {
        opened: (origin) => this.openServerConnection(origin),
        check: (activationKey, proof) => this.checkServerProof(activationKey, proof),
        closed: () => this.closeServerConnection(),
      },
    };
  }

  /**
   * A new connection's nonce for the `hello` of a proven connection to the pinned server at `origin` (client protocol, rule 1168), drawn by this device's core
   * and kept there for the connection's life, for this device's account; the connection before it goes, with every activation its proofs proved. Undefined
   * where the core gives none: an instance with no server, or a device in no chain yet.
   */
  openServerConnection(origin: string): string | undefined {
    this.closeServerConnection();
    this.#connection = "unopened";
    let account: Uint8Array;
    try {
      account = this.account();
    } catch {
      return undefined;
    }
    const opened = ConnectionProofs.open(this.#crypto, origin, account);
    if ("refused" in opened) {
      return undefined;
    }
    this.#connection = opened;
    return opened.nonce;
  }

  /** The core's check of a `welcome`'s or a `rekey`'s proof on the connection open now (rule 1169): `no_connection` where none is. */
  checkServerProof(activationKey: string, proof: string): ProofChecked {
    const connection = this.#connection;
    return connection === undefined || connection === "unopened" ? { ok: false, code: "no_connection" } : connection.check(activationKey, proof);
  }

  /** Drops the connection open now, if any, and with it what its proofs proved: this device seals to no activation of it from now on. */
  closeServerConnection(): void {
    const connection = this.#connection;
    this.#connection = undefined;
    if (connection !== undefined && connection !== "unopened") {
      connection.drop();
    }
  }

  /**
   * The core's part for a proof of the pinned server on this device's own instance (core/server/core.ts): a proof whose signed `ext` says the server proves its
   * connections marks this device there (crypto objects spec, rule 369), and the record it keeps is sealed again before the burst the proof was asked for.
   */
  serverCore(): ServerCore {
    return boundCore(this.#crypto, () => this.#keepMark());
  }

  /**
   * Seals this device's kept record again once the core marked it (rule 369), once a run: until then the core seals it to no activation and lets it name none
   * (`record_unsealed`). Never while a rotation it made keeps a new key or after one replaced it: the record under its tag is the new root's then, and stays
   * unmarked until that settles, so the device keeps refusing.
   */
  #keepMark(): Promise<void> {
    this.#markKept ??= this.#inTurn(async () => {
      const kept = this.#kept;
      const held = this.#holder.held;
      if (this.#superseded) {
        throw new DeviceUnavailable("a device a rotation replaced keeps no record", { code: "mark:superseded" });
      }
      if (kept.kind === "dev") {
        // a phone's core gives out no dev device's file, and so can't keep this one's mark
        const file = kept.device.export();
        const next: Kept = { ...kept, file };
        await keep(this.#store, this.#slot, next, this.#heads, this.#sentUnder);
        this.#kept = next;
        return;
      }
      if (!("sealVault" in held)) {
        throw new DeviceUnavailable("this device's record can't be sealed again now", { code: "mark:unsealed" });
      }
      await this.#sealAgain(kept.keys, kept.tag, held);
    }).catch((error: unknown) => {
      this.#markKept = undefined;
      throw error;
    });
    return this.#markKept;
  }

  /**
   * Seals this platform device's kept record again and writes it over its vault, inside a turn. A copy an earlier write left beside the vault is seen to
   * first, since writing again starts with the copy (`settleCopy`). Throws where that can't be now, with the record that opens as it was: while a
   * rotation's new key is kept, once one took this device's place, or once the device was forgotten, which takes its vault key.
   */
  async #sealAgain(keys: PlatformKeys, tag: string, device: PlatformDevice): Promise<void> {
    await settleCopy(this.#crypto, keys, tag);
    // asked after that wait, and from here on everything is done in one go
    const vaultPk = this.#superseded || keepsNext(keys, tag) ? undefined : keys.publicKey(keyAlias(tag, "vault"));
    if (vaultPk === undefined) {
      throw new DeviceUnavailable("this device's record can't be sealed again now", { code: "mark:unsealed" });
    }
    const sealed = device.sealVault(vaultPk);
    if (!sealed.ok) {
      throw new DeviceUnavailable(`the crypto core refused to seal this device: ${sealed.code}`, { code: `mark:${sealed.code}` });
    }
    rewriteVault(keys, tag, sealed.vault);
  }

  /**
   * What reaching a Sylo on the person's computer needs of this device (core/home): where its own chain says the Sylo lives, the ticket's check,
   * the channel's initiator and proof, and the mailbox item with its one-turn intent, each one-turn intent handed on to `signed` (the Unlock
   * Log) as a session's is. Newer heads are read from `target`.
   */
  home(target: BackendTarget | undefined, signed?: (intent: Uint8Array) => void): HomeDevice {
    return {
      kind: "device",
      account: () => this.account(),
      pinnedHome: () => this.#openedChain().home(),
      pinnedHead: () => this.#openedChain().last().head,
      onPinned: (listener) => {
        this.#headsMoved.add(listener);
        return () => this.#headsMoved.delete(listener);
      },
      readHeads: () => (target === undefined ? Promise.resolve("failed") : this.#readHeads(target)),
      checkTicket: (ticket, last) => this.#openedChain().verifyHomeTicket({ ticket, now: this.#now(), last: last ?? null }),
      startChannel: (ticket) => {
        const started = this.#crypto.initiateHomeChannel({ account: this.account(), ticket: ticket.id, key: ticket.key });
        return started.ok ? { ok: true, start: started.initiator, message: started.message } : started;
      },
      channelProof: async (hash) => {
        const last = this.#openedChain().last();
        const proof = this.#holder.background("channel-proof", { account: last.account, bundle: last.head, hash });
        return proof.ok ? proof.signed : undefined;
      },
      mailboxPut: (clientMessageId, frame, ticket) => {
        const put = this.#mailboxPut(clientMessageId, frame, ticket);
        if (put !== undefined) {
          signed?.(put.intent);
        }
        return put?.frame;
      },
      stopProof: (path) => {
        try {
          return this.requestProof({ method: "POST", target: path, body: new Uint8Array(), account: this.account() });
        } catch {
          return undefined;
        }
      },
    };
  }

  /** Newer heads read once and pinned when they extend this device's chain (client protocol, rule 258's heads route). */
  async #readHeads(target: BackendTarget): Promise<HeadsRead> {
    const before = encodeBase64url(this.#openedChain().last().head);
    try {
      if (!(await this.adoptChain(await fetchChain(target)))) {
        return "failed";
      }
    } catch {
      return "failed";
    }
    return encodeBase64url(this.#openedChain().last().head) === before ? "same" : "changed";
  }

  /**
   * A message left at the relay for the computer (client protocol, rule 953; crypto objects rules 276 and 277): its `send` frame sealed with
   * no secret to the current epoch of `conversation` under the mailbox context, a one-turn intent for the ticket's activation that names that
   * item (`!item`, rule 289), signed silently with the background key as a session is, and the session scopes' keys sealed to that activation,
   * never to the ticket's channel key.
   */
  #mailboxPut(
    clientMessageId: string,
    frame: string,
    ticket: VerifiedHomeTicket,
  ): { readonly frame: MailboxPutFrame; readonly intent: Uint8Array } | undefined {
    const chain = this.#openedChain();
    const now = this.#now();
    const last = chain.last();
    const plaintext = new TextEncoder().encode(frame);
    const item = chain.sealToCurrent({ scope: "conversation", ctx: { use: "mailbox", account: last.account, id: clientMessageId }, plaintext, now });
    // the intent names its item, so the computer takes this item alone under it (crypto objects rule 289)
    const bound = item.ok ? this.#crypto.itemBinding({ item: item.envelope, id: clientMessageId }) : undefined;
    if (!item.ok || bound === undefined || !bound.ok) {
      return undefined;
    }
    const scopes: { scope: string; epoch: number }[] = [];
    for (const scope of SESSION_SCOPES) {
      const current = chain.currentEpoch(scope, now);
      if (!current.ok) {
        return undefined;
      }
      scopes.push({ scope, epoch: current.epoch });
    }
    const members: TapeMap = {
      kind: "session",
      account: last.account,
      bundle: last.head,
      scopes,
      nbf: now,
      exp: now + ONE_TURN_MS,
      reads: ONE_TURN_READS,
      aud: ticket.activationId,
      ext: { "!one-turn": true, "!item": bound.binding },
    };
    const intent = this.#holder.background("intent", members);
    const keys = intent.ok ? this.#holder.held.sealIntentKeys({ activationKey: ticket.activation, intent: intent.signed }) : undefined;
    if (!intent.ok || keys === undefined || !keys.ok) {
      return undefined;
    }
    // a part past its frame's limit leaves the message in the outbox, for the next channel
    if (item.envelope.length > MAX_MAILBOX_ITEM_BYTES || intent.signed.length > MAX_MAILBOX_INTENT_BYTES || keys.sealed.length > MAX_MAILBOX_KEYS_BYTES) {
      return undefined;
    }
    return {
      frame: {
        type: "mailbox_put",
        clientMessageId,
        item: encodeBase64url(item.envelope),
        intent: encodeBase64url(intent.signed),
        keys: encodeBase64url(keys.sealed),
      },
      intent: intent.signed,
    };
  }

  /** The heads of the account's chain this device holds after `seq`, oldest first: what an object whose pin is behind lacks (rule 66). */
  /**
   * What a take-in on this computer needs of this device (the desktop app's `home_take_in`): its key set's name and the account's chain as
   * it holds it, both public; undefined for a dev device, whose keys are in a file, which never holds a Sylo.
   */
  takeInParts(): { readonly tag: string; readonly heads: readonly Uint8Array[] } | undefined {
    return this.#kept.kind === "platform" ? { tag: this.#kept.tag, heads: this.#heads } : undefined;
  }

  headsAfter(seq: number): readonly Uint8Array[] {
    return this.#heads.slice(Math.max(0, seq + 1));
  }

  /** Whether the last head of this device's verified chain names a home (crypto objects spec, rule 265): the Sylo lives on a computer. */
  livesAtHome(): boolean {
    return this.#openedChain().home() !== null;
  }

  /**
   * Whether this build's core has `adoptPodLogin`, found once by a call that opens nothing (a seal that cannot be one): a core that has it refuses it, an older native one
   * answers a call it does not know. Any other throw is not an answer, and is asked again.
   */
  #adoptsPod(): boolean {
    if (this.#adoptPodKnown === undefined) {
      try {
        this.#holder.held.adoptPodLogin({ chain: this.#openedChain(), item: PROBE_ITEM, version: 1, sealed: new Uint8Array(1), now: this.#now() });
        this.#adoptPodKnown = true;
      } catch (error) {
        if (!isMissingCall(error)) {
          return false;
        }
        this.#adoptPodKnown = false;
      }
    }
    return this.#adoptPodKnown;
  }

  /** Whether the last head of this device's chain lists a current epoch of `scope`, which writers seal to (crypto objects spec, rule 24). */
  hasEpoch(scope: string): boolean {
    return this.#openedChain().currentEpoch(scope, this.#now()).ok;
  }

  /**
   * The scopes every account lists an epoch of that the last head of this device's chain lists none of, current or not, in scope order. Never
   * `vault`: the vault is added in a head of its own, with its security version (`headAddingVault`, rule 119), before its first record.
   */
  missingScopes(): readonly string[] {
    const listed = this.#openedChain().last().scopes;
    return GENESIS_SCOPES.filter((scope) => scope !== "vault" && !listed.some((entry) => entry.scope === scope));
  }

  /**
   * The next head of the account adding an epoch of `scope`, every other member as the last head has it, signed with the identity key (rules 55
   * and 61), and how to keep it once the backend stored it. Undefined when the core refuses it.
   */
  headAddingEpoch(scope: string): AddedHead | undefined {
    return this.headAddingEpochs([scope]);
  }

  /**
   * The next head of the account adding an epoch of each of `scopes`, each one past the newest the last head lists of it (1 for a scope it
   * lists none of), every other member as the last head has it, so no other scope's epochs change. Undefined when the core refuses it.
   */
  headAddingEpochs(scopes: readonly string[]): AddedHead | undefined {
    const last = this.#openedChain().last();
    const listed = this.#crypto.decodeObject("bundle", this.#heads.at(-1) ?? new Uint8Array());
    if (!listed.ok) {
      return undefined;
    }
    const now = this.#now();
    const kept = Array.isArray(listed.object.scopes) ? (listed.object.scopes as TapeMap[]) : [];
    const added = scopes.map((scope) => {
      const epoch = Math.max(0, ...last.scopes.filter((listedEpoch) => listedEpoch.scope === scope).map((listedEpoch) => listedEpoch.epoch)) + 1;
      return this.#holder.held.epochEntry({ scope, epoch, from: now - EPOCH_LEAD_MS });
    });
    const members: TapeMap = {
      ...nextHead(listed.object, { seq: last.seq + 1, account: last.account, prev: last.head, at: now }, undefined),
      scopes: [...kept, ...added].sort(scopeOrder),
    };
    const signed = this.#holder.held.signHead(members);
    if (!signed.ok) {
      return undefined;
    }
    return { head: signed.head, keep: () => this.#keepSigned(signed.head) };
  }

  /**
   * The head adding the vault to an account made before it (crypto objects spec, rule 119), made by the core: one epoch of `vault` more and
   * the vault's security version, every other member as the last head has it, no change statement. Undefined when the core refuses it, or
   * throws for a chain that has the vault already.
   */
  headAddingVault(): AddedHead | undefined {
    const now = this.#now();
    try {
      const signed = this.#holder.held.signVaultHead({ chain: this.#openedChain(), from: now - EPOCH_LEAD_MS, at: now });
      return signed.ok ? { head: signed.head, keep: () => this.#keepSigned(signed.head) } : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Drops each web entry past its `until` by this device's own clock in a head of its own, before any other head this device signs (crypto objects
   * spec, rules 251 and 257): without it a lapsed entry makes every later head `wrong_until`. The head, signed with the identity key and no
   * change statement, is stored with the backend and kept; the wraps of its new epochs are noted as owed (./devices/lapsed-wraps.ts) for the
   * next device that holds the routes to put them. Another device's head landing first is taken, and the chain looked at again. True when none
   * lapsed or the head went, false when it could not be signed or stored: the head after it is then refused as it was before.
   *
   * `retired` is left empty: a retired entry before its `until` blocks nothing, and the backend's word on who is retired is not taken to drop a
   * live computer. The time is this device's, never one the backend sent.
   */
  async dropLapsed(routes: LapseRoutes): Promise<boolean> {
    for (let attempt = 0; attempt < LAPSE_ATTEMPTS; attempt += 1) {
      const head = this.#lapsedHead();
      if (head === null) {
        return true;
      }
      if (head === undefined) {
        return false;
      }
      await oweWraps(this.#store, head).catch(() => undefined);
      const posted = await routes.post(head).catch((): "failed" => "failed");
      if (posted === "stored") {
        await this.#keepSigned(head);
        return true;
      }
      const chain = posted === "conflict" ? await routes.chain().catch(() => undefined) : undefined;
      if (chain === undefined || !(await this.adoptChain(chain))) {
        return false;
      }
    }
    return false;
  }

  /** `dropLapsed` through the backend `target` the flows that hold no routes of their own are given. */
  dropLapsedAt(target: BackendTarget): Promise<boolean> {
    return this.dropLapsed({
      post: async (head) => {
        const posted = await postHead(target, head);
        return posted === "stored" || posted === "conflict" ? posted : "failed";
      },
      chain: async () => fetchChain(target),
    });
  }

  /** The head dropping what lapsed (`null` when nothing did), or undefined when the core refused to sign it. */
  #lapsedHead(): Uint8Array | null | undefined {
    return lapsedOn(this.#holder, this.#openedChain(), this.#now());
  }

  /**
   * Takes the account's chain as the backend serves it, when it keeps this device's own last head: newer heads another device signed. Checked
   * in turn with the heads this device keeps, so a chain fetched before one of them is refused, never written over it.
   */
  adoptChain(heads: readonly Uint8Array[]): Promise<boolean> {
    return this.#inTurn(async () => {
      const last = this.#openedChain().last();
      const opened = this.#crypto.openChain({ heads: [...heads], pinned: { account: last.account, seq: last.seq, head: last.head } });
      if (!opened.ok) {
        // a newer head another device wrote that this build's core predates: nothing is kept, and the app says to update
        noteChainRefusal(opened.code);
        return false;
      }
      await this.#keepHeads(heads);
      return true;
    });
  }

  /** `plaintext` sealed authenticated to `scope`'s current epoch with `ctx`, as a record version is written; undefined when the core refuses. */
  #sealRecord(scope: string, ctx: Readonly<Record<string, string | number>>, plaintext: Uint8Array): Uint8Array | undefined {
    const sealed = this.#holder.held.seal({ chain: this.#openedChain(), scope, ctx, plaintext, now: this.#now() });
    return sealed.ok ? sealed.envelope : undefined;
  }

  /** Opens a record of `scope` sealed authenticated, as a device reads one in use (backend API spec, rule 32), or undefined when it doesn't open. */
  openRecord(scope: string, ctx: Readonly<Record<string, string | number>>, envelope: Uint8Array): Uint8Array | undefined {
    const opened = this.#holder.held.open({ chain: this.#openedChain(), scope, ctx, envelope, authenticated: true });
    return opened.ok ? opened.plaintext : undefined;
  }

  /**
   * This phone's notice keys for its iOS notification extension (crypto core `notice_keys`, backend API spec rule 109), sealed in the core to the
   * extension's key `noticePk`: the current `conversation` and `core` epochs, and each previous one for 75 minutes after a turn. `not_listed` once
   * the account's chain no longer lists this device (another device removed it), so the item is wiped, never rewritten; undefined for a dev
   * device, whose keys aren't the platform's, or when the core refuses otherwise.
   */
  sealNoticeKeys(noticePk: Uint8Array): Uint8Array | "not_listed" | undefined {
    const held = this.#holder.held;
    if (this.#kept.kind !== "platform" || !("sealNoticeKeys" in held)) {
      return undefined;
    }
    const sealed = held.sealNoticeKeys({ chain: this.#openedChain(), noticePk, now: this.#now() });
    if (sealed.ok) {
      return sealed.sealed;
    }
    return sealed.code === "wrong_device" ? "not_listed" : undefined;
  }

  /** Hears each time this device keeps newer heads of its account (one it signed, or a chain another device moved on); returns the stop. */
  onHeadsMoved(listener: () => void): () => void {
    this.#headsMoved.add(listener);
    return () => this.#headsMoved.delete(listener);
  }

  /** `plaintext` sealed for the on-device cache `slot` (./cache), to the `core` scope; undefined when the core refuses. */
  sealCache(slot: string, plaintext: Uint8Array): Uint8Array | undefined {
    return this.#sealRecord(CACHE_SCOPE, cacheContext(encodeBase64url(this.id), slot), plaintext);
  }

  /** What `sealCache` sealed for `slot`, or undefined when it doesn't open. */
  openCache(slot: string, envelope: Uint8Array): Uint8Array | undefined {
    return this.openRecord(CACHE_SCOPE, cacheContext(encodeBase64url(this.id), slot), envelope);
  }

  /**
   * `plaintext` sealed for `slot` of this phone's own store of chats (core/chats/chat-shelf.ts); undefined when the core refuses. `name` is the id the phone's
   * device had when the store was begun: a lock-out made here gives the device another, and what waits to be sent must still open.
   */
  sealChats(name: string, slot: string, plaintext: Uint8Array): Uint8Array | undefined {
    return this.#sealRecord(CHATS_SCOPE, cacheContext(name, slot), plaintext);
  }

  /** What `sealChats` sealed for `slot`, or undefined when it doesn't open. */
  openChats(name: string, slot: string, envelope: Uint8Array): Uint8Array | undefined {
    return this.openRecord(CHATS_SCOPE, cacheContext(name, slot), envelope);
  }

  /** Keeps `heads` in place of this device's: only inside a turn (`#inTurn`), which `adoptChain` and `#keepSigned` take. */
  async #keepHeads(heads: readonly Uint8Array[]): Promise<void> {
    await keep(this.#store, this.#slot, this.#kept, heads, this.#sentUnder);
    this.#heads = heads;
    this.#chain = undefined;
    for (const listener of [...this.#headsMoved]) {
      listener();
    }
  }

  /** Keeps `head`, which this device signed and the backend stored, after its last, in turn: once, when a chain adopted first holds it. */
  #keepSigned(head: Uint8Array): Promise<void> {
    return this.#inTurn(async () => {
      if (!this.#heads.some((held) => compareBytes(held, head) === 0)) {
        await this.#keepHeads([...this.#heads, head]);
      }
    });
  }

  /** Runs `change` of this device's heads once the one before it ended, however that ended. */
  #inTurn<T>(change: () => Promise<T>): Promise<T> {
    const next = this.#keeping.then(change, change);
    this.#keeping = next.catch(() => undefined);
    return next;
  }

  /** Moves this device's record to `slot`, which must hold none: one device's record is never written over another's. */
  async keepAt(slot: string): Promise<void> {
    if (slot === this.#slot) {
      return;
    }
    await refuseTaken(this.#store, slot);
    // The cache of a rotation this device keeps is copied first, then the device written, then the old device deleted: a stop at any
    // point leaves a device that opens, with its new key (which is kept by its tag, not its slot) still found and still its own.
    await copyRecord(this.#store, this.#slot, slot);
    await keep(this.#store, slot, this.#kept, this.#heads, this.#sentUnder);
    await this.#store.delete(this.#slot);
    this.#slot = slot;
  }

  /** The backend session this device's genesis was sent under, or undefined when it never was (or was refused for its identity, so it cannot have landed). */
  get sentUnder(): string | undefined {
    return this.#sentUnder;
  }

  /** Keeps in this device's record the session its genesis is sent under, before it is sent; undefined takes it back. */
  setSentUnder(sid: string | undefined): Promise<void> {
    return this.#inTurn(async () => {
      if (this.#sentUnder !== sid) {
        await keep(this.#store, this.#slot, this.#kept, this.#heads, sid);
        this.#sentUnder = sid;
      }
    });
  }

  /** Whether this device's account has heads past its genesis here, as one that joined it, moved or added an epoch has: it is in use. */
  get isPastGenesis(): boolean {
    return this.#heads.length > 1;
  }

  /**
   * What an approval card says, written here from its action object (client protocol, rule 96): undefined when the object doesn't decode or
   * names another account than this device's, a card this device can't read and signs nothing for.
   */
  readAction(action: string, accountLabel?: AccountLabel): ApprovalWords | undefined {
    const object = this.#ownAction(action);
    return object === undefined ? undefined : approvalWords(object.object, accountLabel);
  }

  /**
   * An approval of an approval card's action object (crypto objects spec, rule 77), in base64url, signed with this device's presence key after
   * the check it needs (Face ID, a fingerprint, the passcode), which says what it approves. For one use, from this device's clock until the
   * card's `expires` or a day, whichever comes first. Not signed for a card it can't read or one past its time, nor when the person cancels
   * the check or none is set up.
   */
  async signApproval(card: { readonly action: string; readonly expires: number }): Promise<ApprovalSigned> {
    const object = this.#ownAction(card.action);
    const now = this.#now();
    const exp = Math.min(card.expires, now + APPROVAL_MS);
    const words = object === undefined ? undefined : approvalWords(object.object);
    if (object === undefined || exp <= now) {
      return { ok: false, reason: "not_signed" };
    }
    const unmoved = this.#unmoved();
    if (unmoved !== undefined) {
      return { ok: false, reason: unmoved };
    }
    const members: TapeMap = { account: this.account(), bundle: this.#openedChain().last().head, action: object.id, count: 1, nbf: now, exp };
    const prompt = `Confirm it's you to let your Sylo ${words?.ask ?? "do this"}`;
    const signed = await this.#holder.presence("approval", members, prompt);
    if (signed.ok) {
      return { ok: true, approval: encodeBase64url(signed.signed) };
    }
    return signed.reason === "refused" ? { ok: false, reason: "not_signed" } : { ok: false, reason: unasked(signed.reason) };
  }

  /**
   * A raise of a connection's permissions (connectors spec, rule 90): the action object naming the classes wanted and the version they
   * replace, and its approval signed with this device's presence key after the check, which shows `ask.prompt`. For one use, ten minutes.
   * Not signed when the person cancels the check or none is set up, or while the keys are moving.
   */
  async signPermissions(ask: PermissionsAsk): Promise<PermissionsSigned> {
    const unmoved = this.#unmoved();
    if (unmoved !== undefined) {
      return { ok: false, reason: unmoved };
    }
    const action = this.#crypto.encodeObject("action", {
      kind: "app",
      account: this.account(),
      run: ask.requestId,
      idem: randomBytes(16),
      connection: ask.connection,
      app: ask.connector,
      tool: permissionsTool(ask.connector),
      version: PERMISSIONS_ACTION_VERSION,
      fields: permissionsActionFields(ask.offered, ask.wanted, ask.from, ask.label),
    });
    if (!action.ok) {
      return { ok: false, reason: "not_signed" };
    }
    const now = this.#now();
    const members: TapeMap = {
      account: this.account(),
      bundle: this.#openedChain().last().head,
      action: action.id,
      count: 1,
      nbf: now,
      exp: now + PERMISSIONS_APPROVAL_MS,
    };
    const signed = await this.#holder.presence("approval", members, ask.prompt);
    if (!signed.ok) {
      return { ok: false, reason: signed.reason === "refused" ? "not_signed" : unasked(signed.reason) };
    }
    return { ok: true, action: encodeBase64url(action.bytes), approval: encodeBase64url(signed.signed) };
  }

  /**
   * A connection's pre-approval (crypto objects spec, rule 220), signed with this device's presence key after the check, which shows
   * `ask.prompt`: from this device's clock for the days the person picked, naming the permissions version it read and the cap a day. Not
   * signed when the person cancels the check or none is set up, or while the keys are moving.
   */
  async signPreapproval(ask: PreapprovalAsk): Promise<PreapprovalSigned> {
    const unmoved = this.#unmoved();
    if (unmoved !== undefined) {
      return { ok: false, reason: unmoved };
    }
    const now = this.#now();
    const members: TapeMap = {
      account: this.account(),
      bundle: this.#openedChain().last().head,
      connection: ask.connection,
      perms: ask.perms,
      perDay: ask.perDay,
      nbf: now,
      exp: now + ask.days * DAY_MS,
    };
    const signed = await this.#holder.presence("preapproval", members, ask.prompt);
    if (!signed.ok) {
      return { ok: false, reason: signed.reason === "refused" ? "not_signed" : unasked(signed.reason) };
    }
    return { ok: true, preapproval: encodeBase64url(signed.signed) };
  }

  /**
   * A renewal of a pre-approval (rule 221), signed silently with this device's background key when a session opens with the person there:
   * from this device's clock for the pre-approval's own window, never past its ceiling. Not signed once the ceiling has passed.
   */
  async signPreapprovalRenewal(ask: RenewalAsk): Promise<RenewalSigned> {
    const unmoved = this.#unmoved();
    if (unmoved !== undefined) {
      return { ok: false, reason: unmoved };
    }
    const parent = decodeBase64url(ask.parent);
    const now = this.#now();
    const exp = Math.min(now + ask.period, ask.ceiling);
    if (parent === undefined || exp <= now) {
      return { ok: false, reason: "not_signed" };
    }
    const members: TapeMap = { account: this.account(), bundle: this.#openedChain().last().head, parent, nbf: now, exp };
    const signed = this.#holder.background("preapproval-renewal", members);
    return signed.ok ? { ok: true, renewal: encodeBase64url(signed.signed) } : { ok: false, reason: "not_signed" };
  }

  /**
   * A routine intent for a routine card (client protocol, rule 113), signed with this device's presence key after the check it needs. The
   * card's schedule as it is, each of its scopes at its current epoch, from this device's clock for 400 days, its budgets as the key release
   * spec's rule 16 says; for a new routine, an id of 16 random bytes that never starts with `-`, which the command line reads as a flag.
   */
  async signRoutine(card: RoutineAsk): Promise<RoutineSigned> {
    const refused = this.#routineRefusal(card);
    if (refused !== undefined) {
      return { ok: false, code: refused };
    }
    const chain = this.#openedChain();
    const now = this.#now();
    const scopes: { scope: string; epoch: number }[] = [];
    for (const scope of card.scopes) {
      const current = chain.currentEpoch(scope, now);
      if (!current.ok) {
        return current;
      }
      scopes.push({ scope, epoch: current.epoch });
    }
    const exp = now + ROUTINE_MS;
    // The allowances this device showed, named by their object's id (crypto objects spec, rule 217): one it can't read signs nothing.
    const allowed = card.allow === undefined ? undefined : this.#allowancesObject(card.allow);
    if (allowed !== undefined && !allowed.ok) {
      return { ok: false, code: allowed.code };
    }
    const releases = Math.min(MAX_RELEASES, card.schedule.at.length * Math.ceil((exp - now) / DAY_MS) + 1);
    const routine = card.routine ?? drawId(randomBytes);
    const schedule: TapeMap = {
      tz: card.schedule.tz,
      at: [...card.schedule.at],
      ...(card.schedule.days === undefined ? {} : { days: [...card.schedule.days] }),
      ...(card.schedule.dates === undefined ? {} : { dates: [...card.schedule.dates] }),
    };
    const members: TapeMap = {
      kind: "routine",
      account: this.account(),
      bundle: chain.last().head,
      // In scope order (crypto objects spec, rule 44): a card's names are, and `logins` goes among them.
      scopes: scopes.sort(scopeOrder),
      nbf: now,
      exp,
      reads: Math.min(MAX_READS, READS_PER_RELEASE * releases),
      releases,
      routine,
      schedule,
      ...(allowed === undefined ? {} : { ext: { allow: allowed.id } }),
    };
    if (card.look === true) {
      return this.#signLook(members, routine);
    }
    const signed = await this.#holder.presence("intent", members, routinePrompt());
    if (!signed.ok) {
      return { ok: false, code: signed.reason === "refused" ? signed.code : unasked(signed.reason) };
    }
    return this.#signedRoutine(signed.signed, routine);
  }

  /**
   * A task intent for a `task_key` request (client protocol, rule 1022; crypto objects spec, rule 67), signed with this device's presence key after the check, which
   * names the task. Exactly the request's scopes, each at its current epoch, and only the four a task may name; from now for `days` (at most 31); `signed.routine` is the task's id.
   */
  async signTask(ask: TaskAsk): Promise<RoutineSigned> {
    const unmoved = this.#unmoved();
    if (unmoved !== undefined) {
      return { ok: false, code: unmoved };
    }
    if (
      !/^[A-Za-z0-9_-]{22}$/.test(ask.task) ||
      ask.scopes.length === 0 ||
      new Set(ask.scopes).size !== ask.scopes.length ||
      !ask.scopes.every((scope) => TASK_SCOPES.has(scope))
    ) {
      return { ok: false, code: "invalid_scopes" };
    }
    const chain = this.#openedChain();
    const now = this.#now();
    const scopes: { scope: string; epoch: number }[] = [];
    for (const scope of ask.scopes) {
      const current = chain.currentEpoch(scope, now);
      if (!current.ok) {
        return current;
      }
      scopes.push({ scope, epoch: current.epoch });
    }
    const members: TapeMap = {
      kind: "task",
      account: this.account(),
      bundle: chain.last().head,
      scopes: scopes.sort(scopeOrder),
      nbf: now,
      exp: now + Math.min(ask.days, TASK_MAX_DAYS) * DAY_MS,
      reads: Math.min(MAX_READS, READS_PER_RELEASE * TASK_RELEASES),
      releases: TASK_RELEASES,
      task: ask.task,
    };
    const signed = await this.#holder.presence("intent", members, taskPrompt(ask.title, Math.min(ask.days, TASK_MAX_DAYS), ask.scopes));
    if (!signed.ok) {
      return { ok: false, code: signed.reason === "refused" ? signed.code : unasked(signed.reason) };
    }
    return this.#signedRoutine(signed.signed, ask.task);
  }

  /**
   * Why a routine ask is turned away before any key is touched, or none: this device has moved, or the ask says `look` and does not read as a look routine. The core refuses
   * the second too, but the background key is never asked for a routine that could act.
   */
  #routineRefusal(card: RoutineAsk): string | undefined {
    const unmoved = this.#unmoved();
    if (unmoved !== undefined) {
      return unmoved;
    }
    return card.look === true && !isLookShaped({ allow: card.allow, skills: undefined, scopes: card.scopes }) ? "invalid_object" : undefined;
  }

  /** A look routine's intent, signed with the background key and no check of the person (crypto objects spec, rules 32 and 67): no allowances, and only `ext` `!look`. */
  #signLook(members: TapeMap, routine: string): RoutineSigned {
    const signed = this.#holder.background("intent", { ...members, ext: { "!look": true } });
    return signed.ok ? this.#signedRoutine(signed.signed, routine) : signed;
  }

  /**
   * What a routine card's allowances object says (crypto objects spec, rule 216), decoded here: each allowance as a value, or undefined for an
   * object that doesn't decode or holds one this build can't read, which the card shows as unreadable and this device signs nothing for.
   */
  readAllowances(allow: string): readonly RoutineAllowance[] | undefined {
    const decoded = this.#allowancesObject(allow);
    const listed = decoded.ok ? decoded.allow : undefined;
    const read = listed?.map((each) => routineAllowanceSchema.safeParse(each).data);
    return read === undefined || read.some((each) => each === undefined) ? undefined : (read as RoutineAllowance[]);
  }

  #allowancesObject(
    allow: string,
  ): { readonly ok: true; readonly id: Uint8Array; readonly allow: readonly unknown[] } | { readonly ok: false; readonly code: string } {
    const decoded = this.#crypto.decodeObject("allowances", decodeBase64url(allow) ?? new Uint8Array());
    if (!decoded.ok) {
      return decoded;
    }
    const listed = decoded.object.allow;
    return Array.isArray(listed) ? { ok: true, id: decoded.id, allow: listed } : { ok: false, code: "invalid_object" };
  }

  /**
   * A renewal of `listed`'s root (key release spec, rule 40), signed silently with the background key: for each scope its newest intent names,
   * every epoch this device's last head lists at or above the highest that intent names, from this device's clock to the root's end.
   */
  signRenewal(listed: ListedRoutine): RoutineSigned {
    const parent = decodeBase64url(listed.root);
    const now = this.#now();
    if (parent === undefined || listed.exp <= now) {
      return { ok: false, code: "expired" };
    }
    const last = this.#openedChain().last();
    const scopes: { scope: string; epoch: number }[] = [];
    for (const scope of new Set(listed.scopes.map((named) => named.scope))) {
      const highest = Math.max(...listed.scopes.filter((named) => named.scope === scope).map((named) => named.epoch));
      const epochs = last.scopes.filter((entry) => entry.scope === scope && entry.epoch >= highest).map((entry) => ({ scope, epoch: entry.epoch }));
      if (epochs.length === 0) {
        return { ok: false, code: "no_current_epoch" };
      }
      scopes.push(...epochs);
    }
    const members: TapeMap = {
      kind: "renewal",
      account: this.account(),
      bundle: last.head,
      scopes: scopes.sort((a, b) => scopeOrder(a, b)),
      nbf: now,
      exp: listed.exp,
      parent,
    };
    const signed = this.#holder.background("intent", members);
    return signed.ok ? this.#signedRoutine(signed.signed, listed.routine) : signed;
  }

  /** Whether this device's last head lists an epoch of one of `listed`'s scopes newer than every one its newest intent names (rule 40). */
  needsRenewal(listed: ListedRoutine): boolean {
    const last = this.#openedChain().last();
    return listed.scopes.some(({ scope }) => {
      const highest = Math.max(...listed.scopes.filter((named) => named.scope === scope).map((named) => named.epoch));
      return last.scopes.some((entry) => entry.scope === scope && entry.epoch > highest);
    });
  }

  /** The deposit of a routine intent or renewal this device signed, sealed to the key-release Worker's recipient `recipient` (rule 38). */
  deposit(intent: Uint8Array, recipient: Uint8Array): Uint8Array | undefined {
    const made = this.#holder.held.deposit({ keyreleasePk: recipient, intent });
    return made.ok ? made.deposit : undefined;
  }

  /**
   * A cancel statement naming a routine, or one routine intent by its id (crypto objects spec, rule 97), signed silently with the background
   * key: cancelling only narrows. Undefined when the core refuses it.
   */
  signCancel(target: { readonly routine: string } | { readonly intent: Uint8Array }): Uint8Array | undefined {
    const members: TapeMap = { account: this.account(), bundle: this.#openedChain().last().head, ...target, at: this.#now() };
    const signed = this.#holder.background("cancel", members);
    if (signed.ok && "intent" in target) {
      this.#cancels.record(target.intent);
    }
    return signed.ok ? signed.signed : undefined;
  }

  /** Whose a kept cancel statement is and whether its signer is still listed, read against this device's own chain; undefined for bytes that are no statement. */
  readCancel(statement: Uint8Array): { readonly isOwn: boolean; readonly isSignerListed: boolean } | undefined {
    const decoded = this.#crypto.decodeObject("cancel", statement);
    if (!decoded.ok) {
      return undefined;
    }
    const { account, by } = decoded.object;
    const last = this.#openedChain().last();
    return {
      isOwn: account instanceof Uint8Array && compareBytes(account, last.account) === 0,
      isSignerListed: by instanceof Uint8Array && last.devices.some((listed) => listed.keys.some((key) => compareBytes(key.kid, by) === 0)),
    };
  }

  #signedRoutine(intent: Uint8Array, routine: string): RoutineSigned {
    const decoded = this.#crypto.decodeObject("intent", intent);
    return decoded.ok ? { ok: true, routine, intent, id: decoded.id } : decoded;
  }

  /** The action object `action` carries, decoded with its id, when it is this device's own account's. */
  #ownAction(action: string): { readonly object: TapeMap; readonly id: Uint8Array } | undefined {
    const bytes = decodeBase64url(action);
    const decoded = bytes === undefined ? undefined : this.#crypto.decodeObject("action", bytes);
    if (decoded === undefined || !decoded.ok) {
      return undefined;
    }
    const account = decoded.object.account;
    return account instanceof Uint8Array && compareBytes(account, this.account()) === 0 ? { object: decoded.object, id: decoded.id } : undefined;
  }

  async logEntry(intent: Uint8Array, at: number, pin?: LogHead): Promise<Uint8Array | undefined> {
    const entry = await this.#holder.logEntry({ chain: () => this.#openedChain(), intent, at, now: () => this.#now() }, pin);
    return entry.ok ? entry.envelope : undefined;
  }

  /** What reading the Unlock Log needs of the core, with the key set this build carries for checking receipts (backend API spec, rule 72). */
  logReader(keySet: KeySet | undefined): LogReader {
    return coreLogReader({ crypto: this.#crypto, device: this.#holder.held, chain: () => this.#openedChain(), keySet });
  }

  requestProof(request: { readonly method: string; readonly target: string; readonly body: Uint8Array; readonly account: Uint8Array }): Uint8Array {
    const signed = this.#holder.background("request-proof", this.#proofMembers(request));
    if (!signed.ok) {
      throw new DeviceUnavailable(`the crypto core refused a request proof: ${signed.code}`);
    }
    return signed.signed;
  }

  /** `requestProof` with the signature made off the JavaScript thread: the proof's members are fixed when it is called, not when the key answers. */
  async requestProofAsync(request: {
    readonly method: string;
    readonly target: string;
    readonly body: Uint8Array;
    readonly account: Uint8Array;
  }): Promise<Uint8Array> {
    const signed = await this.#holder.backgroundAsync("request-proof", this.#proofMembers(request));
    if (!signed.ok) {
      throw new DeviceUnavailable(`the crypto core refused a request proof: ${signed.code}`);
    }
    return signed.signed;
  }

  #proofMembers(request: { readonly method: string; readonly target: string; readonly body: Uint8Array; readonly account: Uint8Array }): TapeMap {
    const digest = this.#crypto.requestDigest({ method: request.method, target: request.target, body: request.body });
    return { account: request.account, bundle: this.#openedChain().last().head, request: digest, at: Date.now() };
  }

  /**
   * A request proof signed with this device's presence key, after the check it needs, which shows `prompt`, or under an approval's check:
   * what asking for the account's deletion and cancelling it take (backend API spec, rules 118 and 119), and an approval (rule 136). Why
   * not, otherwise: the person cancelled the check (`cancelled`), none is set up (`unavailable`), a phone's dev device not moved yet
   * (`keys_moving`), or the core's code.
   */
  async presenceRequestProof(
    request: { readonly method: string; readonly target: string; readonly body: Uint8Array },
    asked: string | PresenceCheck,
  ): Promise<{ readonly ok: true; readonly proof: Uint8Array } | { readonly ok: false; readonly reason: string }> {
    const unmoved = this.#unmoved();
    if (unmoved !== undefined) {
      return { ok: false, reason: unmoved };
    }
    const digest = this.#crypto.requestDigest({ method: request.method, target: request.target, body: request.body });
    const members = { account: this.account(), bundle: this.#openedChain().last().head, request: digest, at: this.#now() };
    const signed = await this.#holder.presence("request-proof", members, asked);
    if (signed.ok) {
      return { ok: true, proof: signed.signed };
    }
    return { ok: false, reason: signed.reason === "refused" ? signed.code : unasked(signed.reason) };
  }

  /** The statement's type and the core's members for `ask`, whose common members are `base`. */
  #lockMembers(
    ask: LockStatementAsk,
    base: { account: Uint8Array; bundle: Uint8Array; device: Uint8Array; lock: Uint8Array; kid: Uint8Array; nbf: number; exp: number },
    naming: Naming,
  ): ["lock-open" | "lock-put" | "lock-pw", ReturnType<SyloCrypto["lockOpenMembers"]>] {
    switch (ask.kind) {
      case "open": {
        const named = naming.proven === undefined ? { activation: ask.activation } : { proven: naming.proven };
        return ["lock-open", this.#crypto.lockOpenMembers({ ...base, items: ask.items, work: ask.work, ...named })];
      }
      case "put":
        return ["lock-put", this.#crypto.lockPutMembers({ ...base, items: ask.items })];
      default:
        return [
          "lock-pw",
          this.#crypto.lockPwMembers({
            ...base,
            op: ask.kind,
            seq: ask.seq,
            generation: ask.generation,
            ...(ask.request === undefined ? {} : { request: ask.request }),
          }),
        ];
    }
  }

  /** The crypto core this device runs, for the Locked folder's own seals and password steps (features/library/locked): every keyed operation stays in it. */
  lockCrypto(): SyloCrypto {
    return this.#crypto;
  }

  /**
   * The lock's vault item (crypto objects spec, rule 303): the lock's id, key id and secret sealed for the person's full devices, so a second one can make its own copy behind
   * its own check. It goes through here and never `vaultKeys().openVault`, whose screens refuse the kind. The secret is wiped by the caller.
   */
  sealLockItem(input: {
    readonly id: string;
    readonly version: number;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly ls: Uint8Array;
    readonly now: number;
  }) {
    const contents = { kind: "lock" as const, lock: input.lock, kid: input.kid, ls: input.ls };
    return this.#holder.held.sealVaultItem({ chain: this.#openedChain(), id: input.id, version: input.version, contents, now: input.now });
  }

  /** Opens a lock item the vault holds: its id, key id and secret, or undefined for any record that isn't one this device can read. */
  openLockItem(
    record: { readonly id: string; readonly version: number },
    envelope: Uint8Array,
  ): { readonly lock: Uint8Array; readonly kid: Uint8Array; readonly ls: Uint8Array } | undefined {
    const opened = refusedOnThrow(() =>
      this.#holder.held.openVaultItem({ chain: this.#openedChain(), kind: "lock", id: record.id, version: record.version, seen: null, envelope }),
    );
    if (!opened.ok) {
      return undefined;
    }
    const { item } = opened;
    return item.kind === "lock" ? { lock: item.lock, kid: item.kid, ls: item.ls } : undefined;
  }

  /** The proof a request to the backend needs, made for this device (the lock item's records are written and read like the vault's own). */
  lockRequestProof(request: { readonly method: string; readonly target: string; readonly body: Uint8Array }): Uint8Array {
    return this.requestProof({ ...request, account: this.account() });
  }

  /**
   * The alias of the presence key whose check guards Locked on this device, or undefined where there is none: a dev device, keys moving, keys the platform made in software (a computer
   * with no secure hardware for them, an emulator's: their "check" is the app's own and stops no local process, spec 2.3.6.9), a key that asks nobody, or one that stopped opening.
   */
  presenceAlias(): string | undefined {
    const found = this.#lockPresence();
    return found.ok ? found.alias : undefined;
  }

  /**
   * Whether this device can sign for Locked, the one answer the offer of Locked's set-up, its custody's `available`, and `signLock`'s refusal all read: `ok` exactly when `presenceAlias` names a
   * key, else the one reason (spec 2.3.9). `invalidated` is what a signature found once the screen lock or biometrics changed under the key, kept until the app starts again.
   */
  locksWithCheck(): LockSigner {
    const found = this.#lockPresence();
    return found.ok ? { ok: true } : { ok: false, why: found.why };
  }

  #lockPresence(): { readonly ok: true; readonly alias: string } | { readonly ok: false; readonly why: LockWhy } {
    const unmoved = this.#unmoved();
    if (unmoved !== undefined) {
      return { ok: false, why: unmoved === "unavailable" ? "no_lock" : "keys_moving" };
    }
    const { tag } = this.#holder;
    const role = this.#holder.presenceRole();
    const kept = this.#kept;
    if (tag === undefined || kept.kind !== "platform" || kept.level === "software") {
      return { ok: false, why: "no_hardware" };
    }
    if (role === undefined) {
      return { ok: false, why: "no_lock" };
    }
    if (this.#lockInvalid) {
      return { ok: false, why: "invalidated" };
    }
    const alias = keyAlias(tag, role);
    return kept.keys.asksPerson?.(alias) === false ? { ok: false, why: "asks_nobody" } : { ok: true, alias };
  }

  /** One check of the person for a Locked answer's two presence-gated steps (the copy's, then the statement's), where the platform can share it; each asks on its own otherwise. */
  lockCheck(prompt: string): PresenceCheck {
    return this.#holder.check(prompt, LOCKED_ANSWER);
  }

  /**
   * A Locked statement (crypto objects spec, rules 305 and 306): the core builds its members from this device's chain and id, and this device's presence key signs it only
   * after the check which shows `prompt`, called from here and nowhere else, so no statement exists that a check did not just pass. Why not otherwise: `cancelled`, `failed` (the check
   * was shown and not passed), `invalidated` (the keys stopped opening), `unavailable` (no activity to ask in), a `LockWhy` where this device can't sign for Locked, or the core's code.
   */
  async signLock(
    ask: LockStatementAsk,
    prompt: string | PresenceCheck,
  ): Promise<{ readonly ok: true; readonly statement: Uint8Array; readonly proven?: ProvenActivation } | { readonly ok: false; readonly reason: string }> {
    // The one boundary for Locked's statements: a key that is software-level or asks nobody never signs one, and nothing is asked of the person first.
    const locks = this.locksWithCheck();
    if (!locks.ok) {
      return { ok: false, reason: locks.why };
    }
    const base = {
      account: this.account(),
      bundle: this.#openedChain().last().head,
      device: this.#holder.id,
      lock: ask.lock,
      kid: ask.kid,
      nbf: ask.nbf,
      exp: ask.exp,
    };
    // An opening names the activation its releases are sealed to: on a proven connection the one its proofs proved last (crypto objects spec, rule 369),
    // given back for the releases, and none before one is proven. No other statement names an activation.
    const naming = ask.kind === "open" ? this.#naming() : {};
    if (naming === undefined) {
      return { ok: false, reason: "no_connection" };
    }
    const [type, made] = this.#lockMembers(ask, base, naming);
    if (!made.ok) {
      return { ok: false, reason: made.code };
    }
    const signed = await this.#holder.presence(type, made.members as TapeMap, prompt, naming);
    if (signed.ok) {
      return { ok: true, statement: signed.signed, ...(naming.proven === undefined ? {} : { proven: naming.proven }) };
    }
    if (signed.reason === "invalidated") {
      this.#lockInvalid = true;
    }
    return { ok: false, reason: signed.reason === "refused" ? signed.code : signed.reason };
  }

  /**
   * Which check of the person this device has (crypto objects spec, rules 31 and 250): `biometric` while the phone's biometrics are set up,
   * `passkey` when only the passcode key can sign and the computer says it is kept in secure hardware behind the system's own user
   * verification (a Windows PC's TPM key behind Windows Hello; the key's role stays `passcode`), `passcode` for any other passcode key, or
   * `none` for a dev device, whose software key asks nobody, and a phone's dev device not moved yet.
   */
  presenceClass(): PresenceClass {
    const role = this.#unmoved() === undefined ? this.#holder.presenceRole() : undefined;
    if (role === "biometric") {
      return "biometric";
    }
    if (role === "passcode") {
      return this.#holder.userVerified() ? "passkey" : "passcode";
    }
    return "none";
  }

  /**
   * Checks the person with the biometric presence key, showing `prompt` (crypto objects spec, rule 127): the key signs a request proof for a
   * target no route serves, over a body of fresh random bytes, which the core checks and which is dropped at once. It binds nothing: only this
   * device seals, so the check is this device's own gate.
   */
  async checkBiometric(prompt: string): Promise<BiometricCheck> {
    if (this.#unmoved() !== undefined) {
      return "unavailable";
    }
    const digest = this.#crypto.requestDigest({ method: "POST", target: BIOMETRIC_CHECK_TARGET, body: randomBytes(16) });
    const members = { account: this.account(), bundle: this.#openedChain().last().head, request: digest, at: this.#now() };
    const signed = await this.#holder.biometric("request-proof", members, prompt);
    if (signed.ok) {
      return "passed";
    }
    return signed.reason === "cancelled" || signed.reason === "failed" ? signed.reason : "unavailable";
  }

  /**
   * Checks the person with the phone's own check through the passcode key (a fingerprint or face enrolled after this device was made, or the
   * device credential), showing `prompt`: for what is shown on this screen when the biometric key is absent or stopped opening. Like
   * `checkBiometric` it binds nothing. `unavailable` where this device has no passcode key that asks a person.
   */
  async checkCredential(prompt: string): Promise<BiometricCheck> {
    if (this.#unmoved() !== undefined) {
      return "unavailable";
    }
    const digest = this.#crypto.requestDigest({ method: "POST", target: BIOMETRIC_CHECK_TARGET, body: randomBytes(16) });
    const members = { account: this.account(), bundle: this.#openedChain().last().head, request: digest, at: this.#now() };
    const signed = await this.#holder.credential("request-proof", members, prompt);
    if (signed.ok) {
      return "passed";
    }
    return signed.reason === "cancelled" || signed.reason === "failed" ? signed.reason : "unavailable";
  }

  /**
   * The check rule 127 asks before this device seals a vault item (a saved login, a seed), of the class `presenceClass` names: the biometric
   * check for `biometric`, and for `passkey` the passcode key alone, after the system's own user verification (Windows Hello). `unavailable` for
   * `passcode` and `none`, with nothing asked of the person. Signs nothing anyone else reads, binds nothing, and is never a card's approval or
   * a purchase approval (`approvePurchase`), which the presence key signs.
   */
  async checkFill(prompt: string): Promise<BiometricCheck> {
    const presence = this.presenceClass();
    if (presence === "biometric") {
      return this.checkBiometric(prompt);
    }
    return presence === "passkey" ? this.checkCredential(prompt) : "unavailable";
  }

  /**
   * What the vault asks of this device (core/vault/keys.ts): the crypto core's vault operations on this device's chain and keys. Sealing and
   * opening throw before the vault is added (no spec code fits), which the vault never asks for, as it reads `security()` first; a throw is
   * answered as the core's refusal all the same. Labels, a saved login's seal and a seed's code come from the core with no password or secret
   * in them; a seed is sealed from its key URI's text inside the core, and an export file read there from its path.
   */
  vaultKeys(): VaultKeys {
    const chain = () => this.#openedChain();
    const held = () => this.#holder.held;
    return {
      security: () => chain().vaultSecurity(),
      headAddingVault: () => this.headAddingVault(),
      dropLapsedAt: (target) => this.dropLapsedAt(target),
      adoptChain: (heads) => this.adoptChain(heads),
      loginsEpoch: (now) => {
        const current = chain().currentEpoch("logins", now);
        return current.ok ? current.epoch : undefined;
      },
      headAddingLogins: () => this.headAddingEpoch("logins"),
      // One call of the core opens the login and seals its pod copy to the `logins` epoch (rule 300); the epoch named is the one the same clock gives.
      sealPodLogin: ({ record, seen, envelope, neverFill, now }) =>
        refusedOnThrow(() => {
          const sealed = held().sealPodLogin({ chain: chain(), id: record.id, version: record.version, seen: seen ?? null, envelope, neverFill, at: now });
          const epoch = chain().currentEpoch("logins", now);
          if (!sealed.ok) {
            return sealed;
          }
          return epoch.ok ? { ...sealed, epoch: epoch.epoch } : { ok: false, code: "no_current_epoch" };
        }),
      // One call of the core opens the pod's copy and writes the vault record of the login (rule 362): only the record's envelope comes back. A phone's native module made
      // before the operation answers a call it does not know, which is `unsupported` here and not a failure.
      adoptPodLogin: ({ item, version, sealed, now }) => {
        try {
          return held().adoptPodLogin({ chain: chain(), item, version, sealed, now });
        } catch (error) {
          return isMissingCall(error) ? { ok: false, code: "unsupported" } : thrown(error);
        }
      },
      canAdoptPod: () => this.#adoptsPod(),
      sealVault: ({ id, version, contents, now }) => refusedOnThrow(() => held().sealVaultItem({ chain: chain(), id, version, contents, now })),
      openVault: (record, seen, envelope) => {
        const { kind } = record;
        // A seed's record never opens whole: its secret doesn't come back once sealed (crypto objects spec, rule 179).
        if (kind === "otp") {
          return { ok: false, code: "wrong_context" };
        }
        return refusedOnThrow(() => {
          const opened = held().openVaultItem({ chain: chain(), kind, id: record.id, version: record.version, seen: seen ?? null, envelope });
          // A record the Vault lists is a login or a never-fill site, so a lock item here is a mismatch: refused, and its secret wiped, never handed to a Vault screen.
          if (!opened.ok) {
            return opened;
          }
          const { item } = opened;
          if (item.kind === "lock") {
            item.ls.fill(0);
            return { ok: false as const, code: "wrong_context" as const };
          }
          return { ...opened, item };
        });
      },
      openLabels: (record, seen, envelope) => {
        const { kind } = record;
        if (kind === "otp") {
          return { ok: false, code: "wrong_context" };
        }
        return refusedOnThrow(() => held().openVaultLabels({ chain: chain(), kind, id: record.id, version: record.version, seen: seen ?? null, envelope }));
      },
      sealSaved: ({ record, seen, envelope, key, run, fill, field, origin, top, exp, now }) =>
        refusedOnThrow(() =>
          held().sealLoginFill({
            chain: chain(),
            id: record.id,
            version: record.version,
            seen: seen ?? null,
            envelope,
            key,
            run,
            fill,
            field,
            origin,
            top,
            exp,
            now,
          }),
        ),
      checkFillKey: (key, run) => {
        const checked = this.#crypto.checkFillKey({ key, run });
        return checked.ok ? { ok: true, run: checked.run } : checked;
      },
      sealFill: (input) => this.#crypto.sealFill(input),
      // The grants this phone ended count here: the edge ends such a grant's connection, but the edge is not what this check trusts, and the
      // session key can sign a fresh key until the grant ends. Refused while the phone's own list is unread.
      verifyHostFillKey: ({ grant, signed, run, now }) =>
        refusedOnThrow(() => {
          const cancelled = this.#cancels.records();
          if (cancelled === undefined) {
            return { ok: false, code: "unavailable" };
          }
          const verified = chain().verifyHostFillKey({ intent: grant, now, cancelled, signed, run });
          return verified.ok
            ? { ok: true, key: verified.key, label: this.#chromeNames.get(encodeBase64url(verified.grant.id)) ?? verified.grant.label }
            : verified;
        }),
      readKeyUri: (text) => refusedOnThrow(() => this.#crypto.readKeyUri({ text })),
      sealSeed: ({ id, version, text, choices, now }) => refusedOnThrow(() => held().sealOtp({ chain: chain(), id, version, text, choices, now })),
      openSeedLabels: (record, seen, envelope) =>
        refusedOnThrow(() => held().openOtpLabels({ chain: chain(), id: record.id, version: record.version, seen: seen ?? null, envelope })),
      sealSeedCode: ({ record, seen, envelope, key, run, fill, field, origin, top, now }) =>
        refusedOnThrow(() =>
          held().sealOtpFill({ chain: chain(), id: record.id, version: record.version, seen: seen ?? null, envelope, key, run, fill, field, origin, top, now }),
        ),
      // the device's own clock: a caller cannot ask for another time (rule 229)
      showSeedCode: ({ record, seen, envelope }) =>
        refusedOnThrow(() => held().showOtpCode({ chain: chain(), id: record.id, version: record.version, seen: seen ?? null, envelope, now: this.#now() })),
      allowOrigin: ({ record, seen, envelope, origin, scope, now }) => {
        const { kind } = record;
        if (kind !== "login" && kind !== "otp") {
          return { ok: false, code: "invalid_object" };
        }
        return refusedOnThrow(() =>
          held().allowOrigin({ chain: chain(), kind, id: record.id, version: record.version, seen: seen ?? null, envelope, origin, scope, now }),
        );
      },
      loginMatch: (input) => refusedOnThrow(() => this.#crypto.loginMatch(input)),
      registrableDomain: (host) => refusedOnThrow(() => this.#crypto.registrableDomain(host)),
      importLogins: ({ file, held: logins, neverFill, now }) =>
        refusedOnThrow(() => held().importLogins({ chain: chain(), file, held: logins, neverFill, now })),
      requestProof: (request) => this.requestProof({ ...request, account: this.account() }),
      account: () => this.account(),
      family: () => this.#holder.kind,
      presence: () => this.presenceClass(),
      checkBiometric: (prompt) => this.checkBiometric(prompt),
      checkFill: (prompt) => this.checkFill(prompt),
      checkCredential: (prompt) => this.checkCredential(prompt),
    };
  }

  /**
   * What the card store asks of this device (core/vault/card-keys.ts): the crypto core's card operations on this device's chain and keys. A
   * card's labels come from the core with no number or address in them; a purchase's approval is signed with the presence key; and
   * only a phone's platform device sends a card, from its core's own HTTPS client, with the code held in the core.
   */
  cardKeys(): CardKeys {
    const chain = () => this.#openedChain();
    const held = () => this.#holder.held;
    return {
      sealCard: ({ id, version, contents, now }) => refusedOnThrow(() => held().sealCard({ chain: chain(), id, version, contents, now })),
      openCardLabels: (record, seen, envelope) =>
        refusedOnThrow(() => held().openCardLabels({ chain: chain(), id: record.id, version: record.version, seen: seen ?? null, envelope })),
      openCard: (record, seen, envelope) =>
        refusedOnThrow(() => held().openCard({ chain: chain(), id: record.id, version: record.version, seen: seen ?? null, envelope })),
      cardAction: ({ request, card, exp }) => refusedOnThrow(() => held().cardAction({ chain: chain(), request, card, exp })),
      approvePurchase: (input) => this.#approvePurchase(input),
      holdCode: (code) => {
        if (!this.#sendsCards()) {
          throw new DeviceUnavailable("this device sends no card");
        }
        const hold = this.#crypto.holdCardCode(code);
        const handle: HeldCode = { drop: () => hold.drop() };
        this.#cardCodes.set(handle, hold);
        return handle;
      },
      payWithCard: async ({ action, approval, code, recogniser, request, now, record, seen, envelope }) => {
        const device = this.#holder.held;
        const hold = this.#cardCodes.get(code);
        if (!this.#sendsCards() || !("payWithCard" in device) || hold === undefined) {
          code.drop();
          return { ok: false, code: "unavailable" };
        }
        return refusedOnReject(() =>
          device.payWithCard({
            chain: chain(),
            action,
            approval,
            code: hold,
            recogniser: recogniser as unknown as TapeMap,
            request,
            id: record.id,
            version: record.version,
            seen: seen ?? null,
            envelope,
            now,
          }),
        );
      },
      sendsCards: () => this.#sendsCards(),
      requestProof: (request) => this.requestProof({ ...request, account: this.account() }),
      account: () => this.account(),
      family: () => this.#holder.kind,
      presence: () => this.#cardPresence(),
      checkBiometric: (prompt) => this.checkBiometric(prompt),
      checkCredential: (prompt) => this.checkCredential(prompt),
    };
  }

  /**
   * The check a purchase's approval is made with (crypto objects spec, rule 155): this device's presence class where its key asks the person
   * itself, and `none` for keys kept in software (an entry marked `soft` or `dev`, rules 244 and 245) or a key that asks nobody, as your Sylo
   * takes no approval of theirs.
   */
  #cardPresence(): PresenceClass {
    const { tag } = this.#holder;
    const role = this.#holder.presenceRole();
    const kept = this.#kept;
    if (this.#unmoved() !== undefined || tag === undefined || role === undefined || kept.kind !== "platform" || kept.level === "software") {
      return "none";
    }
    return kept.keys.asksPerson?.(keyAlias(tag, role)) === false ? "none" : this.presenceClass();
  }

  /** Whether this device sends a card: a phone's platform device whose keys are in its hardware (crypto objects spec, rule 161). */
  #sendsCards(): boolean {
    return this.#holder.kind === "platform" && this.#unmoved() === undefined;
  }

  /**
   * An approval of a purchase from the card store (crypto objects spec, rule 154), signed with this device's presence key after its check, as
   * any approval is (Face ID, a fingerprint or the passcode): for one payment, from this device's clock until `exp`. None where the key asks
   * nobody (`#cardPresence`).
   */
  async #approvePurchase(input: { readonly id: Uint8Array; readonly exp: number; readonly prompt: string }): Promise<PurchaseSigned> {
    if (this.#cardPresence() === "none") {
      return { ok: false, reason: "unavailable" };
    }
    const now = this.#now();
    const members: TapeMap = { account: this.account(), bundle: this.#openedChain().last().head, action: input.id, count: 1, nbf: now, exp: input.exp };
    const signed = await this.#holder.presence("approval", members, input.prompt);
    if (signed.ok) {
      return { ok: true, approval: signed.signed };
    }
    if (signed.reason === "refused") {
      return { ok: false, reason: "refused", code: signed.code };
    }
    // a card's approval has no word for a sheet shown and not passed: it reads as before, the check not given
    return { ok: false, reason: unasked(signed.reason) };
  }

  /**
   * This device's part in approving a new device or a web login (crypto objects spec, rules 105 to 111 and 116): its pairings made in its own
   * instance of the core. A web login needs `web`: without it, none is approved here.
   */
  approver(web?: WebApproval): ApproverDevice {
    return {
      create: (kind, exp) => this.#crypto.createPairing({ kind, me: "approver", exp }),
      join: (terms) => this.#crypto.joinPairing(terms),
      openOffer: (pairing, box) => pairing.openOffer({ chain: this.#openedChain(), box }),
      check: (prompt) => this.#holder.check(prompt),
      approveDevice: (pairing, entry, check, line) => this.#approveDevice(pairing, entry, check, false, line),
      approveWebDevice: (pairing, entry, check, line) => this.#approveDevice(pairing, entry, check, true, line),
      checkLine: (statements) => this.checkLine(statements),
      account: () => this.account(),
      webEntries: () => this.#webEntries().size,
      approveBrowser: (pairing, browser, length) => this.#approveBrowser(pairing, { browser, length, recipient: web?.recipient }),
      approveHands: (pairing, browser, label, lasting) => this.#approveHands(pairing, { browser, label, lasting }),
      logIntent: (intent) => web?.log(intent) ?? Promise.resolve(),
      adoptChain: (heads) => this.adoptChain(heads),
      listing: () => this.devices(),
      keepRecord: (record) => keepRecord(this.#store, record),
      owePaysWraps: async (head, routes) => {
        await oweWraps(this.#store, head);
        return payWraps(this.devices(), routes, this.#store);
      },
      requestProof: (request) => this.requestProof({ ...request, account: this.account() }),
      wrapsTalk: this.talkWrapDevice() !== undefined,
    };
  }

  /**
   * The statement adding `entry`, signed with the presence key after its check (rule 114), the head after this device's last carrying it,
   * signed with the identity key, and the transfer sealing that head and the account's root key for the pairing (rule 111).
   */
  async #approveDevice(pairing: Pairing, entry: TapeMap, check: PresenceCheck, web: boolean, line?: OnLine): Promise<ApprovedDevice> {
    const unmoved = this.#unmoved();
    if (unmoved !== undefined) {
      return { ok: false, code: unmoved };
    }
    const unsigned = unsignedWhy(line);
    if (unsigned !== undefined && !web && this.#trustedHere()) {
      // No statement can be signed here (a computer, or a line that wasn't taken), and this trusted key's approval would move the
      // line: said before anything is asked. An approval that leaves the trusted set alone goes on, as it always did.
      return { ok: false, code: unsigned };
    }
    const device = entry.id;
    if (!(device instanceof Uint8Array)) {
      return { ok: false, code: "invalid_object" };
    }
    const chain = this.#openedChain();
    const at = this.#now();
    const change = chain.changeMembers({ add: entry, at });
    if (!change.ok) {
      return change;
    }
    const statement = await this.#holder.presence("device-change", change.members, check);
    if (!statement.ok) {
      return { ok: false, code: statement.reason === "refused" ? statement.code : unasked(statement.reason) };
    }
    const head = await this.#changeHead({ chain, statement: statement.signed, entry, at }, line, check);
    if (!head.ok) {
      return head;
    }
    // a web entry's transfer carries the secrets of the scopes it asked for, derived in the core, and never the account key (rule 255)
    const transfer = web
      ? pairing.transferWeb({ chain, head: head.head, device: this.#holder.held })
      : pairing.transferDevice({ chain, head: head.head, device: this.#holder.held });
    return transfer.ok ? { ok: true, head: head.head, transfer: transfer.box, device, ...(head.line === undefined ? {} : { line: head.line }) } : transfer;
  }

  /**
   * This device's part in the account's own talk keys (crypto objects spec, change `talk`): undefined on a dev device, on a WebAssembly core and
   * on a native one below version 5, which do nothing of it. The core's handles are closed as soon as the public keys are read: whoever seals or
   * opens a chat opens the record it needs for as long as it needs it.
   */
  talkDevice(): TalkDevice | undefined {
    const maker = this.#lineMaker();
    if (maker === undefined || (this.#crypto.coreVersion ?? 0) < TALK_CORE) {
      return undefined;
    }
    this.#talk ??= this.#talkPart(maker);
    return this.#talk;
  }

  /**
   * This full device's part in a browser's chats (crypto objects spec, change `web-talk`, rules 389 and 391): the talk wraps it seals for the web entries of
   * its own chain's last head, and whether the account's card is owed a turn. Undefined on a dev device, on a WebAssembly core and on a native one below
   * version 7. Each wrap opens its record in the core for as long as the seal takes; no secret leaves the core.
   */
  talkWrapDevice(): TalkWrapDevice | undefined {
    const maker = this.#lineMaker();
    if (maker === undefined || (this.#crypto.coreVersion ?? 0) < WEB_TALK_CORE) {
      return undefined;
    }
    const chain = (): BundleChain => this.#openedChain();
    return {
      account: () => this.account(),
      webEntries: () => this.#webSince(),
      adoptChain: (heads) => this.adoptChain(heads),
      cardNumber: (card) => {
        const checked = refusedOnThrow(() => chain().verifyOwnTalkCard(card));
        return checked.ok ? { ok: true as const, rotations: checked.rotations, n: checked.n } : { ok: false as const, code: checked.code };
      },
      recordNumber: (record) => {
        const opened = refusedOnThrow(() => maker.openTalk({ chain: chain(), ...record, seen: null }));
        if (!opened.ok) {
          return undefined;
        }
        opened.talk.drop();
        return { rotations: opened.keys.rotations, n: opened.keys.n };
      },
      wrap: ({ record, newest, device }) => {
        const opened = refusedOnThrow(() => maker.openTalk({ chain: chain(), ...record, seen: null }));
        if (!opened.ok) {
          return { ok: false as const, code: opened.code };
        }
        try {
          const sealed = refusedOnThrow(() => opened.talk.sealWrap({ chain: chain(), newest, device, now: this.#now() }));
          return sealed.ok
            ? { ok: true as const, envelope: sealed.envelope, rotations: opened.keys.rotations, n: opened.keys.n }
            : { ok: false as const, code: sealed.code };
        } finally {
          opened.talk.drop();
        }
      },
      turnOwed: (card) => {
        const owed = refusedOnThrow(() => chain().talkTurnOwed(card));
        return owed.ok ? { ok: true as const, owed: owed.owed } : { ok: false as const, code: owed.code };
      },
      requestProof: (request) => this.requestProof({ ...request, account: this.account() }),
    };
  }

  /** This phone's part in its person's chats, one for as long as this device is: undefined where it has no part in the talk keys they are sealed with. */
  phoneChats(): PhoneChats | undefined {
    const maker = this.#lineMaker();
    if (maker === undefined || (this.#crypto.coreVersion ?? 0) < TALK_CORE) {
      return undefined;
    }
    const borne = keptBorneOut(this.#crypto);
    this.#phoneChats ??= {
      id: this.id,
      core: this.#crypto,
      account: () => this.account(),
      // a native core answers at once: the promise is settled already, as a browser's key page's is once its answer comes
      sealChats: async (name, slot, plaintext) => this.sealChats(name, slot, plaintext),
      openChats: async (name, slot, envelope) => this.openChats(name, slot, envelope),
      rotations: () => this.#openedChain().state().rotations,
      checkOwnCard: (card) => {
        const checked = refusedOnThrow(() => this.#openedChain().verifyOwnTalkCard(card));
        return checked.ok ? { rotations: checked.rotations, n: checked.n, pk: checked.pk, spk: checked.spk, apk: checked.apk } : undefined;
      },
      groups: (this.#crypto.coreVersion ?? 0) >= GROUPS_CORE,
      livesAtHome: () => this.livesAtHome(),
      bornOut: (statements) => {
        const line = refusedOnThrow(() => ({ ok: true as const, known: borne({ chain: this.#openedChain(), heads: this.#heads }, statements) }));
        return line.ok ? line.known : undefined;
      },
      openTalk: async (record) => {
        const opened = refusedOnThrow(() => maker.openTalk({ chain: this.#openedChain(), ...record, seen: null }));
        if (!opened.ok) {
          return undefined;
        }
        const { keys, talk } = opened;
        // every call that signs or seals is given the chain as it is now, so the core holds `newest` against the account's own chain each time (rule 374)
        const chain = (): BundleChain => this.#openedChain();
        return {
          keys,
          openKeySet: async (input) => refusedOnThrow(() => talk.openKeySet(input)),
          openMessage: async (input) => refusedOnThrow(() => talk.openMessage(input)),
          makeKeySet: async (input) => refusedOnThrow(() => talk.makeKeySet({ ...input, chain: chain() })),
          sealMessage: async (input) => refusedOnThrow(() => talk.sealMessage({ ...input, chain: chain() })),
          makeRemoval: async (input) => refusedOnThrow(() => talk.makeRemoval({ ...input, chain: chain() })),
          makeCardEntries: async (input) => refusedOnThrow(() => talk.makeCardEntries({ ...input, chain: chain() })),
          makeAlert: async (input) => refusedOnThrow(() => talk.makeAlert({ ...input, chain: chain() })),
          sealAlertKeys: async (input) => refusedOnThrow(() => talk.sealAlertKeys({ ...input, chain: chain() })),
          // a group's calls only on a core that knows them (change `groups`): an older one has none of the operations
          ...((this.#crypto.coreVersion ?? 0) >= GROUPS_CORE
            ? {
                group: {
                  makeGroup: async (input) => refusedOnThrow(() => talk.makeGroup({ ...input, chain: chain() })),
                  makeMemberEntry: async (input) => refusedOnThrow(() => talk.makeMemberEntry({ ...input, chain: chain() })),
                  makeGroupKeySet: async (input) => refusedOnThrow(() => talk.makeKeySet({ ...input, chain: chain() })),
                  openGroupKeySet: async (input) => refusedOnThrow(() => talk.openKeySet(input)),
                  sealGroupMessage: async (input) => refusedOnThrow(() => talk.sealMessage({ ...input, chain: chain() })),
                  makeGroupAlert: async (input) => refusedOnThrow(() => talk.makeGroupAlert({ ...input, chain: chain() })),
                  openInvite: async (input) => refusedOnThrow(() => talk.openInvite(input)),
                  openGroupName: async (input) => refusedOnThrow(() => talk.openGroupName(input)),
                  openMemberName: async (input) => refusedOnThrow(() => talk.openMemberName(input)),
                },
              }
            : {}),
          drop: () => talk.drop(),
        };
      },
      requestProof: async (request) => this.requestProof(request),
    };
    return this.#phoneChats;
  }

  #talkPart(maker: PlatformDevice): TalkDevice {
    const chain = (): BundleChain => this.#openedChain();
    const answered = <T extends object>(run: () => Result<T>): ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string } => {
      const outcome = refusedOnThrow(run);
      return outcome.ok ? outcome : { ok: false, code: outcome.code };
    };
    const handedOn = ({ id, envelope, card, keys, talk }: TalkMade): TalkMadeHere => {
      talk.drop();
      return { id, envelope, card, keys };
    };
    return {
      account: () => this.account(),
      ownsIdentity: () => !this.#identityMoved(),
      rotationPending: () => this.rotationPending(),
      adoptChain: (heads) => this.adoptChain(heads),
      vault: () => {
        const security = answered(() => chain().vaultSecurity());
        if (security.ok) {
          return security.security === 0 ? "none" : "ready";
        }
        return security.code === "vault_unsupported" ? "update" : "broken";
      },
      epoch: (scope) => this.#epochStand(scope),
      headAddingVault: () => this.headAddingVault(),
      headAddingEpoch: (scope) => this.headAddingEpoch(scope),
      dropLapsedAt: (target) => this.dropLapsedAt(target),
      checkCard: (card) => answered(() => chain().verifyOwnTalkCard(card)),
      make: (n) =>
        answered(() => {
          const made = maker.makeTalk({ chain: chain(), n, now: this.#now() });
          return made.ok ? { ok: true as const, ...handedOn(made) } : made;
        }),
      rotated: () =>
        answered(() => {
          const left = maker.rotatedTalk({ chain: chain(), now: this.#now() });
          return left.ok ? { ok: true as const, made: left.made === null ? null : handedOn(left.made) } : left;
        }),
      rotatedStored: () => this.#talkStored(maker),
      open: (record) =>
        answered(() => {
          const opened = maker.openTalk({ chain: chain(), ...record, seen: null });
          if (!opened.ok) {
            return opened;
          }
          opened.talk.drop();
          return { ok: true as const, keys: opened.keys };
        }),
      requestProof: (request) => this.requestProof(request),
    };
  }

  /** Whether the last head gives an epoch of `scope` to seal to now, and when its first one starts where none has yet (rules 24 and 371). */
  #epochStand(scope: string): EpochStand {
    const now = this.#now();
    const current = this.#openedChain().currentEpoch(scope, now);
    if (current.ok) {
      return "current";
    }
    if (current.code === "unknown_kem") {
      return "unknown_kem";
    }
    const starts = this.#openedChain()
      .last()
      .scopes.filter((entry) => entry.scope === scope)
      .map((entry) => entry.from);
    return starts.length === 0 ? "none" : { ahead: Math.min(...starts) - now };
  }

  /**
   * The talk keys this device's lock-out left are stored (rule 383): the core lets go of them, and the device's kept record is sealed again
   * without them, which a build before this one can then open. A record that isn't sealed again now still opens here with them in it, and is
   * sealed at a later start: nothing waits on it. Never over a rotation's new key, nor once one took this device's place.
   */
  #talkStored(maker: PlatformDevice): Promise<void> {
    return this.#inTurn(async () => {
      maker.talkStored();
      if (this.#kept.kind === "platform") {
        await this.#sealAgain(this.#kept.keys, this.#kept.tag, maker);
      }
    }).catch(() => undefined);
  }

  /** The platform device, where this device's core has the calls a line statement is made with (a native instance that knows `peers`). */
  #lineMaker(): PlatformDevice | undefined {
    const isNative = this.#kept.kind === "platform" && this.#holder.kind === "platform" && this.#coreRotates();
    return isNative && (this.#crypto.coreVersion ?? 0) >= PEERS_CORE ? (this.#holder.held as PlatformDevice) : undefined;
  }

  /** Whether a statement this device's presence check signs now is a trusted `biometric` key's (rule 331): what makes a change move the trusted set. */
  #trustedHere(): boolean {
    if (this.#holder.kind !== "platform" || this.#holder.presenceRole() !== "biometric") {
      return false;
    }
    const info = (this.#holder.held as PlatformDevice).info();
    const own = info.keys.find((key) => key.role === "biometric");
    const trusted = refusedOnThrow(() => ({ ok: true as const, set: this.#openedChain().state().trusted }));
    return own !== undefined && info.marker === null && trusted.ok && trusted.set.some((kid) => compareBytes(kid, own.kid) === 0);
  }

  /**
   * Whether `head`, signed after this device's last, is one the account's line must state (rule 357): it changes the trusted set or
   * rotates. Asked of the core's own reading of the chain with the head. A head it can't read counts as one that moves the line, so
   * nothing bare is sent on a guess.
   */
  #movesLine(head: Uint8Array): boolean {
    const opened = refusedOnThrow(() => this.#crypto.openChain({ heads: [...this.#heads, head], pinned: null }));
    if (!opened.ok) {
      return true;
    }
    try {
      return opened.chain.lineState().seq === this.#heads.length;
    } catch {
      return true;
    } finally {
      opened.chain.drop();
    }
  }

  /** `members` signed by this device's `biometric` key alone, under a check an act holds: the core prepares and finishes, the phone signs. */
  async #biometricUnder(
    type: DeviceSigned,
    members: TapeMap,
    check: PresenceCheck,
  ): Promise<{ readonly ok: true; readonly signed: Uint8Array } | { readonly ok: false; readonly code: string }> {
    if (this.#holder.kind !== "platform") {
      return { ok: false, code: "unavailable" };
    }
    const device = this.#holder.held as PlatformDevice;
    const prepared = refusedOnThrow(() => device.prepare(type, members, "biometric"));
    if (!prepared.ok) {
      return { ok: false, code: prepared.code };
    }
    const signature = await this.#holder.biometricSignature(prepared.message, check);
    if (!signature.ok) {
      return { ok: false, code: signature.reason };
    }
    const finished = refusedOnThrow(() => device.finish({ type, role: "biometric", body: prepared.body, signature: signature.signature }));
    return finished.ok ? { ok: true, signed: finished.signed } : { ok: false, code: finished.code };
  }

  /**
   * The head an act held back, given with its line statement (rule 357): this device's `biometric` key signs the statement under
   * `by.asked`, the check the act already holds (one check where the platform lets it cover two signatures, a second prompt where it
   * doesn't), or the recovery words sign it in the core. A check the person dismisses, or anything the core refuses, drops the act:
   * the head never left the core, and nothing changed.
   */
  async #finishAct(begun: LineActBegun, by: { readonly asked: string | PresenceCheck } | { readonly words: string }): Promise<Lined> {
    const dropAct = (): void => {
      try {
        begun.act.drop();
      } catch {
        // already let go of by the call that used it
      }
    };
    if ("words" in by) {
      const finished = refusedOnThrow(() => this.#crypto.finishLineAct({ act: begun.act, words: by.words }));
      return finished.ok ? { ok: true, head: finished.head, line: finished.statement } : { ok: false, code: finished.code };
    }
    const asked = begun.statement;
    if (asked === null || this.#holder.kind !== "platform") {
      // the statement is the words' to sign, and nothing here holds them
      dropAct();
      return { ok: false, code: "no_signer" };
    }
    const signature = await this.#holder.biometricSignature(asked.message, by.asked);
    if (!signature.ok) {
      dropAct();
      return { ok: false, code: signature.reason };
    }
    const device = this.#holder.held as PlatformDevice;
    const statement = refusedOnThrow(() => device.finish({ type: "peer-line", role: "biometric", body: asked.body, signature: signature.signature }));
    if (!statement.ok) {
      dropAct();
      return { ok: false, code: statement.code };
    }
    const finished = refusedOnThrow(() => this.#crypto.finishLineAct({ act: begun.act, statement: statement.signed }));
    return finished.ok ? { ok: true, head: finished.head, line: finished.statement } : { ok: false, code: finished.code };
  }

  /**
   * The head a device-change statement asks for. On an account with no line, or where none was read, the core's plain call, as ever. On
   * a line, a phone makes the head through the core's on-line call, which checks the served line against the chain first and holds the
   * head back until its `set` statement is signed, so the two exist together or not at all (rule 357). A change that leaves the trusted
   * set as it was needs no statement, and is the plain head. No bare head that the line would have to state is ever returned: a place
   * that signs no statement (the desktop app, a browser) says to use the phone.
   */
  async #changeHead(
    input: { readonly chain: BundleChain; readonly statement: Uint8Array; readonly entry?: TapeMap; readonly homing?: Uint8Array; readonly at: number },
    line: OnLine | undefined,
    asked: string | PresenceCheck,
  ): Promise<Lined> {
    const plain = (): Lined => {
      const head = refusedOnThrow(() => this.#holder.held.signChangeHead(input));
      return head.ok ? { ok: true, head: head.head } : { ok: false, code: head.code };
    };
    const untaken = line?.untaken;
    if (!isOnLine(line)) {
      const head = plain();
      // a line that wasn't taken stops only a head it would have to state
      return head.ok && untaken !== undefined && this.#movesLine(head.head) ? { ok: false, code: untaken } : head;
    }
    const maker = line.here ? this.#lineMaker() : undefined;
    if (maker !== undefined) {
      const begun = refusedOnThrow(() => maker.signChangeHeadOnLine({ ...input, line: line.statements }));
      if (begun.ok) {
        return this.#finishAct(begun, { asked });
      }
      // `line_mismatch` is the core's word for two things: a line that doesn't state the chain, and a change that leaves the trusted set
      // as it was. Only the second lets the plain head be made, so the line is checked on its own before it is taken for that.
      if (begun.code !== "line_mismatch" || !this.checkLine(line.statements).ok) {
        return { ok: false, code: begun.code };
      }
    }
    const head = plain();
    if (head.ok && this.#movesLine(head.head)) {
      return { ok: false, code: line.here ? "line_missing" : USE_PHONE };
    }
    return head;
  }

  /**
   * A served line checked against this device's own chain (crypto objects spec, rule 358), whole, from its statement 0: what a device does
   * before it signs on a line's tip or relies on one. Gives the tip's number and statement 0, which the device remembers
   * (core/people/own-line.ts). A refusal is a plain failure with the core's code; `stale_line` for no statement at all.
   */
  checkLine(statements: readonly Uint8Array[]): LineChecked {
    const [first] = statements;
    if (first === undefined) {
      return { ok: false, code: "stale_line" };
    }
    const checked = refusedOnThrow(() => this.#openedChain().verifyOwnLine({ held: statements, statements: [], now: null }));
    if (!checked.ok) {
      return { ok: false, code: checked.code };
    }
    const decoded = refusedOnThrow(() => this.#crypto.decodeObject("peer-line", first));
    if (!decoded.ok) {
      return { ok: false, code: decoded.code };
    }
    const at = decoded.object.at;
    const current = refusedOnThrow(() => ({ ok: true as const, signs: this.#signsNow(decoded.object.key) }));
    if (typeof at !== "number" || !current.ok) {
      return { ok: false, code: current.ok ? "invalid_object" : current.code };
    }
    return { ok: true, n: checked.n, now: this.#now(), first: { bytes: first, id: decoded.id, at, current: current.signs } };
  }

  /**
   * Whether `key`, a line statement's signer, is one this device's verified chain trusts now, after its last head (rule 331): its key id
   * is in the trusted set; or the set is empty and it is the identity key. What a device asks of a statement 0 it has not seen before.
   */
  #signsNow(key: TapeMap[string] | undefined): boolean {
    if (!isMap(key) || typeof key.alg !== "string" || !(key.pk instanceof Uint8Array)) {
      return false;
    }
    const state = this.#openedChain().lineState();
    if (state.set.length === 0) {
      return key.alg === "ed25519" && compareBytes(key.pk, state.identity) === 0;
    }
    const kid = this.#crypto.keyId(key.alg, key.pk);
    return state.set.some((each) => compareBytes(each, kid) === 0);
  }

  /** A line statement's id and time, read by the core with no chain: what the device compares a served statement 0 with the one it remembers by. */
  readStatement(statement: Uint8Array): { readonly id: Uint8Array; readonly at: number } | undefined {
    const decoded = refusedOnThrow(() => this.#crypto.decodeObject("peer-line", statement));
    return decoded.ok && typeof decoded.object.at === "number" ? { id: decoded.id, at: decoded.object.at } : undefined;
  }

  /**
   * Who signs this account's first line statement on this device (rule 357): its trusted `biometric` key; the identity key, on a chain
   * with no trusted signer at all; or nobody here (`none`: the chain trusts a signer this device doesn't hold, or its core makes no
   * statement). The recovery words could sign too, and nothing here asks for them: a device that holds a trusted key does it.
   */
  lineSigner(): LineSigner {
    const maker = this.#lineMaker();
    if (maker === undefined || this.#unmoved() !== undefined) {
      return "none";
    }
    const state = refusedOnThrow(() => ({ ok: true as const, state: this.#openedChain().state() }));
    if (!state.ok) {
      return "none";
    }
    if (state.state.trusted.length === 0 && state.state.recovery === null) {
      return "identity";
    }
    return this.#rotationSigners(maker, (this.#kept as Kept & { readonly kind: "platform" }).keys).biometric ? "biometric" : "none";
  }

  /**
   * This account's first line statement (rules 356 and 357), stating the chain as it stands after its last head, signed by `lineSigner()`:
   * the `biometric` key after its check, which shows `prompt`, or the identity key in the core, which asks nobody. `replaces` is statement
   * 0 of the line this one starts over, which it is then timed after. Nothing is sent.
   */
  async firstStatement(
    input: { readonly replaces?: Uint8Array },
    prompt: string,
  ): Promise<{ readonly ok: true; readonly statement: Uint8Array } | { readonly ok: false; readonly code: string }> {
    const maker = this.#lineMaker();
    const signer = this.lineSigner();
    if (maker === undefined || signer === "none") {
      return { ok: false, code: maker === undefined ? "unavailable_here" : "no_signer" };
    }
    const made = refusedOnThrow(() =>
      this.#crypto.firstLineMembers({ chain: this.#openedChain(), at: this.#now(), ...(input.replaces === undefined ? {} : { replaces: input.replaces }) }),
    );
    if (!made.ok) {
      return { ok: false, code: made.code };
    }
    if (signer === "identity") {
      const signed = refusedOnThrow(() => this.#crypto.signLineStatement({ members: made.members, identity: maker }));
      return signed.ok ? { ok: true, statement: signed.statement } : { ok: false, code: signed.code };
    }
    const signed = await this.#holder.biometric("peer-line", made.members, prompt).catch(() => ({ ok: false as const, reason: "unavailable" as const }));
    if (signed.ok) {
      return { ok: true, statement: signed.signed };
    }
    return { ok: false, code: signed.reason === "refused" ? signed.code : signed.reason };
  }

  /**
   * This account's card of its current `peers` epoch (rule 346), made by the core from the root key and checked against this device's own
   * chain before it goes anywhere (rule 347). `unknown_epoch` and the like where the chain lists no `peers` epoch a writer may seal to yet.
   */
  peerCard(): { readonly ok: true; readonly card: Uint8Array; readonly epoch: number } | { readonly ok: false; readonly code: string } {
    const maker = this.#lineMaker();
    if (maker === undefined) {
      return { ok: false, code: "unavailable_here" };
    }
    const now = this.#now();
    const made = refusedOnThrow(() => {
      const chain = this.#openedChain();
      const current = chain.currentEpoch(PEERS_SCOPE, now);
      if (!current.ok) {
        return current;
      }
      const card = maker.peerCard({ chain, epoch: current.epoch, at: now });
      if (!card.ok) {
        return card;
      }
      const checked = chain.verifyOwnCard(card.card);
      return checked.ok ? { ok: true as const, card: card.card, epoch: current.epoch } : checked;
    });
    return made.ok ? { ok: true, card: made.card, epoch: made.epoch } : { ok: false, code: made.code };
  }

  /**
   * This device's part in the contact pins (people spec, rule 35; crypto objects spec, rules 349 and 350): checking a pin against its own
   * chain, signing one, and the `core` records they are kept in. Undefined on a web device, which holds no `peers` key and signs no pin
   * (rules 344 and 349), and where the core knows no `peers` (change `peers`).
   */
  pinsDevice(): PinsDevice | undefined {
    if (this.#webEntries().has(encodeBase64url(this.id)) || (this.#crypto.coreVersion ?? 0) < PEERS_CORE) {
      return undefined;
    }
    return {
      account: () => this.account(),
      checkContactPin: (pin, held) => this.checkContactPin(pin, held),
      signContactPin: (input) => this.signContactPin(input),
      pinPlace: (contact, pin) => this.#pinPlace(contact, pin),
      isPinStart: (contact, pin) => refusedOnThrow(() => this.#pinStart(contact, pin)).ok,
      ...(this.#coreRotates() && (this.#crypto.coreVersion ?? 0) >= TALK_CORE
        ? {
            checkTalkCard: (input) => {
              const checked = refusedOnThrow(() => this.#checkTalkCard(input));
              return checked.ok ? { ok: true, rotations: checked.rotations, n: checked.n } : { ok: false, code: checked.code };
            },
          }
        : {}),
      requestProof: (request) => this.requestProof({ ...request, account: this.account() }),
      sealRecord: (scope, ctx, plaintext) => this.#sealRecord(scope, ctx, plaintext),
      openRecord: (scope, ctx, envelope) => this.openRecord(scope, ctx, envelope),
    };
  }

  /** A contact pin checked against this device's own chain (rule 349), and against `held`, a pin it holds for the same contact, when given. */
  checkContactPin(pin: Uint8Array, held?: Uint8Array): PinChecked {
    const checked = refusedOnThrow(() => this.#openedChain().verifyContactPin({ pin, ...(held === undefined ? {} : { held }) }));
    return checked.ok
      ? {
          ok: true,
          contact: checked.contact,
          n: checked.n,
          line: checked.line,
          epoch: checked.epoch,
          identity: checked.identity,
          first: checked.first,
          rotations: checked.rotations,
        }
      : { ok: false, code: checked.code };
  }

  /** A contact's talk card checked (rule 376) on their line as served, from `pin`, which must pass its own check against this device's chain. */
  #checkTalkCard({ contact, line, pin, card, held }: Parameters<NonNullable<PinsDevice["checkTalkCard"]>>[0]): Result<TalkCard> {
    const pinned = this.#openedChain().verifyContactPin({ pin });
    if (!pinned.ok) {
      return pinned;
    }
    const [first] = line;
    if (first === undefined) {
      return { ok: false, code: "stale_line" };
    }
    // the pin already fixes statement 0: a first id is for a contact with none (rule 350)
    return this.#crypto.verifyTalkCard({ contact, first, line: line.slice(pinned.n), pin: pinned, firstId: null, held: held ?? null, card });
  }

  /**
   * This device's part in linking two people (people spec, rules 25 to 29, 32, 33 and 54 to 56): the pins' part (`pinsDevice`), and the
   * core's invite keys, join proof, contact cards and safety code. Undefined where `pinsDevice` is. The card operations are a native core's
   * alone: elsewhere they are refused by the core, and only a phone makes, joins or completes a link (rule 51).
   */
  linksDevice(): LinksDevice | undefined {
    const pins = this.pinsDevice();
    if (pins === undefined) {
      return undefined;
    }
    const done = <T extends object>(run: () => Result<T>): ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string } => {
      const made = refusedOnThrow(run);
      return made.ok ? made : { ok: false, code: made.code };
    };
    return {
      ...pins,
      inviteKeys: (parts) => done(() => this.#crypto.inviteKeys(parts)),
      contactKey: (parts) => done(() => this.#crypto.contactKey(parts)),
      acceptProof: (parts) => done(() => this.#crypto.acceptProof(parts)),
      checkAcceptProof: (parts) => done(() => this.#crypto.checkAcceptProof(parts)),
      sealCard: (input) => done(() => this.#crypto.sealContactCard(input)),
      openCard: (input) => done(() => this.#crypto.openContactCard(input)),
      // no picture at all: a core that knows photos refuses it as one, and one that doesn't has no such call
      takesPhotos: () => {
        const asked = done(() => this.#crypto.cleanPhoto({ picture: new Uint8Array() }));
        return !asked.ok && asked.code === "malformed_photo";
      },
      cleanPhoto: (input) => done(() => this.#crypto.cleanPhoto(input)),
      sealPhoto: (input) => done(() => this.#crypto.sealContactPhoto(input)),
      openPhoto: (input) => done(() => this.#crypto.openContactPhoto(input)),
      checkPerson: (input) =>
        done(() => {
          const [first, ...rest] = input.line;
          if (first === undefined) {
            return { ok: false as const, code: "stale_line" };
          }
          // first sight from a link or a join proof: statement 0 is fixed by the first id, so the walk follows each handoff that passes
          // its check, and a contact who once locked a device out is linked at its current identity (people spec, rule 32)
          const checked = this.#walk({ contact: input.contact, first, line: rest, card: input.card, pin: null, firstId: input.firstId, handoffs: true });
          if (!checked.ok) {
            return checked;
          }
          return checked.moved ? { ok: false as const, code: "moved" } : { ok: true as const, identity: checked.identity };
        }),
      safetyCode: (input) => done(() => this.#crypto.safetyCode(input)),
      ownIdentity: () => {
        const state = refusedOnThrow(() => ({ ok: true as const, identity: this.#openedChain().lineState().identity }));
        return state.ok ? state.identity : undefined;
      },
    };
  }

  /**
   * Checks what the backend served of a contact (`verify_person`, rule 350) and signs a contact pin of what the check gives (rule 349), with
   * the background key; nothing is sent. Left without `from`, the contact is at first sight: for a check the person makes as they link. With
   * `from`, the walk starts there, and only where that is a start (`#pinStart`): one that passes its check, or one this device signed itself
   * before a rotation of the account's own (rule 349); any other is refused `no_start`, never taken as first sight. From a pin the walk
   * follows each handoff a signer it already trusts signed, so a contact who locked a device out is pinned at the new identity at once, on
   * this device's own check alone and with nothing asked (people spec, rule 35.4), once a card of that identity is served (`no_card`
   * before). At first sight it does so only with the first id a link or a join proof gave (`moved` without one). With `at`, the pin is
   * signed at that statement (client protocol rule 1112, `ahead`): `stale_line` where the served line doesn't reach it yet, `contact_mismatch`
   * where another statement stands there. Never on a web device (`full_device_required`).
   */
  signContactPin(input: SignPinInput): PinSigned {
    if (this.#webEntries().has(encodeBase64url(this.id))) {
      return { ok: false, code: "full_device_required" };
    }
    const signed = refusedOnThrow(() => this.#signContactPin(input));
    return signed.ok ? { ok: true, pin: signed.pin, from: signed.from } : { ok: false, code: signed.code };
  }

  #signContactPin(input: SignPinInput): Result<{ readonly pin: Uint8Array; readonly from: number }> {
    const start = input.from === undefined ? { ok: true as const, held: null, from: 0 } : this.#pinStart(input.contact, input.from);
    if (!start.ok) {
      return start;
    }
    const held = start.held;
    const walk = walkOf(input, held);
    if (!walk.ok) {
      return walk;
    }
    // Walking from a held pin, the pin already fixes statement 0 (rule 350). With no pin (`input.from` absent), linking passes the
    // first id from the link or the join proof (people rule 32), and a served line that doesn't begin there is `contact_mismatch`.
    const firstId = firstIdFor(input, held);
    const checked = this.#walk({
      contact: input.contact,
      first: walk.first,
      line: walk.line,
      card: input.card,
      pin: held,
      firstId,
      // what ties the walk to the person is the pin, or that first id: with neither, the backend's word alone names no new identity
      handoffs: held !== null || firstId !== null,
    });
    if (!checked.ok) {
      return checked;
    }
    if (checked.moved) {
      return { ok: false, code: "moved" };
    }
    const mismatched = input.at !== undefined && (checked.n !== input.at.n || compareBytes(checked.line, input.at.line) !== 0);
    // the epoch held is one of the identity held: of a new one only its own card tells (rule 350)
    const epoch = checked.card?.epoch ?? (held?.rotations === checked.rotations ? held.epoch : undefined);
    if (mismatched || epoch === undefined) {
      return { ok: false, code: mismatched ? "contact_mismatch" : "no_card" };
    }
    const members: TapeMap = {
      account: this.account(),
      own: this.#openedChain().lineState().rotations,
      contact: input.contact,
      first: checked.first,
      n: checked.n,
      line: checked.line,
      rotations: checked.rotations,
      identity: checked.identity,
      floor: checked.floor,
      epoch,
      at: this.#now(),
    };
    const signed = this.#holder.background("contact-pin", members);
    return signed.ok ? { ok: true, pin: signed.signed, from: start.from } : signed;
  }

  /**
   * The core's `verify_person` over a served line of any length (rule 350, step 1): a page of `WALK_PAGE` statements at a time, each from where the
   * one before ended, and the card with the last alone. What the pages in between give is for the walk only.
   */
  #walk(input: Omit<Parameters<SyloCrypto["verifyPerson"]>[0], "card"> & { readonly card: Uint8Array | undefined }): Result<PersonChecked> {
    const { card, line, ...rest } = input;
    let pin = input.pin;
    for (let from = 0; ; from += WALK_PAGE - 1) {
      const isLast = line.length - from <= WALK_PAGE;
      const page = line.slice(from, from + WALK_PAGE);
      const checked = this.#crypto.verifyPerson({ ...rest, line: page, pin, ...(isLast && card !== undefined ? { card } : {}) });
      if (isLast || !checked.ok || checked.moved) {
        return checked;
      }
      // the next page begins with the statement this one ended at; the epoch held goes on only under the identity it is of
      pin = { ...checked, epoch: input.pin?.rotations === checked.rotations ? input.pin.epoch : 0 };
    }
  }

  /**
   * Where a walk of `contact`'s line starts from `pin` (rule 349): its values where it passes its check against this device's chain. A pin
   * stale for a rotation of the account's own is a start only where this device signed it itself: its signature is checked, by the core, against
   * the chain as it stood before that rotation (the heads up to the one that made it stale), the signer must be this device, and the key one
   * this device holds itself (an older head could list another key under its id). Its `own` is
   * what the core answered before it looked at the signature, so nothing of a stale pin is taken until that check passed. Any other pin is no
   * start (`no_start`): a removed device's, another device's from before the rotation, one forged under this device's name. The contact is then
   * left for the person to link again; nothing is pinned on the backend's word.
   */
  #pinStart(contact: Uint8Array, pin: Uint8Array): Result<{ readonly held: Pinned; readonly from: number }> {
    const checked = this.#openedChain().verifyContactPin({ pin });
    if (checked.ok) {
      return compareBytes(checked.contact, contact) === 0 ? { ok: true, held: checked, from: checked.n } : { ok: false, code: "contact_mismatch" };
    }
    if (checked.code !== "stale_pin") {
      return { ok: false, code: NO_START };
    }
    const before = this.#chainBefore(pin);
    const signed = before === undefined ? undefined : before.verifyContactPin({ pin });
    if (signed?.ok !== true || compareBytes(signed.device, this.id) !== 0 || compareBytes(signed.contact, contact) !== 0) {
      return { ok: false, code: NO_START };
    }
    // signed with this device's own keys, as it holds them, and not with a key an older head listed under its id
    const by = this.#crypto.decodeObject("contact-pin", pin);
    const kid = by.ok ? by.object.by : undefined;
    if (!(kid instanceof Uint8Array) || !this.#ownKids().some((own) => compareBytes(own, kid) === 0)) {
      return { ok: false, code: NO_START };
    }
    return { ok: true, held: signed, from: signed.n };
  }

  /** Where `pin` says it stands on `contact`'s line, as the core reads it: checked by nothing here, `#pinStart` and `checkContactPin` do that. */
  #pinPlace(contact: Uint8Array, pin: Uint8Array): PinPlace | undefined {
    const decoded = refusedOnThrow(() => this.#crypto.decodeObject("contact-pin", pin));
    if (!decoded.ok) {
      return undefined;
    }
    const { contact: whose, first, n, line, rotations, epoch, at } = decoded.object;
    const isTheirs = whose instanceof Uint8Array && compareBytes(whose, contact) === 0;
    if (!(isTheirs && first instanceof Uint8Array && line instanceof Uint8Array)) {
      return undefined;
    }
    const numbers = [n, rotations, epoch, at];
    return numbers.every((each) => typeof each === "number")
      ? { first, line, n: Number(n), rotations: Number(rotations), epoch: Number(epoch), at: Number(at) }
      : undefined;
  }

  /**
   * The account's chain as it stood before the rotation that made `pin` stale: its heads up to, and not with, the rotation head past the pin's
   * `own`; undefined where there is no such rotation or the core refuses. The pin's `own` only picks the heads: the core checks it again.
   */
  #chainBefore(pin: Uint8Array): BundleChain | undefined {
    const decoded = this.#crypto.decodeObject("contact-pin", pin);
    const own = decoded.ok ? decoded.object.own : undefined;
    const kinds = this.#openedChain().state().kinds;
    if (typeof own !== "number" || !Number.isInteger(own) || own < 0 || kinds.length !== this.#heads.length) {
      return undefined;
    }
    const rotations = kinds.flatMap((kind, at) => (kind === "rotation" ? [at] : []));
    const cut = rotations[own];
    if (cut === undefined || cut === 0) {
      return undefined;
    }
    const opened = this.#crypto.openChain({ heads: this.#heads.slice(0, cut), pinned: null });
    return opened.ok ? opened.chain : undefined;
  }

  /** Whether the last head lists an epoch of `scope`, current or not (as `missingScopes` judges the scopes every account has). */
  listsEpoch(scope: string): boolean {
    return this.peersEpochOf(scope) !== undefined;
  }

  /** The highest epoch of `scope` the last head lists; undefined when it lists none. */
  peersEpochOf(scope: string = PEERS_SCOPE): number | undefined {
    const listed = refusedOnThrow(() => ({ ok: true as const, scopes: this.#openedChain().last().scopes }));
    const epochs = listed.ok ? listed.scopes.filter((entry) => entry.scope === scope).map((entry) => entry.epoch) : [];
    return epochs.length === 0 ? undefined : Math.max(...epochs);
  }

  /** Whether this device keeps a rotation it hasn't seen through, its own, another's or unreadable: nothing is signed in front of it. */
  async rotationPending(): Promise<boolean> {
    return this.#kept.kind === "platform" && keepsNext(this.#kept.keys, this.#kept.tag);
  }

  /** A card's epoch, read by the core against this device's own chain (rule 347); undefined for one the chain doesn't bear out. */
  cardEpoch(card: Uint8Array): number | undefined {
    const checked = refusedOnThrow(() => this.#openedChain().verifyOwnCard(card));
    return checked.ok ? checked.epoch : undefined;
  }

  /** The ids of the full devices the last head lists: every entry but the web entries (rule 357's "every full device"). */
  fullDevices(): readonly Uint8Array[] {
    const web = this.#webEntries();
    return this.#openedChain()
      .last()
      .devices.map((entry) => entry.id)
      .filter((id) => !web.has(encodeBase64url(id)));
  }

  /** This device's part in the device list and in removing another device (crypto objects spec, rules 114 and 115; backend API spec, rule 138). */
  devices(): DevicesDevice {
    return {
      id: this.id,
      account: () => this.account(),
      listed: (): ListedEntry[] => {
        const web = this.#webEntries();
        return this.#openedChain()
          .last()
          .devices.map((entry) => {
            const until = web.get(encodeBase64url(entry.id));
            return { id: entry.id, dev: entry.dev, ...(until === undefined ? {} : { web: { until } }) };
          });
      },
      webView: (head) => this.#webView(head),
      sealScopeWrap: (web, scope, epoch) => {
        const sealed = this.#holder.held.sealScopeWrap({ chain: this.#openedChain(), web, scope, epoch });
        return sealed.ok ? sealed.envelope : undefined;
      },
      pin: () => {
        const last = this.#openedChain().last();
        return { seq: last.seq, head: last.head };
      },
      heads: () => this.#heads,
      adoptChain: (heads) => this.adoptChain(heads),
      keepHead: (head) => this.#keepSigned(head),
      headOf: (head) => {
        const decoded = this.#crypto.decodeObject("bundle", head);
        return decoded.ok && typeof decoded.object.seq === "number" ? { seq: decoded.object.seq, id: decoded.id } : undefined;
      },
      chromeNames: (names) => {
        this.#chromeNames = new Map(names);
      },
      removalBlocked: () => this.#unmoved(),
      rotation: () => this.rotating(),
      lockedOut: () => this.#identityMoved() && !this.#listsOwnKeys(),
      keptByRotation: () => this.#identityMoved() && this.#listsOwnKeys(),
      signRemoval: (device, prompt, line) => this.#signRemoval(device, prompt, line),
      checkLine: (statements) => this.checkLine(statements),
      movesLine: (head) => this.#movesLine(head),
      strands: (device, line) => {
        const asked = refusedOnThrow(() => ({ ok: true as const, strands: this.#strands(this.#openedChain(), line, device) }));
        return asked.ok ? asked.strands : undefined;
      },
      home: () => this.#openedChain().home(),
      signDrop: (prompt) => this.#signHomeDrop({ prompt }),
      dropLapsed: (routes) => this.dropLapsed(routes),
      requestProof: (request) => this.requestProof({ ...request, account: this.account() }),
      sealRecord: (scope, ctx, plaintext) => this.#sealRecord(scope, ctx, plaintext),
      openRecord: (scope, ctx, envelope) => this.openRecord(scope, ctx, envelope),
      encodeValue: (value) => {
        try {
          const encoded = this.#crypto.encodeCbor(value);
          return encoded.ok ? encoded.bytes : undefined;
        } catch {
          return undefined;
        }
      },
      decodeValue: (data, limit) => {
        const decoded = this.#crypto.decodeCbor(data, limit);
        return decoded.ok ? decoded.value : undefined;
      },
    };
  }

  /**
   * The statement removing `device`, signed with the presence key after its check (rule 114), and the head after this device's last without
   * it, carrying the statement, signed with the identity key. A device never signs its own removal, nor one of a device its chain doesn't list.
   */
  async #signRemoval(device: Uint8Array, prompt: string, line?: OnLine): Promise<SignedRemoval> {
    const unmoved = this.#unmoved();
    if (unmoved !== undefined) {
      return { ok: false, code: unmoved };
    }
    if (compareBytes(device, this.id) === 0) {
      return { ok: false, code: "this_device" };
    }
    const chain = this.#openedChain();
    if (!chain.last().devices.some((entry) => compareBytes(entry.id, device) === 0)) {
      return { ok: false, code: "not_listed" };
    }
    const home = chain.home();
    if (home !== null && compareBytes(home, device) === 0) {
      // Removing the computer that hosts the Sylo drops the home in the same head (crypto objects spec, rule 267).
      return this.#signHomeDrop({ remove: device, prompt, ...(line === undefined ? {} : { line }) });
    }
    return this.#signDeviceRemoval(chain, device, prompt, line);
  }

  /** Whether the last head lists `device` with a key the chain trusts (rule 331): a trusted key's statement removing it takes that key out of the set. */
  #listsTrusted(chain: BundleChain, device: Uint8Array): boolean {
    const trusted = chain.state().trusted;
    const entry = chain.last().devices.find((each) => compareBytes(each.id, device) === 0);
    return entry?.keys.some((listed) => trusted.some((kid) => compareBytes(kid, listed.kid) === 0)) === true;
  }

  /** The statement removing `device`, signed with the presence key after its check, and the head carrying it: a web entry's rotates the scopes, any other's is the core's. */
  async #signDeviceRemoval(chain: BundleChain, device: Uint8Array, prompt: string, line?: OnLine): Promise<SignedRemoval> {
    const at = this.#now();
    const change = chain.changeMembers({ remove: device, at });
    if (!change.ok) {
      return change;
    }
    const isWeb = this.#webEntries().has(encodeBase64url(device));
    if (isOnLine(line) && !isWeb) {
      return this.#signRemovalOnLine({ chain, device, members: change.members, at }, prompt, line);
    }
    // No line, one that wasn't taken, or a web entry, whose keys are never in the trusted set: the head is made as ever. A line that
    // wasn't taken stops only a removal that would move it, and says so before anything is asked.
    const stranded = isWeb ? undefined : this.#strands(chain, line, device);
    if (stranded !== undefined) {
      return { ok: false, code: stranded };
    }
    const statement = await this.#holder.presence("device-change", change.members, prompt);
    if (!statement.ok) {
      return { ok: false, code: statement.reason === "refused" ? statement.code : unasked(statement.reason) };
    }
    return isWeb ? this.#webRemovalHead(device, statement.signed, at) : this.#changeHead({ chain, statement: statement.signed, at }, line, prompt);
  }

  /** A removal on an account that has a line: the statement and, when the removal changes the trusted set, the line's, under one check. */
  async #signRemovalOnLine(
    input: { readonly chain: BundleChain; readonly device: Uint8Array; readonly members: TapeMap; readonly at: number },
    prompt: string,
    line: OnLine,
  ): Promise<SignedRemoval> {
    const { chain, at } = input;
    const stranded = this.#strands(chain, line, input.device);
    if (stranded !== undefined) {
      // this place signs no line statement, and this removal would move the line: said before anything is asked
      return { ok: false, code: stranded };
    }
    // one check for the removal's statement and the line's: the second signature goes through on it where the platform allows
    const check = this.#holder.check(prompt);
    try {
      const statement = await this.#holder.presence("device-change", input.members, check);
      if (!statement.ok) {
        return { ok: false, code: statement.reason === "refused" ? statement.code : unasked(statement.reason) };
      }
      return await this.#changeHead({ chain, statement: statement.signed, at }, line, check);
    } finally {
      check.end();
    }
  }

  /**
   * Why removing `device` here can't be done, when it would move a line no statement can be signed on (a computer: `use_phone`; a
   * line that wasn't taken: its code): a trusted key's statement taking a trusted key out. Undefined for any other removal.
   */
  #strands(chain: BundleChain, line: OnLine | undefined, device: Uint8Array | undefined): string | undefined {
    const unsigned = unsignedWhy(line);
    return unsigned !== undefined && device !== undefined && this.#trustedHere() && this.#listsTrusted(chain, device) ? unsigned : undefined;
  }

  /** The web entries the last head lists, each with its `until` and the time of the earliest head of the run of heads up to the last that lists it. */
  #webSince(): { readonly id: Uint8Array; readonly until: number; readonly since: number }[] {
    const decoded = this.#heads.map((head) => this.#crypto.decodeObject("bundle", head));
    const atOf = (at: number): number => {
      const head = decoded[at];
      return head?.ok === true && typeof head.object.at === "number" ? head.object.at : 0;
    };
    return [...webEntriesOf(decoded.at(-1) ?? { ok: false })].map(([id, until]) => {
      let from = decoded.length - 1;
      while (from > 0 && webEntriesOf(decoded[from - 1] ?? { ok: false }).has(id)) {
        from -= 1;
      }
      return { id: decodeBase64url(id) ?? new Uint8Array(), until, since: atOf(from) };
    });
  }

  /** The web entries the last head lists, by id (base64url), with each one's `until`: read from the head as signed, which the chain's typed view leaves out. */
  #webEntries(): Map<string, number> {
    return webEntriesOf(this.#crypto.decodeObject("bundle", this.#heads.at(-1) ?? new Uint8Array()));
  }

  /** What `head`, one of this chain's, says for scope wraps (crypto objects rules 256 and 257): its web entries, its time, and the epochs it adds to the head before it. */
  #webView(head: Uint8Array): WebView | undefined {
    const at = this.#heads.findIndex((each) => compareBytes(each, head) === 0);
    const decoded = at < 0 ? undefined : this.#crypto.decodeObject("bundle", head);
    if (decoded === undefined || !decoded.ok) {
      return undefined;
    }
    const before = at === 0 ? undefined : this.#crypto.decodeObject("bundle", this.#heads[at - 1] ?? new Uint8Array());
    const added = epochsAdded(before?.ok === true ? before.object : undefined, decoded.object);
    return {
      // judged at the later of the head's time and now: a wrap put after a lost answer, days on, is not put for an entry that has ended since
      at: Math.max(typeof decoded.object.at === "number" ? decoded.object.at : 0, this.#now()),
      entries: [...webEntriesOf(decoded)].map(([id, until]) => ({ id: decodeBase64url(id) ?? new Uint8Array(), until })),
      added,
    };
  }

  /**
   * The head removing the web entry `device`, with the statement the presence key signed: every other member as the last head has it and, for each
   * of the six scopes of rule 253 it lists, a new epoch one past the newest (rule 257: a head dropping a web entry that adds none is refused
   * `rotation_missing`, which is why the core's change head, that adds none, is not used). The identity key signs it; the chain is then opened
   * with it, so a head the verifiers would refuse is never returned.
   */
  #webRemovalHead(device: Uint8Array, statement: Uint8Array, at: number): SignedRemoval {
    const chain = this.#openedChain();
    const last = chain.last();
    const listed = this.#crypto.decodeObject("bundle", this.#heads.at(-1) ?? new Uint8Array());
    if (!listed.ok) {
      return { ok: false, code: "invalid_object" };
    }
    const kept = Array.isArray(listed.object.scopes) ? (listed.object.scopes as TapeMap[]) : [];
    const added = WEB_HOLDABLE.filter((scope) => last.scopes.some((each) => each.scope === scope)).map((scope) => {
      const listedOf = last.scopes.filter((each) => each.scope === scope);
      const epoch = Math.max(0, ...listedOf.map((each) => each.epoch)) + 1;
      // strictly after the scope's newest `from`, as the core's own rotation puts it, so a lapse head signed in the same instant leaves room
      const from = Math.max(at - EPOCH_LEAD_MS, ...listedOf.map((each) => each.from + 1));
      return this.#holder.held.epochEntry({ scope, epoch, from });
    });
    const place: Place = { seq: last.seq + 1, account: last.account, prev: last.head, at };
    const base = nextHead(listed.object, place, undefined);
    // everything the last head's ext carries goes on (the vault's security version, the home), but the statements that were that head's alone
    const carried = isMap(listed.object.ext) ? Object.entries(listed.object.ext).filter(([name]) => !ONE_HEAD_ONLY.has(name)) : [];
    const members: TapeMap = {
      ...base,
      devices: (base.devices as TapeMap[]).filter((entry) => compareBytes(idOf(entry), device) !== 0),
      scopes: [...kept, ...added].sort(scopeOrder),
      ext: { ...Object.fromEntries(carried), change: statement },
    };
    const signed = this.#holder.held.signHead(members);
    if (!signed.ok) {
      return signed;
    }
    const opened = this.#crypto.openChain({ heads: [...this.#heads, signed.head], pinned: { account: last.account, seq: last.seq, head: last.head } });
    if (!opened.ok) {
      return { ok: false, code: opened.code };
    }
    opened.chain.drop();
    return { ok: true, head: signed.head };
  }

  /**
   * The head that brings the Sylo back to the cloud without its computer (crypto objects spec, rules 266 and 267; client protocol, rule 997):
   * the home statement leaving the home device, and with `remove` the device-change statement removing it, both signed under one presence
   * check showing `prompt`, then the head carrying them signed with the identity key. The home itself never signs its own drop this way.
   */
  async #signHomeDrop(input: { readonly remove?: Uint8Array; readonly prompt: string; readonly line?: OnLine }): Promise<SignedRemoval> {
    const unmoved = this.#unmoved();
    if (unmoved !== undefined) {
      return { ok: false, code: unmoved };
    }
    const chain = this.#openedChain();
    const home = chain.home();
    if (home === null) {
      return { ok: false, code: "not_home" };
    }
    if (compareBytes(home, this.id) === 0) {
      return { ok: false, code: "this_device" };
    }
    const stranded = this.#strands(chain, input.line, input.remove);
    if (stranded !== undefined) {
      return { ok: false, code: stranded };
    }
    const last = chain.last();
    const at = this.#now();
    const check = this.#holder.check(input.prompt);
    try {
      const homing = await this.#holder.presence("home", { account: this.account(), prev: last.head, seq: last.seq + 1, from: home, at }, check);
      if (!homing.ok) {
        return { ok: false, code: homing.reason === "refused" ? homing.code : unasked(homing.reason) };
      }
      if (input.remove === undefined) {
        const head = this.#holder.held.signHomeHead({ chain, statement: homing.signed, home: null, at });
        return head.ok ? { ok: true, head: head.head } : head;
      }
      const change = chain.changeMembers({ remove: input.remove, at });
      if (!change.ok) {
        return change;
      }
      const removal = await this.#holder.presence("device-change", change.members, check);
      if (!removal.ok) {
        return { ok: false, code: removal.reason === "refused" ? removal.code : unasked(removal.reason) };
      }
      return await this.#changeHead({ chain, statement: removal.signed, homing: homing.signed, at }, input.line, check);
    } finally {
      check.end();
    }
  }

  /**
   * The grant for a web login (rule 116), signed with the background key, which asks the person for nothing (rule 32): the browser's session key, each of `core`,
   * `conversation`, `connectors` and `files` with every epoch the last head lists for it, from this device's clock for the length picked, the
   * apps' budgets. Then its deposit, sealed to the build's recipient, and the transfer sealing the grant for the pairing (rule 111). While the
   * Sylo lives on a computer nothing is deposited: its keeper releases the grant's keys (backend API spec, rule 163).
   */
  async #approveBrowser(
    pairing: Pairing,
    asked: { readonly browser: Uint8Array; readonly length: WebLength; readonly recipient: Uint8Array | undefined },
  ): Promise<ApprovedBrowser> {
    const unmoved = this.#unmoved();
    if (unmoved !== undefined) {
      return { ok: false, code: unmoved };
    }
    const atHome = this.livesAtHome();
    if (!atHome && asked.recipient === undefined) {
      return { ok: false, code: "no_key_set" };
    }
    const chain = this.#openedChain();
    const last = chain.last();
    const scopes = last.scopes
      .filter((listed) => WEB_SCOPES.has(listed.scope))
      .map((listed) => ({ scope: listed.scope, epoch: listed.epoch }))
      .sort((a, b) => scopeOrder(a, b));
    if (scopes.length === 0) {
      return { ok: false, code: "no_current_epoch" };
    }
    const now = this.#now();
    const members: TapeMap = {
      kind: "web",
      account: this.account(),
      bundle: last.head,
      scopes,
      nbf: now,
      exp: now + WEB_LOGIN_MS[asked.length],
      reads: MAX_READS,
      releases: MAX_RELEASES,
      browser: asked.browser,
      // the browser's session key may sign a view of the person's own Chrome under this grant (crypto objects spec, rules 116 and 287)
      ext: { view: true },
    };
    const signed = this.#holder.background("intent", members);
    if (!signed.ok) {
      return { ok: false, code: signed.code };
    }
    const deposit = atHome || asked.recipient === undefined ? undefined : this.#holder.held.deposit({ keyreleasePk: asked.recipient, intent: signed.signed });
    if (deposit !== undefined && !deposit.ok) {
      return deposit;
    }
    const decoded = this.#crypto.decodeObject("intent", signed.signed);
    if (!decoded.ok) {
      return decoded;
    }
    // the chain's last head goes beside the grant, so the browser reads where the Sylo lives from a chain it verifies (crypto objects rule 285)
    const head = this.#heads.at(-1);
    const transfer = pairing.transferBrowser({ chain, grant: signed.signed, ...(head === undefined ? {} : { head }) });
    return transfer.ok ? { ok: true, grant: signed.signed, id: decoded.id, deposit: deposit?.deposit, transfer: transfer.box } : transfer;
  }

  /**
   * The grant for the Chrome extension (rule 116): kind `hands`, no data scopes, the extension's session key and the name the person gave its
   * computer, `HANDS_LOGIN_MS` from this device's clock and marked `!lasting` (rule 264) when the extension accepts one, else `HANDS_WEEK_MS`, signed with the background key, which asks the person for nothing (rule 32). It opens nothing, so no deposit is made; the transfer
   * seals it with the account's current head, which the extension pins.
   */
  async #approveHands(pairing: Pairing, asked: { readonly browser: Uint8Array; readonly label: string; readonly lasting: boolean }): Promise<ApprovedHands> {
    const unmoved = this.#unmoved();
    if (unmoved !== undefined) {
      return { ok: false, code: unmoved };
    }
    const chain = this.#openedChain();
    const head = this.#heads.at(-1);
    if (head === undefined) {
      return { ok: false, code: "no_chain" };
    }
    const now = this.#now();
    const members: TapeMap = {
      kind: "hands",
      account: this.account(),
      bundle: chain.last().head,
      scopes: [],
      nbf: now,
      // Only an extension that said it accepts a grant that lasts gets one: an older one refuses any past a week and pairs again, for ever (rule 264).
      exp: now + (asked.lasting ? HANDS_LOGIN_MS : HANDS_WEEK_MS),
      browser: asked.browser,
      ext: asked.lasting ? { label: asked.label, "!lasting": true } : { label: asked.label },
    };
    const signed = this.#holder.background("intent", members);
    if (!signed.ok) {
      return { ok: false, code: signed.code };
    }
    const decoded = this.#crypto.decodeObject("intent", signed.signed);
    if (!decoded.ok) {
      return decoded;
    }
    const transfer = pairing.transferBrowser({ chain, grant: signed.signed, head });
    if (!transfer.ok) {
      return transfer;
    }
    // The grant is this device's own work, so it is the one record a sealed view to this computer may take the extension's key from.
    await this.#hands.record({ id: decoded.id, label: asked.label, browser: asked.browser, exp: members.exp as number, by: this.id }).catch(() => undefined);
    return { ok: true, grant: signed.signed, id: decoded.id, transfer: transfer.box };
  }

  /**
   * This device's side of a sealed view of a task in the person's own Chrome (browser box spec, rules 146 to 155): the offers it signs with its
   * background key, to the extension key of a `hands` grant this device made, and the choice of a sealed view over a neko one, which is made
   * from those grants alone.
   */
  async sealedView(): Promise<SealedViewDevice> {
    await this.#hands.load();
    return sealedViewDevice({
      crypto: this.#crypto,
      keyholder: this.#holder,
      account: this.account(),
      computer: (host) => {
        const computer = this.#hands.computerFor(host);
        // the person's rename of that Chrome (the sealed record's name) wins over the name its grant was signed with
        return computer === undefined ? undefined : { ...computer, label: this.#chromeNames.get(host) ?? computer.label };
      },
      forget: (host) => void this.#hands.remove(host).catch(() => undefined),
      // A grant another of the person's devices signed: checked as rule 70 checks an intent in the reader role, against this device's own chain, the
      // cancel records it keeps and its clock. Refused while the cancel list is unread, as a fill key's check is (rule 206).
      verifyHands: (grant, now) =>
        refusedOnThrow(() => {
          const cancelled = this.#cancels.records();
          return cancelled === undefined
            ? { ok: false, code: "unavailable" }
            : this.#openedChain().verifyIntent({ intent: grant, now, cancelled, as: "reader" });
        }),
      named: (host) => this.#chromeNames.get(host),
      now: this.#now,
    });
  }

  /**
   * This device's part in phone calls (crypto objects spec, rules 164 to 173): the voice consent, signed with the background key, and the
   * Transcendence envelope, signed with a presence key after the check it needs (never the background key, which the core refuses), and a kept call's recording
   * parts, each blob read by `readBlob` with the person's own session, its envelope opened authenticated as a `conversation` blob, and the
   * sealed part inside opened with that scope's keys.
   */
  calls(readBlob: (blob: string) => Promise<BlobRead>): CallsDevice {
    return {
      signVoiceConsent: async (take) => {
        const members = refusedOnThrow(() =>
          this.#crypto.consentMembers({
            account: this.account(),
            bundle: this.#openedChain().last().head,
            take: take.bytes,
            ms: take.ms,
            passage: take.passage,
            at: this.#now(),
          }),
        );
        return members.ok ? this.#signConsent(members.members) : { ok: false, reason: "refused" };
      },
      signEnvelope: async (caps: CallCaps) => {
        const nbf = this.#now();
        const members = refusedOnThrow(() =>
          this.#crypto.envelopeMembers({ account: this.account(), bundle: this.#openedChain().last().head, nbf, exp: nbf + ENVELOPE_MS, call: caps }),
        );
        return members.ok ? this.#signForCalls("transcendence", members.members, envelopePrompt()) : { ok: false, reason: "refused" };
      },
      recording: {
        readBlob,
        openBlob: (blob, envelope) => {
          try {
            return this.openRecord(RECORDING_SCOPE, partBlobContext(blob), envelope);
          } catch {
            return undefined;
          }
        },
        openPart: (call, part) => {
          const opened = refusedOnThrow(() => this.#holder.held.openRecordingPart({ chain: this.#openedChain(), scope: RECORDING_SCOPE, call, part }));
          return opened.ok ? { ok: true, part: opened.part, audio: opened.audio, segments: opened.segments } : { ok: false, code: opened.code };
        },
      },
    };
  }

  /**
   * This device's part in turning Remote on and off (crypto objects spec, rule 308): the grant with a presence key after the person's check when it turns Remote
   * on, and with the background key, asking nobody, when it turns it off. The core refuses a background key for `on: true` too, so no path here signs it silently.
   */
  remoteGrant(): RemoteGrantDevice {
    return {
      account: encodeBase64url(this.account()),
      sign: async (on, seq) => {
        // Only turning it on asks the person, so only it waits for the keys that ask (a phone's dev device signs presence with no check); turning it off never waits.
        const unmoved = on ? this.#unmoved() : undefined;
        if (unmoved !== undefined) {
          return { ok: false, reason: unmoved };
        }
        let members: TapeMap;
        try {
          members = { account: this.account(), bundle: this.#openedChain().last().head, on, seq, nbf: this.#now() };
        } catch {
          return { ok: false, reason: "refused" };
        }
        if (!on) {
          const off = await this.#holder.backgroundAsync("remote-grant", members);
          return off.ok ? { ok: true, signed: encodeBase64url(off.signed) } : { ok: false, reason: "refused" };
        }
        const signed = await this.#holder.presence("remote-grant", members, remoteGrantPrompt());
        if (signed.ok) {
          return { ok: true, signed: encodeBase64url(signed.signed) };
        }
        return { ok: false, reason: unasked(signed.reason) };
      },
    };
  }

  /**
   * The voice consent, signed with the background key and asking nobody (crypto objects spec, rule 164): the person already read the passage into this
   * device's microphone and tapped to make the voice, which is the act the consent records, and the voice is listed in Settings with Delete.
   */
  #signConsent(members: TapeMap): CallSigned {
    const unmoved = this.#unmoved();
    if (unmoved !== undefined) {
      return { ok: false, reason: unmoved };
    }
    const signed = this.#holder.background("voice-consent", members);
    return signed.ok ? { ok: true, signed: encodeBase64url(signed.signed) } : { ok: false, reason: "refused" };
  }

  async #signForCalls(type: DeviceSigned, members: TapeMap, prompt: string): Promise<CallSigned> {
    const unmoved = this.#unmoved();
    if (unmoved !== undefined) {
      return { ok: false, reason: unmoved };
    }
    const signed = await this.#holder.presence(type, members, prompt);
    if (signed.ok) {
      return { ok: true, signed: encodeBase64url(signed.signed) };
    }
    return { ok: false, reason: unasked(signed.reason) };
  }

  /**
   * Whether `proof` is the person's signed deletion as rule 124 has a device check it, against this device's own chain: a request proof for
   * `POST /v1/deletion` with no body in this device's environment, by a presence key of a device the chain lists. The core's code otherwise.
   */
  checkDeletionProof(proof: Uint8Array): { readonly ok: true; readonly device: Uint8Array } | { readonly ok: false; readonly code: string } {
    const digest = this.#crypto.requestDigest({ method: "POST", target: DELETION_TARGET, body: new Uint8Array() });
    const verified = this.#openedChain().verifyRequestProof({ proof, request: digest, presence: true });
    return verified.ok ? { ok: true, device: verified.device } : verified;
  }

  /**
   * New recovery words for this device's account and the wrap they open (crypto objects spec, rules 30 and 89), or undefined when the core
   * refuses. The words are a secret: shown once, never stored, logged or sent; a string can't be wiped, so its copies last until reused.
   */
  recoveryWords(): { readonly words: string; readonly wrap: Uint8Array } | undefined {
    try {
      return this.#holder.held.recovery(this.#openedChain());
    } catch {
      return undefined;
    }
  }

  /**
   * This device's part in "Remove and lock out" (crypto objects spec, rule 340): a rotation made by its native core, signed by its trusted
   * `biometric` key or the recovery words, and kept through a crash. Undefined for a dev device, whose core makes none.
   */
  rotating(): RotatingDevice | undefined {
    const kept = this.#kept;
    const held = this.#holder.held;
    if (kept.kind !== "platform" || this.#holder.kind !== "platform" || !this.#coreRotates()) {
      return undefined;
    }
    const device = held as PlatformDevice;
    const at = (): KeptAt => ({ store: this.#store, slot: this.#slot, keys: kept.keys, owner: this.#rotationOwner(kept.tag) });
    const own = async (): Promise<PendingRotation | undefined> => {
      const found = await readKept(at());
      return found === "foreign" ? undefined : found;
    };
    return {
      signers: () => {
        const unmoved = this.#unmoved();
        return unmoved === undefined ? this.#rotationSigners(device, kept.keys) : { blocked: unmoved };
      },
      begin: (plan, prompt) => this.#inTurn(() => this.#beginRotation(device, at(), plan, prompt)),
      pending: own,
      complete: () =>
        this.#inTurn(async () => {
          const pending = await own();
          if (pending === undefined) {
            return false;
          }
          // Only on this device's own verified chain holding the head, whoever asks.
          if (!this.#heads.some((each) => compareBytes(each, pending.head) === 0)) {
            return false;
          }
          // The note that the head was seen stored goes down first, and must: the swap is several writes, and that note is all
          // that takes one that died among them up again at the next open. A store that won't take it stops here, with nothing changed.
          const isNoted = await markStored(at(), pending.head).then(
            () => true,
            () => false,
          );
          if (!isNoted) {
            return false;
          }
          // A swap that throws part way may already have put the new key in the vault: from the moment it starts, this instance erases
          // nothing (`forget`), whatever became of the rest. The next open takes it up from the note.
          const pinned = await settleStored(at(), this.#heads, (heads) => keep(this.#store, this.#slot, kept, heads, this.#sentUnder)).catch(
            (error: unknown) => {
              this.#superseded = true;
              throw error;
            },
          );
          if (keepsNext(kept.keys, kept.tag)) {
            // The note was written and didn't read back, so nothing was swapped and both keys are as they were. It throws, as a swap that
            // died does: the note may be down all the same, and the caller keeps what it wrote of this rotation for the next look.
            throw new DeviceUnavailable("the note of a rotation seen stored didn't read back", { code: "rotation_note_unread" });
          }
          // From here this instance holds a root key the phone no longer keeps, and the vault under its tag is the new key's: it erases
          // nothing more (`forget`), and the device opened again from the vault takes its place.
          this.#superseded = true;
          this.#heads = pinned;
          // The old root key, the old identity key and every secret derived from them leave the core's memory with this instance: the device
          // is opened again from its vault, which holds the new root key alone.
          this.close();
          return true;
        }),
      // Dropped only when this device's own verified chain holds another head at the rotation head's place (rotation-keep.ts): asked
      // for any other reason, nothing goes.
      abandon: () =>
        this.#inTurn(async () => {
          await dropSuperseded(at(), this.#heads, (head) => {
            const decoded = this.#crypto.decodeObject("bundle", head);
            return decoded.ok && typeof decoded.object.seq === "number" ? decoded.object.seq : undefined;
          });
        }),
    };
  }

  /** Whose the rotation this device keeps is: its account, and the tag its keys are under. */
  #rotationOwner(tag: string): KeptAt["owner"] {
    return { account: genesisAccount(this.#crypto, this.genesis), tag };
  }

  /** Whether this device's chain has moved to an identity its root key doesn't make: a rotation head came after its last (rule 338). */
  #identityMoved(): boolean {
    return compareBytes(this.#openedChain().state().identity, this.identity) !== 0;
  }

  /**
   * Whether the chain's last head lists a device entry that carries one of this device's own keys, under whatever id. A rotation head
   * lists exactly the device that made it, afresh, with its own keys (rule 336): so a chain that moved to another identity and lists this
   * device's keys is this device's own rotation, never its removal, whatever became of the record it kept of it.
   */
  /** The key ids of the keys this device holds itself, as its key holder tells them. */
  #ownKids(): readonly Uint8Array[] {
    const info = this.#holder.held.info();
    return "keys" in info ? info.keys.map((key) => key.kid) : [info.background.kid, info.passcode.kid];
  }

  #listsOwnKeys(): boolean {
    const own = this.#ownKids();
    return this.#openedChain()
      .last()
      .devices.some((entry) => entry.keys.some((listed) => own.some((kid) => compareBytes(kid, listed.kid) === 0)));
  }

  /**
   * Whether this device's core has the calls a rotation and a recovery commitment are made with: a native instance of this version. The
   * WebAssembly module leaves them out, and so does a phone's binary built before them, under an app update that arrived over the air:
   * there the call throws, and this device offers neither, rather than a button that fails. Asked once, with words that are none.
   */
  #coreRotates(): boolean {
    if (this.#rotates === undefined) {
      const asked = refusedOnThrow(() => this.#crypto.recoveryKey(""));
      this.#rotates = asked.ok || !asked.code.startsWith("threw:");
    }
    return this.#rotates;
  }

  /** Who can sign a rotation on this device (rules 331 and 340): its `biometric` key, when the chain trusts it and the phone opens it now, and the committed words. */
  #rotationSigners(device: PlatformDevice, keys: PlatformKeys): RotationSigners {
    const chain = this.#openedChain();
    const state = chain.state();
    const info = device.info();
    const own = info.keys.find((key) => key.role === "biometric");
    // A key made in software is never trusted (rule 331), whatever a head lists.
    const isTrusted = own !== undefined && info.marker === null && state.trusted.some((kid) => compareBytes(kid, own.kid) === 0);
    const home = chain.home();
    const last = this.#crypto.decodeObject("bundle", this.#heads.at(-1) ?? new Uint8Array());
    return {
      committed: state.recovery !== null,
      biometric: isTrusted && keys.biometrics() === "available",
      homeElsewhere: home !== null && compareBytes(home, this.id) !== 0,
      wrapNamed: last.ok && last.object.wrap instanceof Uint8Array,
    };
  }

  /**
   * Rule 340's steps 4 to 7, up to the post: the core makes the new root key and the rotation head, the platform signs the rotate statement
   * with the `biometric` key after its check when that key is the authority, and the new root key is sealed to this device's vault key and
   * stored beside the old one, with the head and its wrap, before anything is sent. A crash from here on loses neither key.
   */
  async #beginRotation(device: PlatformDevice, at: KeptAt, plan: RotationPlan, prompt: string): Promise<RotationMade> {
    const kept = { tag: at.owner.tag, keys: at.keys };
    const before = await readKept(at);
    if (before !== undefined) {
      // A new key kept here is taken up first, never erased for another: its head may already be stored. One that names another
      // account or key set is left exactly as it is.
      return { ok: false, code: before === "foreign" ? "rotation_foreign" : "pending" };
    }
    if (plan.line?.untaken !== undefined) {
      return { ok: false, code: plan.line.untaken };
    }
    const onLine = isOnLine(plan.line) ? plan.line : undefined;
    if (onLine !== undefined && (!onLine.here || this.#lineMaker() === undefined)) {
      // a rotation of an account that has a line is made with its handoff, which only a phone's core that knows `peers` signs
      return { ok: false, code: onLine.here ? "line_missing" : USE_PHONE };
    }
    const chain = this.#openedChain();
    const talk = plan.talk === true && this.talkDevice() !== undefined;
    const begun = refusedOnThrow(() => device.beginRotation({ chain, now: this.#now(), ...rotationAsk(plan, onLine), talk }));
    if (!begun.ok) {
      return { ok: false, code: begun.code };
    }
    const finished = await this.#finishBegun(device, kept, chain, begun, onLine !== undefined, prompt);
    return finished.ok ? this.#keepRotation(at, finished) : { ok: false, code: finished.code };
  }

  /** The rotation the core began, finished: with its handoff on an account that has a line (`onLine`), as ever on one that has none. */
  async #finishBegun(
    device: PlatformDevice,
    kept: { readonly tag: string; readonly keys: PlatformKeys },
    chain: BundleChain,
    begun: { readonly rotation: Rotation; readonly statement: { readonly body: Uint8Array; readonly message: Uint8Array } | null },
    onLine: boolean,
    prompt: string,
  ): Promise<Answer<CoreRotation>> {
    const finished = onLine ? await this.#finishRotationOnLine(device, chain, begun, prompt) : await this.#finishRotation(device, kept, chain, begun, prompt);
    if (!finished.ok) {
      // used or not, the rotation and the new root key it holds leave the core's memory
      try {
        begun.rotation.drop();
      } catch {
        // already let go of by the call that used it
      }
      return finished;
    }
    if (onLine && finished.handoff === null) {
      // on a line the rotation head leaves the core only with its handoff: one without is kept nowhere and sent nowhere
      finished.device.drop();
      return { ok: false, code: "line_missing" };
    }
    return finished;
  }

  /**
   * Rule 340, step 7: the new root key sealed to this device's vault key and stored beside the old one, naming its own head, before
   * anything is posted; from change `peers` the handoff and the new card are kept with it, so the same bytes go again after a stop.
   */
  #keepRotation(at: KeptAt, finished: CoreRotation): RotationMade {
    const vaultPk = at.keys.publicKey(keyAlias(at.owner.tag, "vault"));
    const sealed = vaultPk === undefined ? undefined : finished.device.sealVault(vaultPk);
    finished.device.drop();
    if (sealed?.ok !== true) {
      return { ok: false, code: "vault" };
    }
    const handoff = finished.handoff ?? undefined;
    const card = finished.card ?? undefined;
    keepMade(at, { head: finished.head, wrap: finished.wrap ?? undefined, newWords: finished.words !== null, handoff, card }, sealed.vault);
    return {
      ok: true,
      head: finished.head,
      wrap: finished.wrap ?? undefined,
      words: finished.words ?? undefined,
      ...(handoff === undefined ? {} : { handoff }),
      ...(card === undefined ? {} : { card }),
    };
  }

  /** A rotation of an account with no line, finished as ever: the rotate statement signed after the check, then the head. */
  async #finishRotation(
    device: PlatformDevice,
    kept: { readonly tag: string; readonly keys: PlatformKeys },
    chain: BundleChain,
    begun: { readonly rotation: Rotation; readonly statement: { readonly body: Uint8Array; readonly message: Uint8Array } | null },
    prompt: string,
  ): Promise<Answer<CoreRotation>> {
    const statement = await this.#rotateStatement(kept, begun.statement, prompt);
    if (statement !== undefined && "code" in statement) {
      return { ok: false, code: statement.code };
    }
    return refusedOnThrow(() => device.finishRotation({ rotation: begun.rotation, chain, ...(statement === undefined ? {} : { statement }) }));
  }

  /**
   * A rotation of an account that has a line (rules 340, step 6, and 357): the `biometric` key signs twice, the rotate statement and
   * then the handoff, which names the head, under one check where the platform lets it cover two signatures and a second prompt where it
   * doesn't. The core holds the head back until the handoff is signed, so a prompt the person dismisses ends the rotation with nothing
   * made, kept or sent. Where the words are the authority they sign both in the core, and nobody is asked.
   */
  async #finishRotationOnLine(
    device: PlatformDevice,
    chain: BundleChain,
    begun: { readonly rotation: Rotation; readonly statement: { readonly body: Uint8Array; readonly message: Uint8Array } | null },
    prompt: string,
  ): Promise<Answer<CoreRotation>> {
    const check = this.#holder.check(prompt);
    try {
      let statement: { readonly body: Uint8Array; readonly signature: Uint8Array } | undefined;
      if (begun.statement !== null) {
        const first = await this.#holder.biometricSignature(begun.statement.message, check);
        if (!first.ok) {
          return { ok: false, code: first.reason };
        }
        statement = { body: begun.statement.body, signature: first.signature };
      }
      const held = refusedOnThrow(() => device.holdRotation({ rotation: begun.rotation, chain, ...(statement === undefined ? {} : { statement }) }));
      if (!held.ok) {
        return { ok: false, code: held.code };
      }
      if (held.made !== null) {
        return { ok: true, ...held.made };
      }
      const second = await this.#holder.biometricSignature(held.handoff.message, check);
      if (!second.ok) {
        // the head never left the core: it goes with the rotation that held it
        try {
          held.held.drop();
        } catch {
          // already let go of
        }
        return { ok: false, code: second.reason };
      }
      return refusedOnThrow(() => device.finishHandoff({ held: held.held, body: held.handoff.body, signature: second.signature }));
    } finally {
      check.end();
    }
  }

  /**
   * The rotate statement's signature by this device's `biometric` key, after its check, which shows `prompt`: the biometric key alone,
   * never the passcode key, since a passcode is what a thief holding the phone may know (rule 331). Undefined where the words alone sign;
   * a code where the check was dismissed or the key didn't open.
   */
  async #rotateStatement(
    kept: { readonly tag: string; readonly keys: PlatformKeys },
    asked: { readonly body: Uint8Array; readonly message: Uint8Array } | null,
    prompt: string,
  ): Promise<{ readonly body: Uint8Array; readonly signature: Uint8Array } | { readonly code: string } | undefined> {
    if (asked === null) {
      return undefined;
    }
    const checked = await kept.keys.sign(keyAlias(kept.tag, "biometric"), asked.message, prompt).catch(() => undefined);
    if (checked?.ok !== true) {
      return { code: checked === undefined ? "unavailable" : checked.reason };
    }
    return { body: asked.body, signature: checked.signature };
  }

  /**
   * The head that commits the recovery signing key of `words` (crypto objects spec, rule 330), naming `wrap`, the wrap those words open:
   * every other member as the last head has it, with this device's trusted `biometric` key's trust statement as the authority, signed after
   * its check, which shows `prompt`, and the words' own statement. Nothing is sent or kept: the backend takes the head with the wrap's
   * bytes in one request (backend API spec, rule 196). A native core alone makes one; `unavailable_here` anywhere else.
   */
  async signRecoveryCommit(
    input: { readonly words: string; readonly wrap: Uint8Array },
    prompt: string,
    line?: OnLine,
  ): Promise<
    | { readonly ok: true; readonly head: Uint8Array; readonly line?: Uint8Array; readonly keep: () => Promise<void> }
    | { readonly ok: false; readonly code: string }
  > {
    if (this.#kept.kind !== "platform" || this.#unmoved() !== undefined || !this.#coreRotates()) {
      return { ok: false, code: "unavailable_here" };
    }
    if (line?.untaken !== undefined) {
      // a commitment always changes the trusted set: with a line that wasn't taken there is no statement to make it with
      return { ok: false, code: line.untaken };
    }
    if (isOnLine(line)) {
      // a commitment always changes the trusted set, so on a line it is made with its `set` statement or not at all (rule 357)
      return line.here ? this.#commitOnLine(input, prompt, line) : { ok: false, code: USE_PHONE };
    }
    const device = this.#holder.held as PlatformDevice;
    const own = device.info().keys.find((each) => each.role === "biometric");
    if (own === undefined || !this.#rotationSigners(device, this.#kept.keys).biometric) {
      return { ok: false, code: "no_signer" };
    }
    const at = this.#now();
    const built = this.#commitMembers(input, own.kid, at);
    if (!built.ok) {
      return built;
    }
    const { members, ext, digest } = built;
    const mine = await this.#holder.biometric("trust", { head: digest, at }, prompt);
    if (!mine.ok) {
      return { ok: false, code: mine.reason === "refused" ? mine.code : mine.reason };
    }
    const theirs = refusedOnThrow(() => this.#crypto.recoveryStatement({ words: input.words, digest, at }));
    if (!theirs.ok) {
      return { ok: false, code: theirs.code };
    }
    const signed = refusedOnThrow(() => this.#holder.held.signHead({ ...members, ext: { ...ext, trust: [mine.signed, theirs.statement] } }));
    if (!signed.ok) {
      return { ok: false, code: signed.code };
    }
    // Checked as every verifier checks it before it leaves: a head the backend would refuse is never posted.
    const checked = this.#crypto.openChain({ heads: [...this.#heads, signed.head], pinned: null });
    if (!checked.ok) {
      return { ok: false, code: checked.code };
    }
    checked.chain.drop();
    return { ok: true, head: signed.head, keep: () => this.#keepSigned(signed.head) };
  }

  /**
   * `signRecoveryCommit` on an account that has a line (rule 357): the same head, made through the core's on-line call, which checks the
   * served line against the chain and holds the head back until its `set` statement is signed. The head's own trusted signer signs that
   * statement: this device's `biometric` key, the authority, under the check its trust statement already passed (one check where the
   * platform lets it cover two signatures, a second prompt where it doesn't). Nothing is sent or kept.
   */
  async #commitOnLine(
    input: { readonly words: string; readonly wrap: Uint8Array },
    prompt: string,
    line: OnLine,
  ): Promise<
    | { readonly ok: true; readonly head: Uint8Array; readonly line?: Uint8Array; readonly keep: () => Promise<void> }
    | { readonly ok: false; readonly code: string }
  > {
    const device = this.#lineMaker();
    const own = device?.info().keys.find((each) => each.role === "biometric");
    if (device === undefined || own === undefined || this.#kept.kind !== "platform" || !this.#rotationSigners(device, this.#kept.keys).biometric) {
      return { ok: false, code: device === undefined ? "unavailable_here" : "no_signer" };
    }
    const at = this.#now();
    const built = this.#commitMembers(input, own.kid, at);
    if (!built.ok) {
      return built;
    }
    const { members, ext, digest } = built;
    const check = this.#holder.check(prompt);
    try {
      const mine = await this.#biometricUnder("trust", { head: digest, at }, check);
      if (!mine.ok) {
        return mine;
      }
      const theirs = refusedOnThrow(() => this.#crypto.recoveryStatement({ words: input.words, digest, at }));
      if (!theirs.ok) {
        return { ok: false, code: theirs.code };
      }
      const full: TapeMap = { ...members, ext: { ...ext, trust: [mine.signed, theirs.statement] } };
      const begun = refusedOnThrow(() => device.signHeadOnLine({ chain: this.#openedChain(), members: full, line: line.statements, at }));
      if (!begun.ok) {
        return { ok: false, code: begun.code };
      }
      const signed = await this.#finishAct(begun, begun.statement === null ? { words: input.words } : { asked: check });
      if (!signed.ok || signed.line === undefined) {
        return signed.ok ? { ok: false, code: "line_missing" } : signed;
      }
      // Checked as every verifier checks it before it leaves: a head the backend would refuse is never posted.
      const checked = refusedOnThrow(() => this.#crypto.openChain({ heads: [...this.#heads, signed.head], pinned: null }));
      if (!checked.ok) {
        return { ok: false, code: checked.code };
      }
      checked.chain.drop();
      return { ok: true, head: signed.head, line: signed.line, keep: () => this.#keepSigned(signed.head) };
    } finally {
      check.end();
    }
  }

  /**
   * The members of the head that commits `input.words` after this device's last (rule 330): the last head's, with `wrap` the id of the wrap
   * given, `recovery` the words' public key, and `signers` this device's `biometric` key first, as the authority, then the words' key; and
   * the head digest both statements sign (rule 332).
   */
  #commitMembers(
    input: { readonly words: string; readonly wrap: Uint8Array },
    own: Uint8Array,
    at: number,
  ): { readonly ok: true; readonly members: TapeMap; readonly ext: TapeMap; readonly digest: Uint8Array } | { readonly ok: false; readonly code: string } {
    const listed = this.#crypto.decodeObject("bundle", this.#heads.at(-1) ?? new Uint8Array());
    if (!listed.ok) {
      return { ok: false, code: listed.code };
    }
    const envelope = refusedOnThrow(() => this.#crypto.decodeObject("envelope", input.wrap));
    if (!envelope.ok) {
      return { ok: false, code: envelope.code };
    }
    const key = refusedOnThrow(() => this.#crypto.recoveryKey(input.words));
    if (!key.ok) {
      return { ok: false, code: key.code };
    }
    const last = this.#openedChain().last();
    const base = withCarriedExt(nextHead(listed.object, { seq: last.seq + 1, account: last.account, prev: last.head, at }, undefined), listed.object);
    const ext: TapeMap = { ...(isMap(base.ext) ? base.ext : {}), recovery: key.pk, signers: [own, key.kid] };
    const members: TapeMap = { ...base, wrap: envelope.id, ext };
    const digest = refusedOnThrow(() => this.#crypto.membersDigest(members));
    return digest.ok ? { ok: true, members, ext, digest: digest.digest } : { ok: false, code: digest.code };
  }

  /**
   * Whether `words` open `wrap` and give this account's root key (crypto objects spec, rule 90): what a device checks before it commits words
   * the account already had (rule 330). The core's own check, on a device it makes for the check alone and drops: nothing of it is kept.
   */
  opensWrap(words: string, wrap: Uint8Array): boolean {
    if (this.#kept.kind !== "platform") {
      return false;
    }
    const keys = (this.#holder.held as PlatformDevice).info().keys.map((key) => ({ role: key.role, pk: key.pk }));
    const recovered = refusedOnThrow(() => this.#crypto.recoverDevice({ chain: this.#openedChain(), words, wrap, keys }));
    if (recovered.ok) {
      recovered.device.drop();
    }
    return recovered.ok;
  }

  /** Whether this device's chain commits a recovery signing key (crypto objects spec, rule 330). */
  commitsRecovery(): boolean {
    return this.#openedChain().state().recovery !== null;
  }

  /** Whether this instance completed a rotation and was replaced by the device opened again from its vault. */
  get superseded(): boolean {
    return this.#superseded;
  }

  /** Drops this device's keys from the core's memory, keeping what it stored: another instance of it carries on. */
  close(): void {
    this.#chain = undefined;
    this.#connection = undefined;
    this.#crypto.dropAll();
  }

  /** Forgets this device here: its keys leave the core's memory, and its file, or its vault and the platform's keys, leave the phone. */
  async forget(options: { readonly rotation?: "abandon" | "left_server" } = {}): Promise<void> {
    if (this.#superseded) {
      // The vault and the record under this instance's tag and slot are the new root key's now: only the device opened again erases them.
      this.close();
      return;
    }
    // A rotation this device made and hasn't seen through may already be stored: its new root key is then the only copy there is, and
    // erasing it would leave the account with a key nobody holds. Refused, loudly, unless the caller says the account itself is gone, or
    // the person left this server anyway after confirming that this phone's keys for it go.
    // Asked of every tag this erase would touch, before anything is closed or erased, so it is refused whole or done whole: this
    // device's own, and that of the device a Mac's move replaced, whose files go with it.
    if (this.#kept.kind === "platform") {
      const { keys } = this.#kept;
      const tags = [this.#kept.tag, ...(this.#retire === undefined ? [] : [this.#retire.fromTag])];
      if (options.rotation === undefined && tags.some((tag) => keepsNext(keys, tag))) {
        // its own, another's or unreadable: a new key under a tag is never erased with it
        throw new DeviceUnavailable("this device keeps a rotation it hasn't seen through", { code: "rotation_kept" });
      }
      await this.#dropKept(keys, tags, options.rotation);
    }
    this.close();
    if (this.#kept.kind === "platform") {
      eraseVault(this.#kept.keys, this.#kept.tag);
      removeKeys(this.#kept.keys, this.#kept.tag);
      if (this.#retire !== undefined) {
        // the device this one replaced leaves with it: its files hold the account's key too
        eraseVault(this.#kept.keys, this.#retire.fromTag);
        removeKeys(this.#kept.keys, this.#retire.fromTag);
      }
    }
    await this.#store.delete(this.#slot);
    await clearNote(this.#store, this.#slot);
  }

  /**
   * Whatever is kept of a rotation under each of `tags` goes, for the reason the caller gave: the account is deleted, or the person left this
   * server anyway, having confirmed that this phone's keys for it go. Nothing goes for no reason.
   */
  async #dropKept(keys: PlatformKeys, tags: readonly string[], rotation: "abandon" | "left_server" | undefined): Promise<void> {
    for (const tag of rotation === undefined ? [] : tags) {
      const target = { store: this.#store, slot: this.#slot, keys, tag };
      await (rotation === "abandon" ? dropForDeletedAccount(target) : dropForLeftServer(target));
    }
  }

  #openedChain(): BundleChain {
    if (this.#chain === undefined) {
      const opened = this.#crypto.openChain({ heads: [...this.#heads], pinned: null });
      if (!opened.ok) {
        noteChainRefusal(opened.code);
        throw new DeviceUnavailable(`the crypto core refused this device's own chain: ${opened.code}`);
      }
      this.#chain = opened.chain;
    }
    return this.#chain;
  }
}

/** What the core is asked for a rotation, from the person's plan: who signs, the words, and the served line on an account that has one. */
function rotationAsk(
  plan: RotationPlan,
  onLine: OnLine | undefined,
): {
  readonly authority: "biometric" | "words";
  readonly words?: string;
  readonly wrap?: Uint8Array;
  readonly newWords?: true;
  readonly line?: readonly Uint8Array[];
} {
  return {
    authority: plan.authority,
    ...(plan.words === undefined ? {} : { words: plan.words }),
    ...(plan.wrap === undefined ? {} : { wrap: plan.wrap }),
    ...(plan.newWords === true ? { newWords: true as const } : {}),
    ...(onLine === undefined ? {} : { line: onLine.statements }),
  };
}

/**
 * Whether `error` is how a call the core doesn't have is answered (the WebAssembly module, an older binary): the crypto package's own
 * error saying there is no such operation, and no other error of its.
 */
function isMissingCall(error: unknown): boolean {
  return error instanceof Error && error.name === "SyloCryptoError" && /^no operation /.test(error.message);
}

/** Why no line statement can be signed for `line`, when none can: it wasn't taken (its code), or this place signs none (`use_phone`). */
function unsignedWhy(line: OnLine | undefined): string | undefined {
  if (line?.untaken !== undefined) {
    return line.untaken;
  }
  return isOnLine(line) && !line.here ? USE_PHONE : undefined;
}

export interface Place {
  readonly seq: number;
  readonly account: Uint8Array;
  readonly prev: Uint8Array;
  readonly at: number;
}

/**
 * The head after `last` (a decoded head's members), with `entry` among its devices when given, in increasing order of id, its epochs and wrap
 * kept, and the vault's security version, which every head after one that carries it carries too, never lower (crypto objects spec, rule
 * 120). A change statement is its own head's alone, so it never goes on.
 */
/**
 * The heads a recovered device adds: first the head dropping a web entry past its `until`, signed by the recovered root so the account needs no
 * second device (crypto objects spec, rule 251), then the head adding the device, every other member as the last head has it.
 */
function signedJoin(
  crypto: SyloCrypto,
  holder: Keyholder,
  chain: BundleChain,
  heads: readonly Uint8Array[],
  at: number,
  words: string | undefined,
  line?: OnLine,
):
  | {
      readonly ok: true;
      readonly lapse: Uint8Array | null;
      readonly signed: { readonly head: Uint8Array; readonly line?: Uint8Array };
      readonly heads: readonly Uint8Array[];
    }
  | { readonly ok: false; readonly code: string } {
  const lapse = lapsedOn(holder, chain, at);
  if (lapse === undefined) {
    return { ok: false, code: "lapsed" };
  }
  const before = lapse === null ? heads : [...heads, lapse];
  const lapsed = lapse === null ? undefined : crypto.openChain({ heads: [...before], pinned: null });
  if (lapsed !== undefined && !lapsed.ok) {
    return { ok: false, code: lapsed.code };
  }
  const last = (lapsed?.chain ?? chain).last();
  const listed = crypto.decodeObject("bundle", before.at(-1) ?? new Uint8Array());
  if (!listed.ok) {
    return { ok: false, code: listed.code };
  }
  const place = { seq: last.seq + 1, account: last.account, prev: last.head, at: at };
  const members = nextHead(listed.object, place, holder.held.deviceEntry());
  const isCommitted = (lapsed?.chain ?? chain).state().recovery !== null;
  // On an account that has a line, a join signed by the words moves the trusted set, so it is made with its `set` statement (rule 357).
  // Where this place signs none (the desktop app, a browser), the device joins with a plain head instead, listed and not trusted: a
  // person who has only their words left must still get in.
  const signed = joinHead(crypto, holder, { chain: lapsed?.chain ?? chain, before }, members, at, wordsSigner(isCommitted, words, line), line);
  return signed.ok ? { ok: true, lapse, signed, heads: [...before, signed.head] } : { ok: false, code: signed.code };
}

/**
 * The head that adds a joining device: the one the words sign for, where they do (`signer`), with its `set` statement on an account
 * that has a line; a plain head otherwise. On a line, on a device that signs statements, a refusal is the answer: a join that would
 * have been trusted is never quietly made untrusted.
 */
function joinHead(
  crypto: SyloCrypto,
  holder: Keyholder,
  on: { readonly chain: BundleChain; readonly before: readonly Uint8Array[] },
  members: TapeMap,
  at: number,
  signer: string | undefined,
  line: OnLine | undefined,
): { readonly ok: true; readonly head: Uint8Array; readonly line?: Uint8Array } | { readonly ok: false; readonly code: string } {
  const statements = isOnLine(line) ? line.statements : undefined;
  const trusted = signer === undefined ? undefined : trustedJoin(crypto, holder, on, members, signer, at, statements);
  if (trusted !== undefined) {
    return trusted;
  }
  const plain = holder.held.signHead(members);
  return plain.ok ? { ok: true, head: plain.head } : { ok: false, code: plain.code };
}

/** The words, where they sign for the join's own head: given, on a chain that commits their key, and not at a place that signs no line statement. */
function wordsSigner(isCommitted: boolean, words: string | undefined, line: OnLine | undefined): string | undefined {
  const isElsewhere = isOnLine(line) && !line.here;
  return isCommitted && !isElsewhere ? words : undefined;
}

/**
 * The joining head with the words' trust statement (crypto objects spec, rule 334): on a chain that commits a recovery key, a device that
 * joins by those words signs for its own head with the recovery signing key, an authority, so its `biometric` key joins the trusted set
 * and it can lock a device out later. Undefined where the core has no such call (the WebAssembly module, a binary built before it) or
 * the head it makes doesn't check: the device then joins with a plain head, as before, listed and not trusted.
 */
function trustedJoin(
  crypto: SyloCrypto,
  holder: Keyholder,
  on: { readonly chain: BundleChain; readonly before: readonly Uint8Array[] },
  members: TapeMap,
  words: string,
  at: number,
  line?: readonly Uint8Array[],
): { readonly ok: true; readonly head: Uint8Array; readonly line?: Uint8Array } | { readonly ok: false; readonly code: string } | undefined {
  const { before } = on;
  try {
    const key = crypto.recoveryKey(words);
    const ext: TapeMap = { ...(isMap(members.ext) ? members.ext : {}), ...(key.ok ? { signers: [key.kid] } : {}) };
    const digest = key.ok ? crypto.membersDigest({ ...members, ext }) : key;
    const statement = digest.ok ? crypto.recoveryStatement({ words, digest: digest.digest, at }) : digest;
    if (line !== undefined) {
      if (!statement.ok) {
        return { ok: false, code: statement.code };
      }
      const full: TapeMap = { ...members, ext: { ...ext, trust: [statement.statement] } };
      return joinedOnLine(crypto, holder, on, { members: full, words, at, line });
    }
    const signed = statement.ok ? holder.held.signHead({ ...members, ext: { ...ext, trust: [statement.statement] } }) : statement;
    const checked = signed.ok ? crypto.openChain({ heads: [...before, signed.head], pinned: null }) : signed;
    if (!signed.ok || !checked.ok) {
      return undefined;
    }
    checked.chain.drop();
    return { ok: true, head: signed.head };
  } catch {
    return undefined;
  }
}

/**
 * A join the words sign for, on an account that has a line: the head and its `set` statement together. The core checks the served line
 * against the chain, holds the head back, and the words, the head's own trusted signer, sign the statement there. A refusal is given
 * as its code, and the join isn't made: a join that would have been trusted never quietly becomes one that isn't. Undefined, which
 * leaves the plain join, only where this device's core can't make a statement at all (the WebAssembly module, an older binary).
 */
function joinedOnLine(
  crypto: SyloCrypto,
  holder: Keyholder,
  on: { readonly chain: BundleChain; readonly before: readonly Uint8Array[] },
  input: { readonly members: TapeMap; readonly words: string; readonly at: number; readonly line: readonly Uint8Array[] },
): { readonly ok: true; readonly head: Uint8Array; readonly line?: Uint8Array } | { readonly ok: false; readonly code: string } | undefined {
  if (holder.kind !== "platform") {
    return undefined;
  }
  let isMissing = false;
  const begun = refusedOnThrow(() => {
    try {
      return (holder.held as PlatformDevice).signHeadOnLine({ chain: on.chain, members: input.members, line: input.line, at: input.at });
    } catch (error) {
      isMissing = isMissingCall(error);
      throw error;
    }
  });
  if (!begun.ok) {
    // only a core that has no such call leaves the plain join, never any other throw or refusal
    return isMissing ? undefined : { ok: false, code: begun.code };
  }
  const made = refusedOnThrow(() => crypto.finishLineAct({ act: begun.act, words: input.words }));
  const held = made.ok ? crypto.openChain({ heads: [...on.before, made.head], pinned: null }) : made;
  if (!made.ok || !held.ok) {
    return { ok: false, code: made.ok && !held.ok ? held.code : (made as { readonly code: string }).code };
  }
  held.chain.drop();
  return { ok: true, head: made.head, line: made.statement };
}

/** The head dropping the web entries `chain` lists past `at` (crypto objects spec, rule 251), signed by `holder`: null when none lapsed, undefined when the core refused. */
function lapsedOn(holder: Keyholder, chain: BundleChain, at: number): Uint8Array | null | undefined {
  try {
    const signed = holder.held.signLapsedHead({ chain, retired: [], at });
    return signed.ok ? signed.head : undefined;
  } catch {
    return undefined;
  }
}

export function nextHead(last: TapeMap, place: Place, entry: TapeMap | undefined): TapeMap {
  const listed = Array.isArray(last.devices) ? last.devices : [];
  const devices = [...listed, ...(entry === undefined ? [] : [entry])].sort((a, b) => compareBytes(idOf(a), idOf(b)));
  const wrap = last.wrap instanceof Uint8Array ? { wrap: last.wrap } : {};
  const vault = isMap(last.ext) ? last.ext.vault : undefined;
  // every head of an account on a person's server carries the genesis's `!server` (crypto objects spec, rule 367), and the core writes it into
  // what it signs: a digest or a statement made over these members must already hold it, or it fails once the head is signed
  const server = isMap(last.ext) ? last.ext[SERVER_EXT] : undefined;
  const ext: TapeMap = { ...(typeof vault === "number" ? { vault } : {}), ...(server instanceof Uint8Array ? { [SERVER_EXT]: server } : {}) };
  return { ...place, devices, scopes: Array.isArray(last.scopes) ? last.scopes : [], ...wrap, ...(Object.keys(ext).length > 0 ? { ext } : {}) };
}

/** The head extension that names the server an account lives on. */
const SERVER_EXT = "!server";

/**
 * The core's answer, or a throw answered as a refusal with its class's name: a device's own objects never reach a caller's catch. The crypto
 * package's own error says what broke in its message's head, before any `: `, which names an operation, an argument or a rule and never a
 * value (a broken instance's cause comes after it): that head is the refusal's `detail`.
 */
function refusedOnThrow<T>(call: () => Result<T>): Answer<T> {
  try {
    return call();
  } catch (error) {
    return thrown(error);
  }
}

/** `refusedOnThrow` for a call that settles later: a rejection is a refusal, as a throw is. */
async function refusedOnReject<T>(call: () => Promise<Result<T>>): Promise<Answer<T>> {
  try {
    return await call();
  } catch (error) {
    return thrown(error);
  }
}

function thrown<T>(error: unknown): Answer<T> {
  const code = asCode(`threw:${error instanceof Error ? error.name : "NonError"}`);
  const [head = ""] = error instanceof Error && error.name === "SyloCryptoError" ? error.message.split(": ") : [];
  return head === "" ? { ok: false, code } : { ok: false, code, detail: asCode(head) };
}

/** The epochs `head` adds to `before` (none for a genesis) of the scopes a web device may hold (crypto objects spec, rule 253), in the head's order. */
function epochsAdded(before: TapeMap | undefined, head: TapeMap): { scope: string; epoch: number }[] {
  const held = new Set<string>();
  for (const entry of Array.isArray(before?.scopes) ? (before.scopes as TapeMap[]) : []) {
    held.add(`${String(entry.scope)}/${String(entry.epoch)}`);
  }
  const added: { scope: string; epoch: number }[] = [];
  for (const entry of Array.isArray(head.scopes) ? (head.scopes as TapeMap[]) : []) {
    const { scope, epoch } = entry;
    if (typeof scope === "string" && typeof epoch === "number" && WEB_HOLDABLE.includes(scope) && !held.has(`${scope}/${epoch}`)) {
      added.push({ scope, epoch });
    }
  }
  return added;
}

/** The web entries a decoded head lists (crypto objects spec, rule 246), by id in base64url, each with its `until`. */
function webEntriesOf(decoded: { readonly ok: boolean; readonly object?: TapeMap }): Map<string, number> {
  const entries = new Map<string, number>();
  const devices = decoded.ok && decoded.object !== undefined && Array.isArray(decoded.object.devices) ? (decoded.object.devices as TapeMap[]) : [];
  for (const entry of devices) {
    if (entry.web === true && typeof entry.until === "number" && entry.id instanceof Uint8Array) {
      entries.set(encodeBase64url(entry.id), entry.until);
    }
  }
  return entries;
}

/** The most statements the core checks in one run of a contact's line (rule 350, step 1). */
const WALK_PAGE = 256;

/** A pin given to walk from that is none (rule 349): the contact waits for the person to link again. */
const NO_START = "no_start";

/**
 * What `verify_person` is given of a served line (rule 350): statement 0, and the statements from the held pin's on, or from statement 1 at
 * first sight; with `at`, none past that statement, and `stale_line` where the line doesn't reach it yet.
 */
/** The first id a walk checks statement 0 against: the one from a link or a join proof, at first sight alone; a held pin fixes it already. */
function firstIdFor(input: SignPinInput, held: Pinned | null): Uint8Array | null {
  return held === null ? (input.firstId ?? null) : null;
}

function walkOf(input: SignPinInput, held: Pinned | null): Result<{ readonly first: Uint8Array; readonly line: readonly Uint8Array[] }> {
  const first = input.line[0];
  if (first === undefined || (input.at !== undefined && input.line.length <= input.at.n)) {
    return { ok: false, code: "stale_line" };
  }
  const from = held === null ? 1 : held.n;
  return { ok: true, first, line: input.line.slice(from, input.at === undefined ? undefined : input.at.n + 1) };
}

function isMap(value: TapeMap[string]): value is TapeMap {
  return typeof value === "object" && value !== null && !(value instanceof Uint8Array) && !Array.isArray(value);
}

/** What a task key reaches beyond the chats and Personal Info, as a list for the check's sentence; empty when it reaches nothing more. */
function reachWords(accounts: boolean, signIns: boolean): string {
  if (accounts && signIns) {
    return t`your connected accounts and your browser sign-ins`;
  }
  if (accounts) {
    return t`your connected accounts`;
  }
  return signIns ? t`your browser sign-ins` : "";
}

/**
 * What the check says for a task key. It is the whole consent (crypto objects spec, rule 32), so it says what the key does: how long, and what it reaches beyond
 * the chats and Personal Info every task key reads, the connected accounts and a browser's sign-ins, as a Vault request names its site. The task's title is
 * the model's, so it is set apart by quotes and kept short.
 */
export function taskPrompt(title: string | undefined, days: number, scopes: readonly string[]): string {
  const plain = (title ?? "").replace(/["\u201c\u201d\s]+/g, " ").trim();
  const short = plain.length > TASK_TITLE_CHARS ? `${plain.slice(0, TASK_TITLE_CHARS - 1).trimEnd()}\u2026` : plain;
  const accounts = scopes.includes("connectors");
  const signIns = scopes.includes("profile");
  const long = plural(days, { one: "for up to a day", other: "for up to # days" });
  const reach = reachWords(accounts, signIns);
  if (short === "") {
    return reach === ""
      ? t`Confirm it's you to let your Sylo keep working on this ${long} while you're away`
      : t`Confirm it's you to let your Sylo keep working on this ${long} while you're away, with ${reach}`;
  }
  if (reach === "") {
    return t`Confirm it's you to let your Sylo keep working on "${short}" ${long} while you're away`;
  }
  return t`Confirm it's you to let your Sylo keep working on "${short}" ${long} while you're away, with ${reach}`;
}

/** Scope order (crypto objects spec, rule 44): by scope, comparing the names' UTF-8 bytes with a prefix first, then by epoch. */
function scopeOrder(a: TapeMap, b: TapeMap): number {
  const encoder = new TextEncoder();
  const byScope = compareBytes(encoder.encode(String(a.scope)), encoder.encode(String(b.scope)));
  return byScope === 0 ? Number(a.epoch) - Number(b.epoch) : byScope;
}

function idOf(entry: TapeMap[string]): Uint8Array {
  const id = typeof entry === "object" && entry !== null && !(entry instanceof Uint8Array) && !Array.isArray(entry) ? (entry as TapeMap).id : undefined;
  return id instanceof Uint8Array ? id : new Uint8Array();
}

function compareBytes(left: Uint8Array, right: Uint8Array): number {
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return left.length - right.length;
}

/**
 * The keys the platform made for a new device: their tag, the device keys' roles and public halves, the vault key's public half, and where
 * the platform made the weakest of the device keys.
 */
interface MadeKeys {
  readonly tag: string;
  readonly keys: readonly PlatformKey[];
  readonly vaultPk: Uint8Array;
  readonly level: KeyLevel;
}

/** A dev device's move under way: the keys the platform made for the new device, and the new device the core made with them. */
interface Moving {
  readonly keys: PlatformKeys;
  readonly made: MadeKeys;
  readonly device: PlatformDevice;
  /** A Mac's move, which keeps this note until the device it replaces is removed. */
  readonly note?: MoveNote;
}

const PURPOSES = ["background", "biometric", "passcode", "vault"] as const;
/** Key levels from the weakest. */
const LEVELS: readonly KeyLevel[] = ["software", "tee", "tpm", "strongbox", "secure-enclave"];

/**
 * The marker a new device's entry carries for keys its platform made in software (crypto objects spec, rules 57 and 244), where the platform
 * says so (`marksSoftware`, the desktop): `soft`, or `dev` for a development build's. Keys in secure hardware, and a phone's, carry none.
 */
function markerOf(keys: PlatformKeys, made: MadeKeys): { readonly marker?: DeviceMarker } {
  if (keys.marksSoftware !== true || made.level !== "software") {
    return {};
  }
  return { marker: keys.softwareFallback() ? "dev" : "soft" };
}

/**
 * A new device's keys, made by the platform under a fresh tag: the background key, a biometric key while the phone's biometrics are set up,
 * a passcode key (on a simulator without a passcode, a software one with no check of its own), and the vault key. A device needs at least one
 * presence key (crypto objects spec, rule 59): with neither, nothing is kept. A failure's code names the step: `no_check` when the phone has no
 * check set up, else `keys:<step>:<error>`, the step being the tag's random bytes, a key's role, or `presence` for both presence keys.
 */
async function makeKeys(keys: PlatformKeys): Promise<MadeKeys> {
  let tag: string;
  try {
    tag = encodeBase64url(randomBytes(TAG_BYTES));
  } catch (error) {
    throw new DeviceUnavailable("the phone gave no random bytes for its keys' tag", { cause: error, code: `keys:tag:${nativeCode(error)}` });
  }
  let step = "background";
  const made: PlatformKey[] = [];
  const levels: KeyLevel[] = [];
  let presenceError: unknown;
  const make = async (role: KeyRole, purpose: "background" | "biometric" | "passcode" | "presence-fallback" = role) => {
    const generated = await keys.generate(keyAlias(tag, role), purpose);
    made.push({ role, pk: generated.publicKey });
    levels.push(generated.level);
  };
  const tryPresence = (role: KeyRole, purpose?: "presence-fallback") =>
    make(role, purpose).then(
      () => true,
      (error: unknown) => {
        presenceError = error;
        return false;
      },
    );
  try {
    await make("background");
    step = "presence";
    if (keys.biometrics() === "available") {
      await tryPresence("biometric");
    }
    if (!(await tryPresence("passcode")) && keys.softwareFallback()) {
      await tryPresence("passcode", "presence-fallback");
    }
    if (!made.some((key) => key.role !== "background")) {
      const code =
        presenceError === undefined || nativeCode(presenceError).startsWith("ERR_UNAVAILABLE") ? "no_check" : `keys:presence:${nativeCode(presenceError)}`;
      throw new DeviceUnavailable("this phone has no biometrics or passcode set up for a presence key", { code });
    }
    step = "vault";
    const vault = await keys.generate(keyAlias(tag, "vault"), "vault");
    const level = LEVELS.find((each) => levels.includes(each)) ?? "software";
    return { tag, keys: made, vaultPk: vault.publicKey, level };
  } catch (error) {
    removeKeys(keys, tag);
    throw error instanceof DeviceUnavailable
      ? error
      : new DeviceUnavailable("the phone couldn't make this device's keys", { cause: error, code: `keys:${step}:${nativeCode(error)}` });
  }
}

/** Tells `onMade` that a device was made: anything it throws is dropped, as an onlooker never changes how a device opens. */
function tellMade(onMade: OpenOptions["onMade"], id: Uint8Array, ms: number): void {
  try {
    // a copy: the device's own id is never handed to an onlooker that could change its bytes
    onMade?.({ id: id.slice(), ms });
  } catch {
    // an onlooker's own failure is its own
  }
}

/**
 * A platform error as a code, content-free: the key module's own (`ERR_KEY_FAILURE`), or the error's class, with the OS status its message
 * ends with when it has one (`ERR_KEY_FAILURE:-34018`, a Keychain call refused for a missing entitlement).
 */
function nativeCode(error: unknown): string {
  if (!(error instanceof Error)) {
    return "NonError";
  }
  const code: unknown = Reflect.get(error, "code");
  const named = typeof code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : errorName(error);
  const message = error.message.trimEnd();
  const status = message.slice(message.lastIndexOf(" ") + 1);
  return /^-?\d{1,10}$/.test(status) ? `${named}:${status}` : named;
}

function errorName(error: Error): string {
  return /^\w{1,40}$/.test(error.name) ? error.name : "Error";
}

/** `text` as a code an error event's tag holds: 1 to 64 letters, digits and `_ . : -`, anything else made `_`. */
export function asCode(text: string): string {
  const code = text.replaceAll(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 64);
  return code === "" ? "unknown" : code;
}

/**
 * Refuses to take away anything a tag's new root key needs: while one is kept beside the vault (rotation-keep.ts), neither the vault nor
 * the tag's keys go, since without the vault key that new key could never be opened, and it may be the account's only copy.
 */
function refuseWhileKept(keys: PlatformKeys, tag: string): void {
  if (keepsNext(keys, tag)) {
    throw new DeviceUnavailable("a new root key is kept under these keys", { code: "rotation_kept" });
  }
}

/** Erases the vault a platform device opens from and the copy a stopped write left beside it, unless its tag keeps a new root key. */
function eraseVault(keys: PlatformKeys, tag: string): void {
  refuseWhileKept(keys, tag);
  // the copy first: one left alone by a stop between the two would bring the device back at the next open
  keys.erase(againName(tag));
  keys.erase(vaultName(tag));
}

function removeKeys(keys: PlatformKeys, tag: string): void {
  refuseWhileKept(keys, tag);
  for (const purpose of PURPOSES) {
    keys.remove(keyAlias(tag, purpose));
  }
}

/** Seals what a platform device keeps between launches to its vault key, and stores it on this phone only. */
async function keepVault(keys: PlatformKeys, made: MadeKeys, device: PlatformDevice): Promise<void> {
  const sealed = device.sealVault(made.vaultPk);
  if (!sealed.ok) {
    throw new DeviceUnavailable(`the crypto core refused to seal this device: ${sealed.code}`);
  }
  keys.store(vaultName(made.tag), sealed.vault);
}

/**
 * The platform device a phone kept, as `openVaultOf` says. A vault sealed again whose write was stopped or refused left a copy beside it
 * (`rewriteVault`): where the vault is damaged and the copy opens, that is the device, and the vault is mended from it. A mending that fails costs
 * nothing: the copy stays, the device is still the answer, `copyOnly` says so, and the next open mends again. A vault that isn't damaged is never
 * written over, whatever kept it from opening now: the copy may be from before a lock-out, with the old root key.
 */
async function openPlatform(crypto: SyloCrypto, keys: PlatformKeys, tag: string): Promise<OpenedPlatform> {
  const vault = keys.load(vaultName(tag));
  const opened = await openVaultOf(crypto, keys, tag, vault);
  const copy = keys.load(againName(tag));
  if (copy === undefined) {
    return opened;
  }
  if ("device" in opened) {
    // another instance may have written the vault in that wait, and been refused: the copy is then the one record that opens
    const now = keys.load(vaultName(tag));
    if (vault === undefined || now === undefined || compareBytes(now, vault) !== 0) {
      return { ...opened, copyOnly: true };
    }
    dropCopy(keys, tag);
    return opened;
  }
  if (!isDamaged(opened)) {
    return opened;
  }
  const kept = await openVaultOf(crypto, keys, tag, copy);
  if (!("device" in kept)) {
    // the copy says what became of the device: one that only fails to open now isn't gone
    return isDamaged(kept) ? opened : kept;
  }
  try {
    mendVault(keys, tag, copy);
    return kept;
  } catch {
    return { ...kept, copyOnly: true };
  }
}

/**
 * Sees to a copy an earlier write left beside the vault (`rewriteVault`), before the vault is written again. Throws where the copy may still be the only
 * record that opens, or none opened and one may yet; where both are damaged nothing is lost by writing over them.
 */
async function settleCopy(crypto: SyloCrypto, keys: PlatformKeys, tag: string): Promise<void> {
  if (keys.load(againName(tag)) === undefined) {
    return;
  }
  const opened = await openPlatform(crypto, keys, tag);
  if ("device" in opened) {
    opened.device.drop();
  }
  if ("device" in opened ? opened.copyOnly === true : !isDamaged(opened)) {
    throw new DeviceUnavailable("the vault isn't mended from its copy yet", { code: "mark:copy_only" });
  }
}

/**
 * `copyOnly`: the copy beside the vault may be the only record that opens. `failed`: `now` where the platform's key didn't answer, `content` where the
 * core refused what the record holds.
 */
type OpenedPlatform = { readonly device: PlatformDevice; readonly copyOnly?: true } | { readonly gone: string } | { readonly failed: "now" | "content" };

/** Whether a kept record isn't there or isn't whole, whatever the platform's keys say: nothing is lost where it is written over. */
function isDamaged(opened: OpenedPlatform): boolean {
  return "gone" in opened ? opened.gone === "vault" || opened.gone === "vault_read" : "failed" in opened && opened.failed === "content";
}

/**
 * The platform device a phone kept, from its vault, opened with the vault key's answer to the point the core asks about, and checked against
 * the keys the platform holds under its tag now. `gone` names what is gone or another (a restore to another phone, a key the platform dropped):
 * `vault`, `vault_key`, `vault_read`, `key:<role>`; `failed` when what the phone holds didn't open now.
 */
async function openVaultOf(crypto: SyloCrypto, keys: PlatformKeys, tag: string, vault: Uint8Array | undefined): Promise<OpenedPlatform> {
  const vaultPk = keys.publicKey(keyAlias(tag, "vault"));
  if (vault === undefined || vaultPk === undefined) {
    return { gone: vault === undefined ? "vault" : "vault_key" };
  }
  const named = crypto.vaultKey(vault);
  if (!named.ok || compareBytes(named.vaultPk, vaultPk) !== 0) {
    return { gone: named.ok ? "vault_key" : "vault_read" };
  }
  const asked = crypto.requestVault(vault);
  if (!asked.ok) {
    return { gone: "vault_read" };
  }
  let shared: Uint8Array;
  try {
    shared = await keys.agree(keyAlias(tag, "vault"), asked.point);
  } catch {
    asked.request.drop();
    return { failed: "now" };
  }
  const opened = crypto.openVault({ request: asked.request, vault, shared });
  if (!opened.ok) {
    return { failed: opened.code === "open_failed" || opened.code === "invalid_object" ? "content" : "now" };
  }
  const lost = opened.device.info().keys.find((key) => {
    const now = keys.publicKey(keyAlias(tag, key.role));
    return now === undefined || compareBytes(now, key.pk) !== 0;
  });
  if (lost !== undefined) {
    opened.device.drop();
    return { gone: `key:${lost.role}` };
  }
  return { device: opened.device };
}

/** Keeps a device in `slot` with the heads of its account it knows, the first its genesis: a dev device's file, or a platform device's tag. */
async function keep(store: DeviceStore, slot: string, kept: Kept, heads: readonly Uint8Array[], sentUnder?: string): Promise<void> {
  const where = kept.kind === "dev" ? { file: encodeBase64url(kept.file) } : { platform: kept.tag, ...(kept.level === undefined ? {} : { level: kept.level }) };
  await store.set(slot, JSON.stringify({ ...where, heads: heads.map(encodeBase64url), ...(sentUnder === undefined ? {} : { sentUnder }) }));
}

/**
 * The account a genesis head starts, base64url: the head's own id (crypto objects spec, rule 56), read without checking the chain, which a
 * rotation record's owner is named by. Empty for bytes that aren't a head, which no record's owner matches.
 */
function genesisAccount(crypto: SyloCrypto, genesis: Uint8Array): string {
  const decoded = crypto.decodeObject("bundle", genesis);
  return decoded.ok ? encodeBase64url(decoded.id) : "";
}

/**
 * A kept platform device opened from its vault, once what it keeps of a rotation is settled (rotation-keep.ts): the vault's device, or why
 * there is none, and the heads it keeps afterwards.
 */
async function openSettled(
  crypto: SyloCrypto,
  keys: PlatformKeys,
  saved: Extract<Saved, { kind: "platform" }>,
  home: Home,
): Promise<{ readonly opened: Awaited<ReturnType<typeof openPlatform>>; readonly heads: readonly Uint8Array[] }> {
  const at: KeptAt = {
    store: home.store,
    slot: home.slot,
    keys,
    owner: { account: genesisAccount(crypto, saved.heads[0] ?? new Uint8Array()), tag: saved.tag },
  };
  const pin = (pinned: readonly Uint8Array[]): Promise<void> =>
    keep(home.store, home.slot, { kind: "platform", tag: saved.tag, keys, level: saved.level }, pinned, saved.sentUnder);
  // Only a device whose cache says a head was seen stored has anything to settle: every other launch reads one key and goes on. A new
  // key that doesn't read is not settled now and not a reason to have no device: it stays as it is, and the device list says so.
  const settle = (): Promise<readonly Uint8Array[]> =>
    settleStored(at, saved.heads, pin).catch((error: unknown) => {
      if (isUnread(error)) {
        return saved.heads;
      }
      throw error;
    });
  // A swap that died among its writes left the note that its head was seen stored, written before the swap began: this takes it up again.
  // Without that note nothing here says the chain holds the head, and no new key is ever taken on less.
  const heads = (await hasRecord(home.store, home.slot)) ? await settle() : saved.heads;
  const opened = await openPlatform(crypto, keys, saved.tag);
  return { opened, heads };
}

/** Whether an error is a kept rotation that is there and doesn't read (rotation-keep.ts). */
function isUnread(error: unknown): boolean {
  return typeof error === "object" && error !== null && Reflect.get(error, "code") === "rotation_unread";
}

/** Throws when `slot` holds a device already: another device's record is never written over. */
async function refuseTaken(store: DeviceStore, slot: string): Promise<void> {
  if ((await store.get(slot)) !== undefined) {
    throw new DeviceUnavailable("another device is kept there", { code: "slot_taken" });
  }
}

/** The account a kept record's heads are, base64url, read without its keys; undefined when they don't read as a chain. */
function keptAccount(crypto: SyloCrypto, text: string): string | undefined {
  const saved = parseSaved(text);
  const opened = saved === undefined ? undefined : crypto.openChain({ heads: [...saved.heads], pinned: null });
  return opened?.ok === true ? encodeBase64url(opened.chain.last().account) : undefined;
}

/** Why a Mac's device doesn't move: the system's store makes software keys on this Mac too, so nothing would be gained. */
const NO_HARDWARE = "no_hardware";

/** What a Mac's move keeps in the device's store between its steps: the device it replaces (id and tag), the keys it made and when it began. */
interface MoveNote {
  /** The id of the device being replaced, base64url. */
  readonly from: string;
  /** The tag its keys are named by, which `retire` erases once it is removed. */
  readonly fromTag: string;
  /** The tag of the keys made for the new device. */
  readonly tag: string;
  readonly level: KeyLevel;
  readonly at: number;
}

/**
 * The backend and the edge a removal reaches, and (`hostFollowed`) whether the Mac's host link has followed this device through the move: false
 * while it is still made under the device being removed, or while the page can't tell yet. Absent where there are no hands: nothing to wait for.
 */
export type RetireTarget = BackendTarget & { readonly edgeOrigin: string; readonly hostFollowed?: () => Promise<boolean> };

/**
 * What the Mac's own host is handed with a token (client protocol, rule 972): this device's keys' tag, the newest head it verified, the
 * account's chain, and (read-only) whether it is the result of a Mac's move that is not finished.
 */
export interface HostDeviceView {
  readonly tag: string;
  readonly head: Uint8Array;
  readonly heads: readonly Uint8Array[];
  readonly moving: { readonly retiring: boolean; readonly at: number | undefined };
}

/** How removing the device a Mac's move replaced went: done, or the step it stopped at as a content-free code. */
export type Retired = { readonly ok: true } | { readonly ok: false; readonly failure: string };

const noteKey = (slot: string): string => `${slot}.moving`;

async function readNote(store: DeviceStore, slot: string): Promise<MoveNote | undefined> {
  const text = await store.get(noteKey(slot));
  if (text === undefined) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(text);
    const from = Reflect.get(value as object, "from");
    const fromTag = Reflect.get(value as object, "fromTag");
    const tag = Reflect.get(value as object, "tag");
    const level = LEVELS.find((each) => each === Reflect.get(value as object, "level"));
    const at = Reflect.get(value as object, "at");
    const isTag = (each: unknown): each is string => typeof each === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(each);
    return typeof from === "string" && isTag(fromTag) && isTag(tag) && level !== undefined && typeof at === "number"
      ? { from, fromTag, tag, level, at }
      : undefined;
  } catch {
    return undefined;
  }
}

async function keepNote(store: DeviceStore, slot: string, note: MoveNote): Promise<void> {
  await store.set(noteKey(slot), JSON.stringify(note));
}

async function clearNote(store: DeviceStore, slot: string): Promise<void> {
  await store.delete(noteKey(slot));
}

/**
 * The keys a kept device moves to the system's: a Mac's device made under software keys while its key folder still holds them and the
 * system's store now makes keys of its own (not a development build's, which keeps software keys for good). None for any other device.
 */
function hardensTo(kept: Kept): PlatformKeys | undefined {
  if (kept.kind !== "platform" || kept.level !== "software") {
    return undefined;
  }
  const { keys } = kept;
  return keys.marksSoftware === true && keys.legacy?.() === true && !keys.softwareFallback() ? keys : undefined;
}

/**
 * The members of a head's `ext` that are that head's alone and never go on to the next: a change statement, a home move, and, from change
 * `rotate` of the crypto objects spec, a committed recovery key with the statements that sign for it and a rotation (rules 330, 332 and 336).
 * A head that carried one of them on would be refused: a `recovery` or a `!rotate` with no statement of its own, or statements for another head.
 */
const ONE_HEAD_ONLY: ReadonlySet<string> = new Set(["change", "homing", "recovery", "signers", "trust", "!rotate"]);

/** `base` with whatever the last head's `ext` carries but what was that head's alone (`ONE_HEAD_ONLY`): a head that only adds or drops a device. */
function withCarriedExt(base: TapeMap, last: TapeMap): TapeMap {
  const carried = isMap(last.ext) ? Object.entries(last.ext).filter(([name]) => !ONE_HEAD_ONLY.has(name)) : [];
  return carried.length === 0 ? base : { ...base, ext: { ...(isMap(base.ext) ? base.ext : {}), ...Object.fromEntries(carried) } };
}

type Saved =
  | { readonly kind: "dev"; readonly file: Uint8Array; readonly heads: readonly Uint8Array[]; readonly sentUnder: string | undefined }
  | {
      readonly kind: "platform";
      readonly tag: string;
      readonly level: KeyLevel | undefined;
      readonly heads: readonly Uint8Array[];
      readonly sentUnder: string | undefined;
    };

/** The session a record says its genesis was sent under: a non-empty string, else none. */
function sessionNamed(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

// A device kept before it knew its account's chain kept its genesis alone, under `genesis`.
function parseSaved(text: string | undefined): Saved | undefined {
  if (text === undefined) {
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const member = (name: string): unknown => (typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined);
  const kept = member("heads");
  const heads: Uint8Array[] = [];
  for (const entry of Array.isArray(kept) ? kept : [member("genesis")]) {
    const head = typeof entry === "string" ? decodeBase64url(entry) : undefined;
    if (head === undefined) {
      return undefined;
    }
    heads.push(head);
  }
  if (heads.length === 0) {
    return undefined;
  }
  // a record without `sentUnder` has never been sent
  const sentUnder = sessionNamed(member("sentUnder"));
  const tag = member("platform");
  if (typeof tag === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(tag)) {
    const level = LEVELS.find((each) => each === member("level"));
    return { kind: "platform", tag, level, heads, sentUnder };
  }
  const file = member("file");
  const fileBytes = typeof file === "string" ? decodeBase64url(file) : undefined;
  return fileBytes === undefined ? undefined : { kind: "dev", file: fileBytes, heads, sentUnder };
}
