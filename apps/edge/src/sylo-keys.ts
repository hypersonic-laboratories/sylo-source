// Your Sylo's keys: a crypto core instance of its own, the activation it makes when it starts (crypto objects spec, rules 43 and 102), its
// account's pinned key bundle chain, the session and sub-intents a device signed for this activation, and the routine and grant releases
// the key-release Worker sealed to it, whose keys the instance holds. The Durable Object keeps one of these in an instance field and never
// anywhere else: objects of one class share an isolate.
import {
  type Activation,
  type BackupSealer,
  type BundleChain,
  type CancelRecord,
  type ChannelOpener,
  type CompiledModule,
  type Context,
  type CutPart,
  type DecodedObject,
  type Empty,
  type Environment,
  type HomeChannel,
  type ItemBody,
  isDropped,
  type PackageFile,
  type PackageFileList,
  type PersonChecked,
  type Pinned,
  type PreapprovalCoverage,
  type Result,
  type RoutineCoverage,
  type ScopeEpoch,
  type SignedBy,
  SyloCrypto,
  type TapeMap,
  type TraceKey,
  type Uncovered,
  type VerifiedApproval,
  type VerifiedConsent,
  type VerifiedEnvelope,
  type VerifiedHostFillKey,
  type VerifiedHostProof,
  type VerifiedIntent,
  type VerifiedLockStatement,
  type VerifiedPreapproval,
  type VerifiedRequestProof,
  type VerifiedUnlock,
} from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { PeersReason } from "@sylo/protocol/client/requests";
import { receiptKey } from "@sylo/protocol/keyrelease/key-set";
import { RENEW_ABOVE_BYTES } from "./core-memory.ts";
import { type CostCounter, costKind } from "./cost-meter.ts";
import { HOME_RECEIPTS, type ReceiptKeys } from "./keyrelease.ts";
import { OpenedMemo } from "./opened-memo.ts";
import type { ExpectedPackage, ManifestOutline, MoveManifest, PackageBeingOpened } from "./package.ts";
import { type EnvelopeHeader, type PeersEpochs, reachable } from "./peer-store.ts";
import { type Resealed, type SealedScope, SealedStoreLocked, SealedStoreUnavailable, type Sealer, type SealingContext } from "./sealed-store.ts";
import type { InstanceFor } from "./services/services.ts";

/**
 * Where newer heads of the account's chain come from: the backend's `get_bundle`, from a `seq` on. Rejects with `AccountUnknown` when the
 * backend holds no such account, and with any other error when it can't be asked.
 */
export type HeadSource = (from: number) => Promise<readonly Uint8Array[]>;

/** The backend's answer that it holds no such account (`unknown_account`), as after the account's purge. */
export class AccountUnknown extends Error {
  constructor() {
    super("the backend holds no such account");
    this.name = "AccountUnknown";
  }
}

/**
 * An intent whose keys the instance holds until it expires or they're dropped: a session or sub-intent a device signed for this activation,
 * or a routine intent, a renewal or a browser's grant (a web intent) the key-release Worker released to it, with the receipt that binds it
 * to this activation.
 */
/** The longest a web login of a shared computer lasts, with room for a clock's slack: the person's own computer's lasts 30 days (crypto objects spec, rule 116). */
export const SHARED_WEB_MAX_MS = 24 * 60 * 60_000;

export interface LiveIntent {
  readonly id: Uint8Array;
  /** The id in base64url, as `Sylo-Intent` carries it. */
  readonly idText: string;
  readonly kind: "session" | "sub" | "routine" | "renewal" | "web" | "task";
  readonly bytes: Uint8Array;
  readonly exp: number;
  readonly scopes: readonly ScopeEpoch[];
  /** A release's receipt, which every request under its intent carries (backend API spec, rule 82); none for a device's own intent. */
  readonly receipt?: Uint8Array;
  /** The device whose key signed a device's own intent. */
  readonly device?: Uint8Array;
  /** The key id of the key that signed a device's own intent, as the intent names it (`by`) and the core verified it. */
  readonly by?: Uint8Array;
  /** A renewal's release only: the intent it renews, which a home's gateway checks the receipt's run against (the home spec, rule 26). */
  readonly parent?: Uint8Array;
  /** A one-turn intent of a home (crypto objects spec, rule 277): its keys serve the one turn a held message asks for. */
  readonly oneTurn?: boolean;
  /** A sub-intent that names `peers`, released to send alone (client protocol, rule 1170): its secret seals, and nothing is opened by it. */
  readonly sendsOnly?: true;
}

/**
 * A task's use of the keys, as opposed to work that is no task's (which names no holder): the task's own release by its intent's id, or null for a task that
 * holds no key of its own. A task is never served by another task's release (key release spec, rule 71).
 */
export interface Holder {
  readonly release: string | null;
}

/** A release opened: the intent its keys are held under, and its receipt's id and place in the account's receipt chain. */
export interface OpenedRelease {
  readonly live: LiveIntent;
  readonly receiptId: Uint8Array;
  readonly seq: number;
}

/**
 * Why a session's keys weren't taken: a code of the crypto objects spec, `unknown_account` when the backend holds no such account, or
 * `no_chain` when the account's chain couldn't be had otherwise.
 */
export type SessionRefusal = { readonly ok: false; readonly code: string };

/** Something asked a relay's instance for an activation or a key, which it never holds (the home spec, rule 12). */
export class RelayHoldsNoKeys extends Error {
  constructor() {
    super("a relay makes no activation");
    // biome-ignore lint/security/noSecrets: the error's own name, not a secret.
    this.name = "RelayHoldsNoKeys";
  }
}

/** A failure the store can't recover from: an envelope that should open and doesn't, with the crypto core's code. */
export class SealedOpenFailed extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`an envelope didn't open: ${code}`);
    this.name = "SealedOpenFailed";
    this.code = code;
  }
}

const SCHEMA = "CREATE TABLE IF NOT EXISTS chain_heads (seq INTEGER PRIMARY KEY, head BLOB NOT NULL)";
/**
 * The rotation record (crypto objects spec, rule 342): how many rotation heads the pinned chain holds, kept apart from the heads so that a
 * pin reset, which clears them, leaves it. A chain with fewer is refused from then on. Public metadata, like the pin.
 */
const ROTATIONS_KEY = "chain.rotations";
/**
 * The least time between two fetches of the backend's chain that heads on the cancel route ask for (backend API spec, rule 202): 30
 * seconds. Whoever holds the root key a rotation replaces can still sign a head that asks, so the asking is bounded, not only checked.
 */
export const SERVED_COOLDOWN_MS = 30_000;
/**
 * After a rotation-shaped head on the cancel route fails the object's own check, how long no other one is checked (rule 202): 5 seconds.
 * The check reads and verifies every head the object keeps up to the head's `prev`, for a request that carries no credential.
 */
export const UNVERIFIED_COOLDOWN_MS = 5_000;

/** The scopes whose records a move back may seal again (`resealRecord`): every scope of records your Sylo seals. */
const RESEALED_SCOPES: readonly SealedScope[] = Object.freeze(["conversation", "core", "connectors", "profile", "files"]);

/** The core's lock operations the files desk uses (`crypto/core/src/lock.rs`): a subset of `SyloCrypto`, so a test or a home can give its own. */
export interface LockCore {
  itemKey(): Result<{ readonly ik: Uint8Array }>;
  itemWrap: SyloCrypto["lockItemWrap"];
  seal: SyloCrypto["lockSeal"];
  open: SyloCrypto["lockOpen"];
}

export class SyloKeys implements Sealer {
  /** Told of each open and seal, by kind and size only, so an event's crypto cost can be logged beside its CPU time (`cost-meter.ts`). */
  costs: CostCounter | undefined;
  /** The account this object belongs to, from its own name. */
  readonly account: Uint8Array;
  #crypto: SyloCrypto;
  /** The activation, made the first time something needs it (crypto objects spec, rule 102); never in a relay's instance (`holdNoKeys`). */
  #made: Activation | undefined;
  /** Set for a relay: this instance never makes an activation, and so never holds a key of the person's (the home spec, rule 12). */
  #keyless: boolean = false;
  /** Set once a home's ticket names this activation, whose channels then live in this instance (`giveBackMemory`). */
  #ticketed: boolean = false;
  /** What this instance made for a holder of its own, who may still use it: a call's key, a package's part or opening. */
  readonly #lent = new Set<{ drop(): void }>();
  readonly #storage: DurableObjectStorage;
  readonly #now: () => number;
  #chain: BundleChain | undefined;
  /** Whether the backend's last answer for the chain was that it holds no such account. */
  #accountUnknown = false;
  /** Live intents by id, newest last. */
  readonly #intents = new Map<string, LiveIntent>();
  #pinMoved: ((heads: readonly Uint8Array[]) => void) | undefined;
  /** When a head on the cancel route last had this object fetch the backend's chain (`takeHead`); in memory, so a restart forgets it. */
  #servedAt: number | undefined;
  /** How many such fetches are under way: one at most. */
  #serving = 0;
  /** When a rotation-shaped head on the cancel route last failed this object's own check (`takeHead`); in memory. */
  #unverifiedAt: number | undefined;
  /** What the pin's last move over a rotation head did to the devices (`rotationKept`); none for any other move. */
  #kept: RotationKept | undefined;
  /** Told whenever keys come or go (`onKeysChanged`). */
  readonly #keysChanged = new Set<() => void>();
  /**
   * The records opened since keys last came or went, so a sync read on every reconnect opens only what changed (`opened-memo.ts`). Plaintext in
   * this instance's memory only, like the keys; dropped with any change of them (`#changed`), the pin's move and `destroy`.
   */
  readonly #opened = new OpenedMemo();
  /** The earliest expiry among the intents held when the keys last changed: from then on the memo may stand on an intent that has lapsed. */
  #memoValidUntil = Number.POSITIVE_INFINITY;

  /**
   * `instance` is the environment the core serves, or with it the server a standalone server's instances are made for (`instanceOptions`): an instance
   * with a server opens only an account whose chain names it (crypto objects spec, rule 367).
   */
  constructor(module: CompiledModule, instance: Environment | InstanceFor, account: Uint8Array, storage: DurableObjectStorage, now: () => number = Date.now) {
    this.account = account.slice();
    this.#storage = storage;
    this.#now = now;
    this.#crypto = SyloCrypto.instantiate(module, typeof instance === "string" ? { environment: instance } : instance);
    storage.sql.exec(SCHEMA);
    this.#chain = this.#openStored();
  }

  /** The activation, made now if none was; a relay's instance refuses to make one. */
  get #activation(): Activation {
    if (this.#made === undefined) {
      if (this.#keyless) {
        throw new RelayHoldsNoKeys();
      }
      this.#made = this.#crypto.createActivation();
    }
    return this.#made;
  }

  /**
   * Makes this instance a relay's for good: it makes no activation from now on, so it opens no intent, release or envelope and signs no
   * request (the home spec, rules 11 and 12). Throws if it made one already, which only a cloud Sylo's instance does.
   */
  holdNoKeys(): void {
    if (this.#made !== undefined) {
      throw new RelayHoldsNoKeys();
    }
    this.#keyless = true;
  }

  /** Whether this instance made an activation: never for a relay. */
  get madeActivation(): boolean {
    return this.#made !== undefined;
  }

  /** The device the pinned chain's last head names as the home (crypto objects spec, rule 265), or null for a Sylo in the cloud or no chain. */
  home(): Uint8Array | null {
    return this.#chain?.home() ?? null;
  }

  /** A home ticket checked against the pinned chain (crypto objects spec, rule 269); `no_chain` before it pins one. */
  verifyHomeTicket(input: Parameters<BundleChain["verifyHomeTicket"]>[0]): ReturnType<BundleChain["verifyHomeTicket"]> {
    return this.#chain === undefined ? { ok: false, code: "no_chain" } : this.#chain.verifyHomeTicket(input);
  }

  /** A move statement checked against the pinned chain and this object's clock (crypto objects spec, rule 279); `no_chain` before it pins one. */
  verifyHomeMove(input: Omit<Parameters<BundleChain["verifyHomeMove"]>[0], "now"> & { readonly now?: number }): ReturnType<BundleChain["verifyHomeMove"]> {
    return this.#chain === undefined ? { ok: false, code: "no_chain" } : this.#chain.verifyHomeMove({ ...input, now: input.now ?? this.#now() });
  }

  /** A tunnel proof checked against the pinned chain (crypto objects spec, rule 271); `no_chain` before it pins one. */
  verifyTunnelProof(input: Parameters<BundleChain["verifyTunnelProof"]>[0]): ReturnType<BundleChain["verifyTunnelProof"]> {
    return this.#chain === undefined ? { ok: false, code: "no_chain" } : this.#chain.verifyTunnelProof(input);
  }

  /**
   * A home's release receipt checked against the pinned chain, the intent it names and the id of the activation it was sealed to (crypto
   * objects spec, rule 281's steps 1 to 9, `verify_home_receipt`): what the relay's gateway checks before a paid call for a routine (the home
   * spec, rule 26). A receipt naming a head the chain doesn't hold yet fetches newer heads once.
   */
  async verifyHomeReceipt(
    input: { readonly receipt: Uint8Array; readonly intent: Uint8Array; readonly activation: Uint8Array },
    source: HeadSource,
  ): Promise<Result<{ readonly id: Uint8Array; readonly seq: number; readonly scopes: readonly ScopeEpoch[]; readonly due: number }>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    let verified = this.#requireChain().verifyHomeReceipt(input);
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      verified = this.#requireChain().verifyHomeReceipt(input);
    }
    return verified;
  }

  /**
   * At home, a mailbox item checked against the one-turn intent it came with (crypto objects spec, rule 289), before anything is opened or spent
   * for it: the intent a full device of this account signed, a one-turn session intent whose `!item` names this item's SHA-256 and its client
   * message id (`wrong_item` otherwise), at most 7 days past its `exp`. Its audience isn't checked, as a later session may store the item. An
   * intent naming a head the chain doesn't hold fetches newer heads once.
   */
  async verifyMailboxItem(
    input: { readonly intent: Uint8Array; readonly item: Uint8Array; readonly clientMessageId: string },
    source: HeadSource,
  ): Promise<Result<{ readonly id: Uint8Array; readonly device: Uint8Array; readonly exp: number }>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: this.accountUnknown ? "unknown_account" : "no_chain" };
    }
    const check = () => this.#requireChain().verifyMailboxItem({ intent: input.intent, item: input.item, id: input.clientMessageId, now: this.#now() });
    let verified = check();
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      verified = check();
    }
    return verified;
  }

  /**
   * A one-turn intent checked against the pinned chain for the activation whose id is `activation` (crypto objects spec, rules 70 and 277): a
   * session intent a full device of this account signed, its audience that activation, unexpired, and carrying `!one-turn`; `invalid_object`
   * for a session intent without it, which the gateway takes no call under (the home spec, rule 26).
   */
  verifyOneTurn(input: { readonly intent: Uint8Array; readonly activation: Uint8Array }): Result<VerifiedIntent> {
    if (this.#chain === undefined) {
      return { ok: false, code: "no_chain" };
    }
    const verified = this.#chain.verifyIntent({ intent: input.intent, now: this.#now(), as: "activation", activation: input.activation, cancelled: [] });
    if (!verified.ok) {
      return verified;
    }
    return isOneTurn(this.#crypto, input.intent) ? verified : { ok: false, code: "invalid_object" };
  }

  /** At home, the activation's channel key: the public half the runtime's ticket names, the responder's static key of its channels (rule 268). */
  channelKey(): Uint8Array {
    this.#ticketed = true;
    return this.#activation.channelKey();
  }

  /**
   * At home, answers a device's first handshake message as the channel's responder (crypto objects spec, rule 272) for the ticket whose id is
   * `ticket`: the channel, whose keys stay in the core, and the message to send back.
   */
  respondChannel(input: {
    readonly ticket: Uint8Array;
    readonly message: Uint8Array;
  }): Result<{ readonly channel: HomeChannel; readonly message: Uint8Array }> {
    return this.#activation.respondChannel({ account: this.account, ticket: input.ticket, message: input.message });
  }

  /**
   * At home, a channel's proof checked against the pinned chain, the channel's hash and this object's cancel records (crypto objects spec, rule
   * 274), a browser's under the grant `intent`; `no_chain` before the chain is pinned. A proof naming a head the chain doesn't hold fetches once.
   */
  async verifyChannelProof(
    input: { readonly proof: Uint8Array; readonly hash: Uint8Array; readonly intent?: Uint8Array; readonly cancelled: readonly CancelRecord[] },
    source: HeadSource,
  ): Promise<Result<ChannelOpener>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    const check = () => this.#requireChain().verifyChannelProof({ ...input, now: this.#now() });
    let verified = check();
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      verified = check();
    }
    return verified;
  }

  /** At home, a device's request proof for a write through its channel, against the pinned chain and the request's digest (backend API rule 85). */
  verifyRequestProof(input: {
    readonly proof: Uint8Array;
    readonly method: string;
    readonly target: string;
    readonly bodyDigest: Uint8Array;
  }): Result<VerifiedRequestProof> {
    if (this.#chain === undefined) {
      return { ok: false, code: "no_chain" };
    }
    const request = this.#crypto.requestDigest({ method: input.method, target: input.target, bodyDigest: input.bodyDigest });
    return this.#chain.verifyRequestProof({ proof: input.proof, request, presence: false, now: this.#now() });
  }

  /** The id of an activation key object (crypto objects spec, rule 11), as a receipt's or an intent's `aud` names it; undefined for bytes that aren't one. */
  activationIdOf(activation: Uint8Array): Uint8Array | undefined {
    const decoded = this.#crypto.decodeObject("activation-key", activation);
    return decoded.ok ? decoded.id : undefined;
  }

  /**
   * A Remote grant read with no check of who signed it (crypto objects spec, rule 309), for the relay: its account, whether it turns Remote on, its `seq` and its signer.
   * Undefined for bytes that are no grant, so the relay keeps nothing it cannot read.
   */
  readRemoteGrant(grant: Uint8Array): { readonly account: Uint8Array; readonly on: boolean; readonly seq: number; readonly signer: Uint8Array } | undefined {
    const read = this.#crypto.decodeRemoteGrant(grant);
    return read.ok ? { account: read.account, on: read.on, seq: read.seq, signer: read.signer } : undefined;
  }

  /** An intent's members, decoded with no signature checked: the schedule and `nbf` of a routine whose run the gateway pays for. */
  intentMembers(intent: Uint8Array): Result<DecodedObject> {
    return this.#crypto.decodeObject("intent", intent);
  }

  /**
   * Whether the web grant `live` is for the person's own computer ("My computer", 30 days) and not a shared one ("Shared computer", 12 hours): the approving device
   * signs `exp` 12 hours or 30 days after `nbf` as the person picks (crypto objects spec, rule 116), so the length it was signed with, which the edge reads from the
   * grant itself, says whose computer the browser is. A grant whose length cannot be read, or that is no web grant, is taken for a shared computer's.
   */
  personalGrant(live: LiveIntent): boolean {
    if (live.kind !== "web") {
      return false;
    }
    const decoded = this.#crypto.decodeObject("intent", live.bytes);
    const nbf = decoded.ok ? decoded.object.nbf : undefined;
    return typeof nbf === "number" && live.exp - nbf > SHARED_WEB_MAX_MS;
  }

  /**
   * The signed web grant of id `idText` this object holds keys under, when it says `view` (crypto objects spec, rules 116 and 287): the grant a
   * browser watches the person's own Chrome under. Undefined for a grant not held, one that is no web grant, and one made before 1.40, which says
   * none and never gains it.
   */
  viewGrant(idText: string): Uint8Array | undefined {
    const live = this.#intents.get(idText);
    if (live === undefined || live.kind !== "web") {
      return undefined;
    }
    return grantSaysView(this.#crypto, live.bytes) ? live.bytes : undefined;
  }

  /**
   * The heads this object pinned after the one a home ticket names in `bundle`, oldest first, which a relay sends a runtime at its tunnel's hello
   * (the home spec, rule 44); every head pinned when the ticket names none it holds.
   */
  headsAfterTicket(ticket: Uint8Array): readonly Uint8Array[] {
    const decoded = this.#crypto.decodeObject("home-ticket", ticket);
    const bundle = decoded.ok ? decoded.object.bundle : undefined;
    const heads = this.#storedHeads();
    if (!(bundle instanceof Uint8Array)) {
      return heads;
    }
    const at = heads.findIndex((head) => {
      const each = this.#crypto.decodeObject("bundle", head);
      return each.ok && each.id.length === bundle.length && each.id.every((byte, index) => byte === bundle[index]);
    });
    return at === -1 ? heads : heads.slice(at + 1);
  }

  /** A package's manifest checked with no key and no part against the pinned chain (crypto objects spec, rule 283's steps 1 to 6). */
  checkHomeManifest(input: Parameters<BundleChain["checkHomeManifest"]>[0]): ReturnType<BundleChain["checkHomeManifest"]> {
    return this.#chain === undefined ? { ok: false, code: "no_chain" } : this.#chain.checkHomeManifest(input);
  }

  /**
   * A debug trace sealed to the team trace key (crypto objects spec, rule 145): no key of the person's is used, so it needs none released.
   * Throws when the core refuses it.
   */
  sealTrace(input: { readonly key: Uint8Array; readonly account: string; readonly id: string; readonly plaintext: Uint8Array }): Uint8Array {
    const sealed = this.#crypto.sealTrace(input);
    if (!sealed.ok) {
      throw new Error(`the crypto core refused a trace: ${sealed.code}`);
    }
    return sealed.envelope;
  }

  /**
   * A new phone call's checkpoint key: an X25519 recipient made in the core from 32 random bytes, of the trace key's kind (crypto objects spec,
   * rule 144), one per call and never the team's. Its file is what rides with the call at the line, so a restarted object can open the call's
   * checkpoint; the core seals and opens it (`sealCallCheckpoint`, `openCallCheckpoint`), so no keyed operation runs here.
   */
  createCallKey(): TraceKey {
    return this.#lend(this.#crypto.createTraceKey());
  }

  /** The call key a file `createCallKey`'s `export` wrote holds, or undefined for anything else. */
  importCallKey(file: Uint8Array): TraceKey | undefined {
    const imported = this.#crypto.importTraceKey(file);
    return imported.ok ? this.#lend(imported.traceKey) : undefined;
  }

  /** Some of a recording part's segments made a part of their own, sealed to the conversation's current key; its audio never leaves the core. */
  cutRecordingPart(input: Omit<Parameters<Activation["cutRecordingPart"]>[0], "chain" | "now">): Result<CutPart> {
    if (this.#chain === undefined || !this.holds("conversation")) {
      return { ok: false, code: "scope_not_granted" };
    }
    return this.#activation.cutRecordingPart({ chain: this.#chain, ...input, now: this.#now() });
  }

  /** The `conversation` scope's current epoch key, which a call's recording parts are wrapped to: its KEM and public key, or undefined. */
  conversationKey(): { readonly kem: number; readonly pk: Uint8Array } | undefined {
    const current = this.#chain?.currentEpoch("conversation", this.#now());
    return current?.ok === true ? { kem: current.kem, pk: current.pk } : undefined;
  }

  /** The `workspace` scope's current epoch key, which the box seals its home's backups to (rule 231): its KEM and public key, or undefined. */
  workspaceKey(): { readonly kem: number; readonly pk: Uint8Array } | undefined {
    const current = this.#chain?.currentEpoch("workspace", this.#now());
    return current?.ok === true ? { kem: current.kem, pk: current.pk } : undefined;
  }

  /**
   * One backup's key wrapped again to the box's restore key (rule 235), with the `workspace` secret a live intent released here: `backup` is
   * the id this object's own record names. `wrong_recipient` when no live intent holds that secret.
   */
  rewrapBackup(input: {
    readonly header: Uint8Array;
    readonly backup: Uint8Array;
    readonly to: { readonly kem: number; readonly pk: Uint8Array };
  }): { readonly ok: true; readonly header: Uint8Array } | { readonly ok: false; readonly code: string } {
    const chain = this.#chain;
    if (chain === undefined) {
      return { ok: false, code: "wrong_recipient" };
    }
    const wrapped = this.#activation.rewrapBackup({ chain, header: input.header, backup: input.backup, to: input.to, now: this.#now() });
    return wrapped.ok ? { ok: true, header: wrapped.header } : { ok: false, code: wrapped.code };
  }

  /** The id of the newest head this object pinned, which a package's manifest names (crypto objects spec, rule 283); none before any. */
  pinnedHead(): Uint8Array | undefined {
    return this.#chain?.last().head;
  }

  /** Starts a package's part (rule 282): sealed with no secret to the pinned chain's current epoch of `core`, so no key need be held. */
  beginPackagePart(input: {
    readonly package: Uint8Array;
    readonly part: number;
  }): Result<{ readonly backupSealer: BackupSealer; readonly header: Uint8Array }> {
    const chain = this.#chain;
    if (chain === undefined) {
      return { ok: false, code: "no_chain" };
    }
    const begun = chain.beginPackagePart({ package: input.package, part: input.part, now: this.#now() });
    if (begun.ok) {
      this.#lend(begun.backupSealer);
    }
    return begun;
  }

  /** The manifest of a move to a computer's package, signed by this activation (rule 283): the cloud's object exports while no head names a home. */
  signManifest(input: MoveManifest): Result<{ readonly manifest: Uint8Array }> {
    const { account, bundle, package: pkg, move, seq, storage, parts, at } = input;
    return this.#activation.signManifest({ account, bundle, package: pkg, move, seq, storage, parts, at });
  }

  /** A manifest's members decoded with no check (rule 48), for what to fetch: `beginPackage` checks all of it. */
  outlineManifest(manifest: Uint8Array): Result<ManifestOutline> {
    const decoded = this.#crypto.decodeObject("home-manifest", manifest);
    if (!decoded.ok) {
      return decoded;
    }
    const { account, package: pkg, parts, at, files, move, bundle } = decoded.object;
    if (!(account instanceof Uint8Array) || !(pkg instanceof Uint8Array) || !Array.isArray(parts) || typeof at !== "number") {
      return { ok: false, code: "invalid_object" };
    }
    const named = { ...(move instanceof Uint8Array ? { move } : {}), ...(bundle instanceof Uint8Array ? { bundle } : {}) };
    return { ok: true, account, package: pkg, parts: parts.length, at, files: files !== undefined, ...named };
  }

  /** A package's file list (rule 286), which needs no key. */
  packageFileList(files: readonly PackageFile[]): Result<PackageFileList> {
    return this.#crypto.packageFileList(files);
  }

  /** A package's file against its entry (rule 286). */
  checkPackageFile(input: { readonly hash: Uint8Array; readonly size: number; readonly bytes: Uint8Array }): Result<Empty> {
    return this.#crypto.checkPackageFile(input);
  }

  /**
   * Checks a package's manifest against the pinned chain, and its file list, once, and starts opening it here (rules 283 and 288), the chain
   * moved on once when the manifest names a newer head. Its parts then open piece by piece with the `core` secrets held here, against the
   * chain pinned at each piece. `no_chain` when none can be had; the core's code otherwise.
   */
  async beginPackage(
    input: { readonly manifest: Uint8Array; readonly expected: ExpectedPackage; readonly files?: Uint8Array },
    source: HeadSource,
  ): Promise<Result<PackageBeingOpened>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    const begin = () => this.#activation.beginPackage({ chain: this.#requireChain(), ...input });
    let begun = begin();
    if (!begun.ok && begun.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      begun = begin();
    }
    if (!begun.ok) {
      return begun;
    }
    const { opening, package: pkg, storage, parts, files } = begun;
    this.#lend(opening);
    return {
      ok: true,
      package: pkg,
      storage,
      parts,
      files,
      part: (index, bytes) => opening.part({ chain: this.#requireChain(), part: index, bytes, now: this.#now() }),
      finish: () => opening.finish(),
      drop: () => opening.drop(),
    };
  }

  /** A call's checkpoint sealed to its key (rule 146's sealing, the context naming this account and the checkpoint's id). Throws when refused. */
  sealCallCheckpoint(key: TraceKey, id: string, plaintext: Uint8Array): Uint8Array {
    return this.sealTrace({ key: key.public, account: encodeBase64url(this.account), id, plaintext });
  }

  /** A call's checkpoint opened with its key, or undefined when it doesn't open (another key, another id, changed). */
  openCallCheckpoint(key: TraceKey, id: string, envelope: Uint8Array): Uint8Array | undefined {
    const opened = key.open({ account: encodeBase64url(this.account), id, envelope });
    return opened.ok ? opened.plaintext : undefined;
  }

  /**
   * A code taken from the person's mail, sealed for one fill to the box's fill key (crypto objects spec, rule 185), in base mode: no key of the
   * person's is used. The one fill your Sylo seals; undefined when the core refuses it.
   */
  sealMailCode(input: {
    readonly key: Uint8Array;
    readonly run: string;
    readonly fill: Uint8Array;
    readonly origin: string;
    readonly top: string;
    readonly exp: number;
    readonly code: string;
    readonly now: number;
  }): Uint8Array | undefined {
    const contents = { kind: "code", origins: [input.origin], top: input.top, exp: input.exp, code: input.code } as const;
    const sealed = this.#crypto.sealFill({ key: input.key, run: input.run, fill: input.fill, contents, now: input.now });
    return sealed.ok ? sealed.sealed : undefined;
  }

  /**
   * A saved login filled from its pod copy (crypto objects spec, rules 299 and 301): the only way the pod seals a login, and a login's plaintext is in the core's memory for this
   * one call alone. `copy` is the stored copy (its item, the vault record's version it was made from, the sealed bytes the device put) and `key` the request's fill key, the
   * one `sealMailCode` seals to (the box's own, or the result of `verifyHostFillKey` for a paired Chrome). Gives the seal and nothing else; never a `pod-login`, a username or a
   * password. `wrong_scope` when no live intent holds `logins` for `as` (a task's release serves its own task alone, key release spec, rule 71); otherwise the core's code
   * (`wrong_recipient`, `wrong_item`, `never_fill`, `wrong_origin`, `expired`, the fill key's).
   */
  sealPodFill(
    input: {
      readonly copy: { readonly item: string; readonly version: number; readonly sealed: Uint8Array };
      readonly key: Uint8Array;
      readonly run: string;
      readonly fill: Uint8Array;
      readonly origin: string;
      readonly top: string;
      readonly expires: number;
    },
    as?: Holder,
  ): Result<{ readonly sealed: Uint8Array }> {
    if (this.#chain === undefined) {
      return { ok: false, code: "no_chain" };
    }
    if (!this.holds("logins", as)) {
      return { ok: false, code: "wrong_scope" };
    }
    const { copy, ...rest } = input;
    return this.#activation.sealPodFill({ chain: this.#chain, ...copy, ...rest, now: this.#now() });
  }

  /**
   * A login made for one sign-up fill (crypto objects spec, rules 360 and 361): the core draws the password and seals it twice, into the pod copy it gives back for the pod to keep
   * (`copy`, at `version` 1 under `item`, filed under `domains`) and into the fill for the box (`sealed`, to `key`, as `sealPodFill` seals one). The password is in no member of
   * the result and in no TypeScript value. `wrong_scope` when no live intent holds `logins` for `as`; otherwise the core's code (`wrong_origin`, `wrong_recipient`, `expired`,
   * `invalid_object` for a `username` that isn't a vault item's text, the fill key's).
   */
  makePodLogin(
    input: {
      readonly key: Uint8Array;
      readonly run: string;
      readonly fill: Uint8Array;
      readonly origin: string;
      readonly top: string;
      readonly expires: number;
      readonly username?: string;
    },
    as?: Holder,
  ): Result<{ readonly item: string; readonly version: 1; readonly domains: readonly string[]; readonly copy: Uint8Array; readonly sealed: Uint8Array }> {
    if (this.#chain === undefined) {
      return { ok: false, code: "no_chain" };
    }
    if (!this.holds("logins", as)) {
      return { ok: false, code: "wrong_scope" };
    }
    const made = this.#activation.makePodLogin({ chain: this.#chain, ...input, now: this.#now() });
    return made.ok ? { ok: true, item: made.item, version: 1, domains: made.domains, copy: made.copy, sealed: made.sealed } : made;
  }

  /** A host's registrable domain by the public suffix list the core pins (crypto objects spec, rule 180); undefined for none. */
  registrableDomain(host: string): string | undefined {
    const found = this.#crypto.registrableDomain(host);
    return found.ok ? found.domain : undefined;
  }

  /**
   * Whether a frame's origin and its page's are of one login site (crypto objects spec, rule 181): the page's origin, as a login's only origin, takes in the
   * frame's as anything but `none`, so one customer's host on a shared host is never a frame of another's page. False when the core can't say.
   */
  sameLoginSite(origin: string, top: string): boolean {
    const found = this.#crypto.loginMatch({ origins: [top], allow: null, origin });
    return found.ok && found.match !== "none";
  }

  /**
   * A host's login site (crypto objects spec, rule 181), read through the core's own rule: its registrable domain when the core takes the domain's own
   * address in as one login site with it, else (a customer's host under one the core lists as shared by unrelated customers) the host itself with one leading
   * `www.` dropped, as the core spells it. So `acme.zendesk.com` and `other.zendesk.com` are two sites, `login.example.com` is `example.com`. Undefined for none.
   */
  loginSite(host: string): string | undefined {
    const domain = this.registrableDomain(host);
    if (domain === undefined) {
      return undefined;
    }
    return this.sameLoginSite(`https://${host}`, `https://${domain}`) ? domain : host.replace(/^www\./u, "");
  }

  /** The activation key object `welcome`, `rekey` and every request under an intent carry, in base64url. */
  get activationKey(): string {
    return encodeBase64url(this.#activation.keyObject);
  }

  /** The activation key object's bytes, which a redemption presents (key release spec, rule 47). */
  get activationKeyObject(): Uint8Array {
    return this.#activation.keyObject;
  }

  /** The activation key object's id (crypto objects spec, rule 11), as the core gives it: what a connection's server proof names as `aud` (rule 363). */
  get activationId(): Uint8Array {
    return this.#activation.id;
  }

  get hasChain(): boolean {
    return this.#chain !== undefined;
  }

  /** The name of the chat between this account and another's (the chats spec, rule 1); undefined where there is none, as with the account itself. */
  directChat(other: Uint8Array): string | undefined {
    const named = this.#crypto.directChat(this.account, other);
    return named.ok ? named.chat : undefined;
  }

  /** Whether the instance holds none of the chain and the backend's last answer for it was that it holds no such account (client protocol, rule 262). */
  get accountUnknown(): boolean {
    return this.#chain === undefined && this.#accountUnknown;
  }

  /** Whether the conversation's and `core`'s keys are held, a session's or a browser's grant's, so the store can seal and open them. */
  get unlocked(): boolean {
    return this.conversation() !== undefined;
  }

  /** The newest live session intent, if any. */
  session(): LiveIntent | undefined {
    const now = this.#now();
    return [...this.#intents.values()].filter((intent) => intent.kind === "session" && intent.exp > now).at(-1);
  }

  /**
   * What the conversation is read and written under: the newest live session intent, or without one the newest live grant released here
   * that names the conversation and `core` (client protocol, rule 251), or without either a task's key (key release spec, rule 71).
   */
  conversation(): LiveIntent | undefined {
    const now = this.#now();
    const opens = (intent: LiveIntent) => ["conversation", "core"].every((scope) => intent.scopes.some((granted) => granted.scope === scope));
    return (
      this.session() ??
      this.grants()
        .filter((grant) => grant.exp > now && opens(grant))
        .at(-1) ??
      this.tasks()
        .filter((task) => task.exp > now && opens(task))
        .at(-1)
    );
  }

  /** The tasks' keys released here, newest last: held for those tasks while they work with no session (key release spec, rule 71). */
  tasks(): readonly LiveIntent[] {
    return [...this.#intents.values()].filter((intent) => intent.kind === "task");
  }

  /** Drops every task key and nothing else: a session's and a grant's stay. True when any was held. */
  dropTasks(): boolean {
    const held = this.tasks();
    for (const task of held) {
      this.dropRelease(task);
    }
    return held.length > 0;
  }

  /** Every intent whose keys the instance holds, newest last: a home's gateway names a run's receipt or a one-turn intent from them. */
  released(): readonly LiveIntent[] {
    return [...this.#intents.values()];
  }

  /** The browsers' grants whose released keys the instance holds, newest last. */
  grants(): readonly LiveIntent[] {
    return [...this.#intents.values()].filter((intent) => intent.kind === "web");
  }

  /**
   * Whether no device holds the conversation: no session and no browser's grant, so what is held for the work in hand is a task's release alone (key release
   * spec, rule 71).
   */
  away(): boolean {
    const now = this.#now();
    return this.session() === undefined && !this.grants().some((grant) => grant.exp > now);
  }

  /**
   * The newest live intent naming `scope`: a session intent for the conversation and `core`, a sub-intent for any other (rule 68), and only
   * when no device's intent names it, a routine's release, while a routine runs without the person.
   *
   * A task's release is its own task's alone (key release spec, rule 71): `as` names the task whose use this is, and only its release is ever
   * offered to it (none, for a task with no key of its own), whoever else's is held. Work that is no task's (a turn, the sync, the box's logins) is offered a task's release only while no device
   * holds the conversation, when the keyed tasks are the only work there is; a session's turn is never served by a key a task asked its own phone for.
   */
  liveFor(scope: SealedScope | "workspace" | "logins" | "peers", as?: Holder): LiveIntent | undefined {
    const now = this.#now();
    const away = as === undefined && this.away();
    const live = [...this.#intents.values()].filter(
      (intent) =>
        intent.exp > now &&
        intent.scopes.some((granted) => granted.scope === scope) &&
        (intent.kind !== "task" || (as === undefined ? away : intent.idText === as.release)),
    );
    return live.filter((intent) => intent.receipt === undefined).at(-1) ?? live.at(-1);
  }

  /** Whether keys of `scope` are held under a live intent, so what's sealed to it can be sealed and opened. */
  holds(scope: SealedScope | "logins", as?: Holder): boolean {
    return this.liveFor(scope, as) !== undefined;
  }

  /**
   * The pinned chain's heads, kept from earlier activations; the backend's from the genesis, or from after the last, when asked. A first
   * chain with fewer rotation heads than the rotation record is not taken (rule 342). When asked again and nothing the backend serves
   * extends the pin, the backend's chain is looked at whole: it may hold a rotation that replaces a plain fork this object pinned (rule 341).
   */
  async loadChain(source: HeadSource, refresh = false): Promise<boolean> {
    if (this.#chain !== undefined && !refresh) {
      return true;
    }
    const from = this.#chain === undefined ? 0 : this.#chain.last().seq + 1;
    let heads: readonly Uint8Array[];
    try {
      heads = await source(from);
    } catch (error) {
      this.#accountUnknown = error instanceof AccountUnknown;
      return this.#chain !== undefined;
    }
    this.#accountUnknown = false;
    // A batch of heads is pinned as one: each is kept, and the pin is told it moved once, with the last of them. An object decides where the
    // Sylo lives on the head it then holds, never on one the same batch went past (a head that names a home and the next that drops it).
    if (this.#chain === undefined) {
      return this.#openFirst(heads);
    }
    const kept: Uint8Array[] = [];
    for (const head of heads) {
      const extended = this.#chain.extend(head);
      if (!extended.ok) {
        break;
      }
      this.#keepHead(extended.seq, head);
      kept.push(head);
    }
    this.#movedTo(kept);
    if (kept.length === 0 && (await this.#parted(source, heads.length > 0))) {
      // A backend that can't be had leaves the pin where it is, and the next proof or intent asks again.
      await this.#takeServed(source).catch(() => undefined);
    }
    return true;
  }

  // A first chain: the backend's heads from the genesis, pinned as one batch, unless they hold fewer rotations than the record (rule 342).
  #openFirst(heads: readonly Uint8Array[]): boolean {
    const opened = this.#crypto.openChain({ heads: [...heads], pinned: { account: this.account } });
    if (!opened.ok) {
      return false;
    }
    if (!opened.chain.replaceFork({ kept: null, rotations: this.rotations() ?? 0 }).ok) {
      opened.chain.drop();
      return false;
    }
    this.#chain = opened.chain;
    for (const [seq, head] of heads.entries()) {
      this.#keepHead(seq, head);
    }
    this.#movedTo(heads);
    return true;
  }

  // Whether the backend's chain may part from the pinned one: a head it serves after the pin didn't extend it, or it serves another head
  // at the pin's place, or none there (a shorter branch). One head is read to tell, and the chain is fetched whole only then.
  async #parted(source: HeadSource, refused: boolean): Promise<boolean> {
    const last = this.#chain?.last();
    if (refused || last === undefined) {
      return refused;
    }
    try {
      const [at] = await source(last.seq);
      const pinned = this.pinnedHead();
      return pinned !== undefined && (at === undefined || !sameBytes(at, pinned));
    } catch {
      return false;
    }
  }

  /**
   * The backend's chain, from its genesis, over the one this object pinned (crypto objects spec, rules 341 and 342; the core's
   * `replace_fork`): taken when it follows on from the pin, or when it holds a rotation head after their newest common head and every head
   * kept after that one is plain; its code otherwise (`bundle_fork`, `stale_bundle` for fewer rotation heads than the record). A fetch that
   * fails throws. The only way the pin leaves its branch.
   */
  async #takeServed(source: HeadSource): Promise<Result<Empty>> {
    const heads = await source(0);
    const opened = this.#crypto.openChain({ heads: [...heads], pinned: { account: this.account } });
    if (!opened.ok) {
      return opened;
    }
    const taken = opened.chain.replaceFork({ kept: this.#chain ?? null, rotations: this.rotations() ?? 0 });
    if (!taken.ok) {
      opened.chain.drop();
      return taken;
    }
    const stored = this.#storedHeads();
    const parted = heads.findIndex((head, seq) => {
      const at = stored[seq];
      return at === undefined || !sameBytes(at, head);
    });
    if (parted < 0) {
      opened.chain.drop();
      return { ok: true };
    }
    // The heads kept after the common head give way to the backend's, in one write.
    this.#storage.transactionSync(() => {
      this.#storage.sql.exec("DELETE FROM chain_heads WHERE seq >= ?", parted);
      for (const [seq, head] of heads.entries()) {
        if (seq >= parted) {
          this.#keepHead(seq, head);
        }
      }
    });
    const before = this.#chain;
    this.#chain = opened.chain;
    before?.drop();
    this.#movedTo(heads.slice(parted));
    return { ok: true };
  }

  /**
   * Verifies a session or sub-intent for this activation and opens the keys sealed to it (rule 74), checking against the pinned chain, which a
   * newer head the intent names moves forward first.
   */
  async openSession(
    intent: Uint8Array,
    sealed: Uint8Array,
    source: HeadSource,
    used: readonly Uint8Array[] = [],
    peersFor?: PeersReason,
  ): Promise<{ readonly ok: true; readonly intent: LiveIntent } | SessionRefusal> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: this.accountUnknown ? "unknown_account" : "no_chain" };
    }
    let opened = this.#openIntentKeys(intent, sealed, used);
    if (!opened.ok && opened.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      opened = this.#openIntentKeys(intent, sealed, used);
    }
    if (!opened.ok) {
      return opened;
    }
    if (opened.kind !== "session" && opened.kind !== "sub") {
      return { ok: false, code: "wrong_audience" };
    }
    const live: LiveIntent = {
      id: opened.id,
      idText: encodeBase64url(opened.id),
      kind: opened.kind,
      bytes: intent.slice(),
      exp: opened.exp,
      scopes: opened.scopes,
      device: opened.device,
      ...signedBy(this.#crypto, intent),
      ...(isOneTurn(this.#crypto, intent) ? { oneTurn: true } : {}),
      ...(peersFor === "send" && this.asksForPeers(intent) ? { sendsOnly: true } : {}),
    };
    this.#intents.delete(live.idText);
    this.#intents.set(live.idText, live);
    this.#changed();
    return { ok: true, intent: live };
  }

  /** At home the one-turn intents used come with every opening, so one among them opens nothing (crypto objects spec, rule 277). */
  #openIntentKeys(intent: Uint8Array, sealed: Uint8Array, used: readonly Uint8Array[]) {
    const chain = this.#requireChain();
    return this.#activation.openIntentKeys({ chain, intent, now: this.#now(), sealed, ...(used.length === 0 ? {} : { used }) });
  }

  /**
   * Opens a release the key-release Worker sealed to this activation, checked as crypto objects rule 86 says against the pinned chain and the
   * Worker's signing key this build carries, the generation the receipt's `by` names (key release spec, rule 5); or at home a release the
   * computer's keeper made, its home receipt checked against the background key of the device the pinned chain's home head names, never a
   * key set (crypto objects rule 281; key release spec, rule 67). `intent` is the one your Sylo asked under, verified in the background role
   * when it asked, with a renewal's `parent`, or the grant a browser's proof verified under. Its keys are held under the intent until
   * `dropRelease`, and reads under it carry the receipt.
   */
  openRelease(input: {
    readonly receipt: Uint8Array;
    readonly release: Uint8Array;
    readonly intent: Uint8Array;
    readonly parent?: Uint8Array;
    readonly keySet: ReceiptKeys;
  }): Result<OpenedRelease> {
    const keySet = input.keySet;
    const receipt = this.#crypto.decodeObject(keySet === HOME_RECEIPTS ? "home-receipt" : "receipt", input.receipt);
    const intent = this.#crypto.decodeObject("intent", input.intent);
    if (!receipt.ok) {
      return receipt;
    }
    if (!intent.ok) {
      return intent;
    }
    const { by, seq } = receipt.object;
    const { kind, exp } = intent.object;
    if (
      !(by instanceof Uint8Array) ||
      typeof seq !== "number" ||
      typeof exp !== "number" ||
      (kind !== "routine" && kind !== "renewal" && kind !== "web" && kind !== "task")
    ) {
      return { ok: false, code: "wrong_intent" };
    }
    const parent = input.parent === undefined ? {} : { parent: input.parent };
    const opened =
      keySet === HOME_RECEIPTS
        ? this.#activation.openHomeRelease({ chain: this.#requireChain(), receipt: input.receipt, intent: input.intent, ...parent, release: input.release })
        : this.#activation.openRelease({
            chain: this.#requireChain(),
            keyreleasePk: receiptKey(keySet, by, (sign) => this.#crypto.keyId("ed25519", sign)),
            receipt: input.receipt,
            intent: input.intent,
            ...parent,
            release: input.release,
          });
    if (!opened.ok) {
      return opened;
    }
    const live: LiveIntent = {
      id: intent.id,
      idText: encodeBase64url(intent.id),
      kind,
      bytes: input.intent.slice(),
      exp,
      scopes: opened.released,
      receipt: input.receipt.slice(),
      ...(input.parent === undefined ? {} : { parent: input.parent.slice() }),
    };
    this.#intents.delete(live.idText);
    this.#intents.set(live.idText, live);
    this.#changed();
    return { ok: true, live, receiptId: receipt.id, seq };
  }

  /** Drops the keys a release gave, as its run ends (key release spec, rule 49); a key a device's session also gave stays. */
  dropRelease(live: LiveIntent): void {
    try {
      this.#made?.dropIntent(live.id);
    } finally {
      this.#intents.delete(live.idText);
      this.#changed();
    }
  }

  /** The scope epochs whose secrets the activation holds now, from any source: what a check that keys are gone reads. */
  heldScopes(): readonly ScopeEpoch[] {
    return this.#made?.scopes() ?? [];
  }

  // Peers (crypto objects spec, rules 344 to 355; the people spec, rules 35 to 45). What needs no key is checked against the pinned chain; a
  // `peers` secret is held only under a sub-intent a full device signed, and signs and opens through the two calls below alone.

  /** The `peers` epochs the pinned last head lists, and the scope's rotation epoch, 0 with none (rule 339): what a store takes items for. */
  peersEpochs(): PeersEpochs {
    const chain = this.#chain;
    if (chain === undefined) {
      return { rotation: 0, epochs: [] };
    }
    const epochs = chain
      .last()
      .scopes.filter((entry) => entry.scope === "peers")
      .map(({ epoch, kid, from }) => ({ epoch, kid, from }));
    return { rotation: chain.lineState().floor, epochs };
  }

  /**
   * Whether an opening pass can have, now, the secret of the `peers` epoch whose key id is `kid`: held under a live sub-intent, or reached through the pinned
   * chain's links from one that is, as the core reaches it when it opens an item (`reachable`, ./peer-store.ts). What a pass frees an id by, stored or not. A
   * release to send alone counts for none of it.
   */
  peersReach(kid: Uint8Array): boolean {
    const chain = this.#chain;
    if (chain === undefined) {
      return false;
    }
    const links = chain.links().filter((link) => link.scope === "peers");
    return reachable(this.peersEpochs(), links, (epoch) => this.peersHeld(epoch, "open") !== undefined, kid);
  }

  /** Whether an intent is a sub-intent that names `peers`, read with no signature checked: what a `session` may give a reason with (client protocol, rule 1170). */
  asksForPeers(intent: Uint8Array): boolean {
    const decoded = this.intentMembers(intent);
    const scopes: unknown = decoded.ok ? decoded.object.scopes : undefined;
    return (
      decoded.ok &&
      decoded.object.kind === "sub" &&
      Array.isArray(scopes) &&
      scopes.length === 1 &&
      (scopes[0] as { readonly scope?: unknown } | undefined)?.scope === "peers"
    );
  }

  /** An envelope's header as rule 48 decodes it, with no key and no signature checked: undefined for bytes that are no envelope's. */
  envelopeHeader(envelope: Uint8Array): EnvelopeHeader | undefined {
    let decoded: Result<DecodedObject>;
    try {
      decoded = this.#crypto.decodeObject("envelope", envelope);
    } catch {
      return undefined;
    }
    if (!decoded.ok) {
      return undefined;
    }
    const { kid, ctx, auth } = decoded.object;
    if (!(kid instanceof Uint8Array) || typeof ctx !== "object" || ctx === null || ctx instanceof Uint8Array || Array.isArray(ctx)) {
      return undefined;
    }
    return { kid, auth: auth === true, ctx: ctx as Readonly<Record<string, unknown>> };
  }

  /** The account's own card against its pinned chain (rule 347): its epoch and the key id of that epoch's recipient key. */
  verifyOwnCard(card: Uint8Array): Result<{ readonly account: Uint8Array; readonly epoch: number; readonly kid: Uint8Array; readonly spk: Uint8Array }> {
    const chain = this.#chain;
    return chain === undefined ? { ok: false, code: "no_chain" } : chain.verifyOwnCard(card);
  }

  /** A contact pin against the pinned chain and the pin held for the same contact (rule 349): only a full device's key signs one that passes. */
  verifyContactPin(input: { readonly pin: Uint8Array; readonly held?: Uint8Array }): ReturnType<BundleChain["verifyContactPin"]> {
    const chain = this.#chain;
    return chain === undefined ? { ok: false, code: "no_chain" } : chain.verifyContactPin(input);
  }

  /**
   * What the backend serves of a contact, checked against the pin (rule 350). A person's Sylo follows no handoff: `handoffs` is never passed, so
   * the core stops before one and answers `moved`, with no identity and no card to read. It holds a pin, so the pin's own first id binds the
   * line, and no first id from a link or a proof is given (change `verify-person-first`): that is a full device's check at first sight.
   */
  verifyPerson(input: {
    readonly contact: Uint8Array;
    readonly first: Uint8Array | null;
    readonly line: readonly Uint8Array[];
    readonly card?: Uint8Array;
    readonly pin: Pinned;
  }): Result<PersonChecked> {
    return this.#crypto.verifyPerson({ ...input, firstId: null });
  }

  /**
   * The live sub-intent whose keys hold the `peers` secret of `epoch`, if any: the one a full device signed for a send or an opening pass (rule 344). With
   * `open`, one a pass may use: a release to send alone is not (the people spec, rule 67).
   */
  peersHeld(epoch?: number, use?: "open"): LiveIntent | undefined {
    const now = this.#now();
    return [...this.#intents.values()]
      .filter((intent) => namesPeersAlone(intent) && intent.exp > now && (epoch === undefined || intent.scopes[0]?.epoch === epoch))
      .filter((intent) => use === undefined || intent.sendsOnly !== true)
      .at(-1);
  }

  /** Forgets every `peers` secret: the keys of each sub-intent that names the scope, when the send or the pass they were released for ends (the people spec, rule 43). */
  dropPeers(): void {
    for (const intent of [...this.#intents.values()]) {
      if (namesPeersAlone(intent)) {
        this.dropRelease(intent);
      }
    }
  }

  /** Signs and seals an item to another account's card, as this account, with the `peers` secret of its own newest card's epoch (rule 352). */
  sealPeerItem(input: {
    readonly own: Uint8Array;
    readonly card: Uint8Array;
    readonly to: Uint8Array;
    readonly id: Uint8Array;
    readonly kind: string;
    readonly at: number;
    readonly exp: number;
    readonly body: Uint8Array;
  }): Result<{ readonly envelope: Uint8Array; readonly item: Uint8Array }> {
    const chain = this.#chain;
    if (chain === undefined || this.#made === undefined) {
      return { ok: false, code: "scope_not_granted" };
    }
    return this.#made.sealPeerItem({ chain, ...input, now: this.#now() });
  }

  /** The body in a signed item this Sylo kept in its own sealed record (rule 351). It checks no signature: never for an item that came from elsewhere. */
  keptItemBody(signed: Uint8Array): Uint8Array | undefined {
    const decoded = this.#crypto.decodeObject("peer-item", signed);
    return decoded.ok && decoded.object.body instanceof Uint8Array ? decoded.object.body : undefined;
  }

  /** The body of an item with words (the people spec, rule 64), a text made ready first as a writer makes it: refused whole, never cut. */
  writePeerBody(item: ItemBody): Result<{ readonly body: Uint8Array }> {
    if (!("text" in item.members)) {
      return this.#crypto.writeItemBody(item);
    }
    // Half a character would reach the core as another one: refused here, since nothing of a text is changed silently.
    if (!item.members.text.isWellFormed()) {
      return { ok: false, code: "malformed_item_body" };
    }
    return this.#crypto.writeItemBody({ kind: item.kind, members: { ...item.members, text: this.#crypto.itemText(item.members.text) } } as ItemBody);
  }

  /** What an opened item with words says (the people spec, rule 64). */
  readPeerBody(item: { readonly kind: string; readonly body: Uint8Array }): Result<ItemBody> {
    return this.#crypto.readItemBody(item);
  }

  /** Opens and checks an item sealed to this account (rule 353), with the `peers` secret its header names, under the sender's cards as the pin verified them. */
  openPeerItem(input: {
    readonly envelope: Uint8Array;
    readonly from: Uint8Array;
    readonly newest: Uint8Array;
    readonly earlier?: { readonly card: Uint8Array; readonly learned: number };
    readonly floor: number;
    readonly stored: number;
  }): ReturnType<Activation["openPeerItem"]> {
    const chain = this.#chain;
    if (chain === undefined || this.#made === undefined) {
      return { ok: false, code: "wrong_recipient" };
    }
    // The core knows no reason: with nothing released to open, a secret held to send opens nothing (the people spec, rule 67).
    if (this.peersHeld(undefined, "open") === undefined && this.peersHeld() !== undefined) {
      return { ok: false, code: "scope_not_granted" };
    }
    return this.#made.openPeerItem({ chain, ...input, now: this.#now() });
  }

  /**
   * The Unlock Log entry for a release (backend API spec, rules 67, 75 and 76): its receipt, sealed unauthenticated to the current epoch of
   * `core` the pinned chain lists, which needs no key.
   */
  sealReleaseEntry(receipt: Uint8Array): Result<{ readonly envelope: Uint8Array }> {
    const now = this.#now();
    return this.#requireChain().sealLogEntry({ entry: { event: "release", receipt }, at: now, now });
  }

  /** The idle tail: every released key and every intent dropped, the activation's own key kept, so a device can sign again for it. */
  dropKeys(): void {
    // A failure partway still leaves no intent and nothing held of what was read: the store fails closed, never open.
    try {
      this.#made?.dropKeys();
    } finally {
      this.#intents.clear();
      this.#changed();
    }
  }

  /** The crypto instance's memory now: it grows with the largest call and never shrinks. */
  get memoryBytes(): number {
    return this.#crypto.memoryBytes;
  }

  /**
   * After the idle tail dropped the keys, gives back the memory a large call grew the instance to: a new one takes its place, with the pinned
   * chain opened again and a new activation, as after a restart (client protocol, rules 46 and 49). Not while something it lent is in use, nor
   * at a home once a ticket named the activation: a home's instance shares its isolate with no other person's. Answers whether it did.
   */
  giveBackMemory(): boolean {
    for (const lent of this.#lent) {
      if (isDropped(lent)) {
        this.#lent.delete(lent);
      }
    }
    if (this.#crypto.memoryBytes <= RENEW_ABOVE_BYTES || this.#ticketed || this.#lent.size > 0 || this.#intents.size > 0) {
      return false;
    }
    this.#crypto = this.#crypto.renew();
    this.#made = undefined;
    this.#chain = this.#openStored();
    return true;
  }

  #lend<T extends { drop(): void }>(held: T): T {
    this.#lent.add(held);
    return held;
  }

  /**
   * The devices whose own session and sub intents are held now, base64url (a release names no device). Their keys outlive the
   * connection that brought them, so a device the head no longer lists is found here when nothing else of it is left (`dropSignedBy`).
   */
  signers(): string[] {
    return [...new Set([...this.#intents.values()].flatMap((intent) => (intent.device === undefined ? [] : [encodeBase64url(intent.device)])))];
  }

  /**
   * A device removed from the chain (client protocol, rule 258): the keys of every intent one of `devices` (ids in base64url) signed are
   * dropped. Answers whether any were held.
   */
  dropSignedBy(devices: readonly string[]): boolean {
    let dropped = false;
    try {
      for (const [id, intent] of this.#intents) {
        if (intent.device !== undefined && devices.includes(encodeBase64url(intent.device))) {
          dropped = true;
          this.#intents.delete(id);
          this.#made?.dropIntent(intent.id);
        }
      }
    } finally {
      if (dropped) {
        this.#changed();
      }
    }
    return dropped;
  }

  /** A session's idle tail while a browser's grant stays: the keys the devices' session and sub-intents gave, and only those, dropped. */
  dropSessions(): void {
    let dropped = false;
    try {
      for (const [id, intent] of this.#intents) {
        if (intent.kind === "session" || intent.kind === "sub") {
          dropped = true;
          this.#intents.delete(id);
          this.#made?.dropIntent(intent.id);
        }
      }
    } finally {
      if (dropped) {
        this.#changed();
      }
    }
  }

  /**
   * Forgets intents that have expired, and the keys only they gave. The activation also forgets keys whose intent hasn't expired: those a
   * device signed that the pinned chain's last head no longer lists, and epochs it no longer lists (rule 52). Those go with no intent here
   * expiring, so what it holds is compared before and after, and the listeners hear of any key gone either way.
   */
  forgetExpired(): void {
    const now = this.#now();
    const before = scopesOf(this.#made?.scopes() ?? []);
    let forgot = false;
    try {
      for (const [id, intent] of this.#intents) {
        if (intent.exp <= now) {
          this.#intents.delete(id);
          forgot = true;
        }
      }
      if (this.#chain !== undefined) {
        this.#made?.forget({ chain: this.#chain, now });
      }
    } finally {
      if (forgot || scopesOf(this.#made?.scopes() ?? []) !== before) {
        this.#changed();
      }
    }
  }

  /** The activation request for one service request under `intent` (rule 103), with the request's own time and nonce. */
  signRequest(input: {
    readonly intent: LiveIntent;
    readonly method: string;
    readonly target: string;
    readonly bodyDigest: Uint8Array;
    readonly at: number;
    readonly nonce: Uint8Array;
  }): Uint8Array {
    const request = this.#crypto.requestDigest({ method: input.method, target: input.target, bodyDigest: input.bodyDigest });
    return this.#activation.signRequest({ account: this.account, intent: input.intent.id, request, at: input.at, nonce: input.nonce });
  }

  seal(ctx: SealingContext, plaintext: Uint8Array): Uint8Array {
    if (!this.holds(ctx.scope)) {
      throw new SealedStoreLocked();
    }
    const sealed = this.#activation.seal({ chain: this.#requireChain(), scope: ctx.scope, ctx: { ...ctx }, plaintext, now: this.#now() });
    if (!sealed.ok) {
      throw sealed.code === "scope_not_granted" ? new SealedStoreLocked() : new SealedOpenFailed(sealed.code);
    }
    this.costs?.sealed(costKind(ctx), plaintext.byteLength);
    return sealed.envelope;
  }

  sealToWait(ctx: SealingContext, plaintext: Uint8Array): Uint8Array {
    const chain = this.#chain;
    if (chain === undefined) {
      throw new SealedStoreUnavailable();
    }
    const sealed = chain.sealToCurrent({ scope: ctx.scope, ctx: { ...ctx }, plaintext, now: this.#now() });
    if (!sealed.ok) {
      throw new SealedStoreUnavailable({ cause: new SealedOpenFailed(sealed.code) });
    }
    return sealed.envelope;
  }

  sealWaiting(ctx: SealingContext, envelope: Uint8Array): Resealed {
    if (!this.holds(ctx.scope)) {
      return { ok: false, code: "scope_not_granted" };
    }
    const sealed = this.#activation.sealWaiting({ chain: this.#requireChain(), scope: ctx.scope, ctx: { ...ctx }, envelope, now: this.#now() });
    return sealed.ok ? { ok: true, envelope: sealed.envelope } : { ok: false, code: sealed.code };
  }

  open(ctx: SealingContext, envelope: Uint8Array): Uint8Array {
    if (!this.holds(ctx.scope)) {
      throw new SealedStoreLocked();
    }
    // Checked after the scope is held, so nothing is answered from memory without the keys it was opened under (`#opened`).
    const address = ctx.use === "record" ? `${ctx.scope}/${ctx.kind}/${ctx.id}/${ctx.version}` : undefined;
    // An expired intent lingers until `forgetExpired`, so the memo is dropped at the first expiry: what it holds may have been opened under it.
    if (this.#now() >= this.#memoValidUntil) {
      this.#opened.clear();
    }
    const kept = address === undefined ? undefined : this.#opened.get(address, envelope);
    if (kept !== undefined) {
      return kept;
    }
    const opened = this.#activation.open({ chain: this.#requireChain(), scope: ctx.scope, ctx: { ...ctx }, envelope, now: this.#now() });
    if (!opened.ok) {
      throw new SealedOpenFailed(opened.code);
    }
    this.costs?.opened(costKind(ctx), envelope.byteLength);
    if (address !== undefined) {
      this.#opened.put(address, envelope, opened.plaintext);
    }
    return opened.plaintext;
  }

  reseal(ctx: SealingContext, envelope: Uint8Array): Resealed {
    if (!this.holds(ctx.scope)) {
      throw new SealedStoreLocked();
    }
    const chain = this.#requireChain();
    const now = this.#now();
    const header = this.envelopeHeader(envelope);
    const current = chain.currentEpoch(ctx.scope, now);
    if (header === undefined || !current.ok) {
      return { ok: false, code: "reseal_failed" };
    }
    if (sameBytes(header.kid, current.kid)) {
      return { ok: false, code: "current" };
    }
    const opened = this.#activation.open({ chain, scope: ctx.scope, ctx: { ...ctx }, envelope, now });
    if (!opened.ok) {
      return { ok: false, code: opened.code };
    }
    try {
      return opened.authenticated ? { ok: true, envelope: this.seal(ctx, opened.plaintext) } : { ok: false, code: "not_authenticated" };
    } finally {
      opened.plaintext.fill(0);
    }
  }

  /**
   * A record a computer kept, sealed again at `version` for a move back's put-back (client protocol, rule 996): opened in the core at its own
   * address and the version its context names, only when it opens authenticated, and the same plaintext sealed authenticated to the scope's
   * current epoch at `version`, above the one it had. The plaintext lives only inside this call. `scope_not_granted` unless a device's own live
   * intent names the scope (a session or a sub-intent, never a routine's or a task's release), `wrong_context` for a context that isn't exactly
   * the address's at a lower version or a `version` past the safe integers, `not_authenticated`, the core's code, or `reseal_failed`: it never
   * throws, so one record can't stop a move back.
   */
  resealRecord(input: {
    readonly scope: string;
    readonly kind: string;
    readonly id: string;
    readonly envelope: Uint8Array;
    readonly version: number;
  }): Resealed {
    const scope = RESEALED_SCOPES.find((each) => each === input.scope);
    const live = scope === undefined ? undefined : this.liveFor(scope);
    if (scope === undefined || live === undefined || live.receipt !== undefined) {
      return { ok: false, code: "scope_not_granted" };
    }
    try {
      const own = Number.isSafeInteger(input.version) ? this.#ownContext(input, scope) : undefined;
      return own === undefined ? { ok: false, code: "wrong_context" } : this.#sealAgain(scope, own, input.envelope, input.version);
    } catch {
      // A header the core can't read, no chain held, or the core failing outside its codes.
      return { ok: false, code: "reseal_failed" };
    }
  }

  /**
   * A record's own context from its envelope's header, when it is exactly the record context of this address at a version from 1 to below
   * `version`. What is sealed again keeps it, so it is a kind some writer sealed already, never one of the cloud's own making (the app's export
   * map reads every context the edge writes itself).
   */
  #ownContext(
    input: { readonly kind: string; readonly id: string; readonly envelope: Uint8Array; readonly version: number },
    scope: SealedScope,
  ): Context | undefined {
    const header = this.#crypto.decodeEnvelopeHeader(input.envelope.subarray(0, 4096), input.envelope.length);
    const ctx = header.ok ? header.object.ctx : undefined;
    if (typeof ctx !== "object" || ctx === null || ctx instanceof Uint8Array || Array.isArray(ctx)) {
      return undefined;
    }
    const { use, scope: named, kind, id, version, ...rest } = ctx as Readonly<Record<string, unknown>>;
    const address = use === "record" && named === scope && kind === input.kind && id === input.id && Object.keys(rest).length === 0;
    const below = typeof version === "number" && Number.isSafeInteger(version) && version >= 1 && version < input.version;
    return address && below ? { ...(ctx as Context) } : undefined;
  }

  /** Opens `envelope` at its own context `own`, only authenticated, and seals its plaintext at `version`, the plaintext zeroed after. */
  #sealAgain(scope: SealedScope, own: Context, envelope: Uint8Array, version: number): Resealed {
    const chain = this.#requireChain();
    const now = this.#now();
    const opened = this.#activation.open({ chain, scope, ctx: own, envelope, now });
    if (!opened.ok) {
      return { ok: false, code: opened.code };
    }
    try {
      // Only what a writer holding the scope's keys sealed is sealed again: the cloud never writes content the computer didn't hold.
      if (!opened.authenticated) {
        return { ok: false, code: "not_authenticated" };
      }
      const sealed = this.#activation.seal({ chain, scope, ctx: { ...own, version }, plaintext: opened.plaintext, now });
      return sealed.ok ? { ok: true, envelope: sealed.envelope } : { ok: false, code: sealed.code };
    } finally {
      opened.plaintext.fill(0);
    }
  }

  /**
   * At home, a message a device left in the relay's mailbox (client protocol, rule 953), opened with the conversation's keys held now: the
   * `send` frame's text, or undefined while none opens it. Its context names the account and the message, as the device sealed it.
   */
  openMailboxItem(clientMessageId: string, envelope: Uint8Array): string | undefined {
    if (!this.holds("conversation") || this.#chain === undefined) {
      return undefined;
    }
    const ctx = { use: "mailbox", account: this.account, id: clientMessageId };
    // An item is sealed with no secret (crypto objects spec, rule 276): sealed again here with the epoch's secret, then read as any record.
    const chain = this.#chain;
    const now = this.#now();
    const sealed = this.#activation.sealWaiting({ chain, scope: "conversation", ctx, envelope, now });
    const opened = sealed.ok ? this.#activation.open({ chain, scope: "conversation", ctx, envelope: sealed.envelope, now }) : sealed;
    if (!opened.ok) {
      return undefined;
    }
    try {
      // biome-ignore lint/style/useNamingConvention: the decoder's own option names
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(opened.plaintext);
    } catch {
      return undefined;
    }
  }

  /** Encodes an action object from its members (crypto objects spec, rules 75 and 76), refused as rule 48 refuses one. No key is used. */
  encodeAction(members: TapeMap): Result<{ readonly bytes: Uint8Array; readonly id: Uint8Array }> {
    return this.#crypto.encodeObject("action", members);
  }

  /**
   * A routine's allowances object (crypto objects spec, rules 216 and 217), its holder `routine`, holding `allow` under a fresh nonce: its bytes and its id, which the routine
   * intent a device signs names. Refused as rule 48 refuses it, `too_large` past 4096 bytes. No key is used.
   */
  encodeAllowances(allow: TapeMap["allow"]): Result<{ readonly bytes: Uint8Array; readonly id: Uint8Array }> {
    return this.#crypto.encodeObject("allowances", { nonce: crypto.getRandomValues(new Uint8Array(16)), holder: "routine", allow });
  }

  /** Decodes an object as rule 48 says, checking no signature. */
  decodeObject(
    type: "action" | "approval" | "intent" | "receipt" | "allowances" | "home-receipt" | "home-ticket" | "channel-proof" | "home-move" | "bundle" | "home",
    bytes: Uint8Array,
  ): Result<DecodedObject> {
    return this.#crypto.decodeObject(type, bytes);
  }

  /** The idempotency key of use `n` of an approval whose action's `idem` is `idem` (rule 79). */
  useKey(idem: Uint8Array, n: number): Uint8Array {
    return this.#crypto.useKey(idem, n);
  }

  /**
   * Checks an approval against the pinned chain as rule 78 says, moving the pin to a newer head the approval names first. `since` is when this
   * object's storage began, and `used` how many times it already used the approval.
   */
  async verifyApproval(input: Omit<Parameters<BundleChain["verifyApproval"]>[0], "now">, source: HeadSource): Promise<Result<VerifiedApproval>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    let verified = this.#requireChain().verifyApproval({ ...input, now: this.#now() });
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      verified = this.#requireChain().verifyApproval({ ...input, now: this.#now() });
    }
    return verified;
  }

  /**
   * Checks a host's proof (crypto objects spec, rule 240) against the pinned chain and this activation, moving the pin to a newer head the proof
   * names first. `last` and `device` are what the host's link kept from its earlier proofs (rule 241), null for a host never proved.
   */
  async verifyHostProof(
    input: { readonly proof: Uint8Array; readonly host: string; readonly last: number | null; readonly device: Uint8Array | null },
    source: HeadSource,
  ): Promise<Result<VerifiedHostProof>> {
    const activation = this.activationIdOf(this.#activation.keyObject);
    if (activation === undefined) {
      return { ok: false, code: "no_activation" };
    }
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    const check = (): Result<VerifiedHostProof> => this.#requireChain().verifyHostProof({ ...input, activation, now: this.#now() });
    let verified = check();
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      verified = check();
    }
    return verified;
  }

  /**
   * Checks an approval signed on the device that acts (crypto objects spec, rule 243) against the pinned chain, moving the pin to a newer head the
   * approval names first: rule 78's checks, then one use, the host it names and the device the host's proof named.
   */
  async verifyHostApproval(input: Omit<Parameters<BundleChain["verifyHostApproval"]>[0], "now">, source: HeadSource): Promise<Result<VerifiedApproval>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    let verified = this.#requireChain().verifyHostApproval({ ...input, now: this.#now() });
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      verified = this.#requireChain().verifyHostApproval({ ...input, now: this.#now() });
    }
    return verified;
  }

  /**
   * Whether one of a routine's allowances covers an action (crypto objects spec, rule 218): its root intent checked against the pinned chain,
   * a newer head it names moved to first, and the allowances object it names, the action and the uses so far.
   */
  async coversRoutineAction(input: Omit<Parameters<BundleChain["coversRoutineAction"]>[0], "now">, source: HeadSource): Promise<Result<RoutineCoverage>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    let covered = this.#requireChain().coversRoutineAction({ ...input, now: this.#now() });
    if (!covered.ok && covered.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      covered = this.#requireChain().coversRoutineAction({ ...input, now: this.#now() });
    }
    return covered;
  }

  /**
   * Checks a connection's pre-approval and the renewal held for it (crypto objects spec, rule 222) against the pinned chain, a newer head
   * either names moved to first.
   */
  async verifyPreapproval(input: Omit<Parameters<BundleChain["verifyPreapproval"]>[0], "now">, source: HeadSource): Promise<Result<VerifiedPreapproval>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    let verified = this.#requireChain().verifyPreapproval({ ...input, now: this.#now() });
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      verified = this.#requireChain().verifyPreapproval({ ...input, now: this.#now() });
    }
    return verified;
  }

  /** Whether a connection's pre-approval covers an action (crypto objects spec, rule 223), checked as `verifyPreapproval` checks it first. */
  async coversPreapprovedAction(
    input: Omit<Parameters<BundleChain["coversPreapprovedAction"]>[0], "now">,
    source: HeadSource,
  ): Promise<Result<PreapprovalCoverage>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    let covered = this.#requireChain().coversPreapprovedAction({ ...input, now: this.#now() });
    if (!covered.ok && covered.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      covered = this.#requireChain().coversPreapprovedAction({ ...input, now: this.#now() });
    }
    return covered;
  }

  /**
   * Checks an approval of a phone call your Sylo proposed (crypto objects spec, rule 163) against the pinned chain, as `verifyApproval` does,
   * moving the pin to a newer head the approval names first: the call's id is its connection, and an approval of more than one use is refused.
   */
  async verifyCallApproval(input: Omit<Parameters<BundleChain["verifyCallApproval"]>[0], "now">, source: HeadSource): Promise<Result<VerifiedApproval>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    let verified = this.#requireChain().verifyCallApproval({ ...input, now: this.#now() });
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      verified = this.#requireChain().verifyCallApproval({ ...input, now: this.#now() });
    }
    return verified;
  }

  /** Checks a Transcendence envelope against the pinned chain and the clock (rule 168), moving the pin to a newer head it names first. */
  async verifyEnvelope(envelope: Uint8Array, source: HeadSource): Promise<Result<VerifiedEnvelope>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    let verified = this.#requireChain().verifyEnvelope({ envelope, now: this.#now() });
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      verified = this.#requireChain().verifyEnvelope({ envelope, now: this.#now() });
    }
    return verified;
  }

  /**
   * Checks a voice consent (crypto objects spec, rule 165) against the pinned chain, the take it came with and the passage the device showed,
   * moving the pin to a newer head it names first: any key of a full device may sign it, a web entry's background key is refused, as one for another take or passage is.
   */
  async verifyVoiceConsent(input: Omit<Parameters<BundleChain["verifyVoiceConsent"]>[0], "now">, source: HeadSource): Promise<Result<VerifiedConsent>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    let verified = this.#requireChain().verifyVoiceConsent({ ...input, now: this.#now() });
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      verified = this.#requireChain().verifyVoiceConsent({ ...input, now: this.#now() });
    }
    return verified;
  }

  /** Whether an envelope covers a call's action object with `used` calls placed under it today (rule 169): `why` names the first cap it passes. */
  coversCall(input: {
    readonly envelope: Uint8Array;
    readonly action: Uint8Array;
    readonly used: number;
  }): Result<{ readonly covers: boolean; readonly why: Uncovered | null }> {
    const chain = this.#chain;
    if (chain === undefined) {
      return { ok: false, code: "no_chain" };
    }
    const covered = chain.coversCall({ ...input, now: this.#now() });
    return covered.ok ? { ok: true, covers: covered.covers, why: covered.why } : covered;
  }

  /**
   * Checks a device's approval of a payment request your Sylo opened (crypto objects spec, rule 155) against the pinned chain, as
   * `verifyApproval` does, moving the pin to a newer head the approval names first.
   */
  async verifyCardApproval(input: Omit<Parameters<BundleChain["verifyCardApproval"]>[0], "now">, source: HeadSource): Promise<Result<VerifiedApproval>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    let verified = this.#requireChain().verifyCardApproval({ ...input, now: this.#now() });
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      verified = this.#requireChain().verifyCardApproval({ ...input, now: this.#now() });
    }
    return verified;
  }

  /**
   * Checks a browser's companion proof for a connection of this activation, with its challenge, under the grant it names (crypto objects
   * spec, rule 118): against the pinned chain, which a newer head the grant names moves forward first, its clock and its cancel records.
   */
  async verifyCompanion(
    input: { readonly grant: Uint8Array; readonly proof: Uint8Array; readonly challenge: Uint8Array; readonly cancelled: readonly CancelRecord[] },
    source: HeadSource,
  ): Promise<Result<VerifiedIntent>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    const check = () =>
      this.#requireChain().verifyCompanion({
        intent: input.grant,
        now: this.#now(),
        cancelled: input.cancelled,
        proof: input.proof,
        activation: this.#activation.id,
        challenge: input.challenge,
      });
    let verified = check();
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      verified = check();
    }
    return verified;
  }

  /**
   * A paired extension's hands proof under its grant (crypto objects spec, rule 202), as `verifyCompanion` checks a browser's: against the pinned
   * chain, the cancel records and the clock, for this activation and the connection's challenge. A grant opens no data, so nothing is redeemed.
   */
  async verifyHands(
    input: { readonly grant: Uint8Array; readonly proof: Uint8Array; readonly challenge: Uint8Array; readonly cancelled: readonly CancelRecord[] },
    source: HeadSource,
  ): Promise<Result<VerifiedIntent>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    const check = () =>
      this.#requireChain().verifyHands({
        intent: input.grant,
        now: this.#now(),
        cancelled: input.cancelled,
        proof: input.proof,
        activation: this.#activation.id,
        challenge: input.challenge,
      });
    let verified = check();
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      verified = check();
    }
    return verified;
  }

  /**
   * The fill key a paired extension signed (crypto objects spec, rule 206), checked against the hands grant it stands under: the pinned chain,
   * the cancel records, the clock and the request's `run`, as a device checks one before it seals to it. The server seals an emailed code to the
   * key this returns and to no other (client protocol, rule 781).
   */
  async verifyHostFillKey(
    input: { readonly grant: Uint8Array; readonly signed: Uint8Array; readonly run: string; readonly cancelled: readonly CancelRecord[] },
    source: HeadSource,
  ): Promise<Result<VerifiedHostFillKey>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    const check = () =>
      this.#requireChain().verifyHostFillKey({ intent: input.grant, now: this.#now(), cancelled: input.cancelled, signed: input.signed, run: input.run });
    let verified = check();
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      verified = check();
    }
    return verified;
  }

  /**
   * Checks the connection proof of a vault connection (crypto objects spec, rule 53) for this activation and its challenge: against the pinned
   * chain, which a newer head the proof names moves forward first, and the clock a web device's keys need (rule 251).
   */
  async verifyVaultProof(input: { readonly proof: Uint8Array; readonly challenge: Uint8Array }, source: HeadSource): Promise<Result<SignedBy>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    const check = () =>
      this.#requireChain().verifyConnection({ proof: input.proof, activation: this.#activation.id, challenge: input.challenge, now: this.#now() });
    let verified = check();
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      verified = check();
    }
    return verified;
  }

  /**
   * Checks a move into Locked (`lock-put`, crypto objects spec, rule 306) against the pinned chain at this instance's clock, for the lock, key id and items it must name.
   * The statement is a presence-signed one of a full device: a background key's, a tap's or another account's is refused by the core.
   */
  verifyLockPut(input: {
    readonly statement: Uint8Array;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly items: readonly string[];
    /** The device the statement's connection proved: a web passkey's statement verifies only for it (rule 250). */
    readonly proved?: Uint8Array;
  }): Result<VerifiedLockStatement> {
    if (this.#chain === undefined) {
      return { ok: false, code: "no_chain" };
    }
    return this.#chain.verifyLockPut({ ...input, now: this.#now() });
  }

  /**
   * Opens an opening's releases (`lock-open`, rule 306) for this activation and the one `work`: the item keys it gives are to be held in memory for that work alone.
   * Nothing opens unless the statement and every release pass.
   */
  openLockReleases(input: {
    readonly statement: Uint8Array;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly work: string;
    readonly releases: readonly { readonly item: string; readonly sealed: Uint8Array }[];
    readonly proved?: Uint8Array;
  }): Result<{ readonly exp: number; readonly keys: readonly { readonly item: string; readonly ik: Uint8Array }[] }> {
    if (this.#chain === undefined) {
      return { ok: false, code: "no_chain" };
    }
    const now = this.#now();
    // The statement's own end bounds how long the keys live; the core checks it again before it opens any release.
    const verified = this.#chain.verifyLockOpen({
      statement: input.statement,
      now,
      lock: input.lock,
      kid: input.kid,
      items: input.releases.map((release) => release.item),
      activation: this.#activation.id,
      work: input.work,
      ...(input.proved === undefined ? {} : { proved: input.proved }),
    });
    if (!verified.ok) {
      return verified;
    }
    const opened = this.#activation.openLockReleases({ ...input, chain: this.#chain, now });
    return opened.ok ? { ok: true, exp: verified.exp, keys: opened.keys } : opened;
  }

  /** The core's lock operations a locked item's seal needs here: an item key, its wrap to the lock's public key, the inner seal and its opening. No secret of the lock is in them. */
  lockCore(): LockCore {
    return {
      itemKey: () => this.#crypto.lockItemKey(),
      itemWrap: (input) => this.#crypto.lockItemWrap(input),
      seal: (input) => this.#crypto.lockSeal(input),
      open: (input) => this.#crypto.lockOpen(input),
    };
  }

  /**
   * Checks a web device's unlock statement and the resume proof presented with it on the connection `proved` proved (crypto objects spec, rules
   * 295 and 296), at this instance's clock: the only clock an `until` counts by (the key page's is its own).
   */
  verifyVaultUnlock(input: {
    readonly statement: Uint8Array;
    readonly resume: Uint8Array;
    readonly proved: Uint8Array;
    readonly challenge: Uint8Array;
  }): Result<VerifiedUnlock> {
    if (this.#chain === undefined) {
      return { ok: false, code: "no_chain" };
    }
    return this.#chain.verifyWebUnlock({ ...input, activation: this.#activation.id, now: this.#now() });
  }

  /**
   * The web entry the pinned chain's last head lists for `device`: its `until` (crypto objects spec, rule 251), or none for a device that is not a
   * web entry of that head, or whose `until` the head does not state (a web entry always has one, so that is no entry to trust). A web entry is the
   * one device entry that holds a `passkey` key (rule 246), and its `until` is read from the head itself.
   */
  webEntry(device: Uint8Array): { readonly until: number } | undefined {
    const chain = this.#chain;
    if (chain === undefined) {
      return undefined;
    }
    const listed = chain.last().devices.find((each) => sameBytes(each.id, device));
    if (listed === undefined || !listed.keys.some((key) => key.role === "passkey")) {
      return undefined;
    }
    const [kept] = this.#storage.sql.exec("SELECT head FROM chain_heads ORDER BY seq DESC LIMIT 1").toArray();
    const decoded = kept?.head instanceof ArrayBuffer ? this.#crypto.decodeObject("bundle", new Uint8Array(kept.head)) : undefined;
    const entries: unknown = decoded?.ok === true ? decoded.object.devices : undefined;
    const entry = Array.isArray(entries) ? entries.find((each: TapeMap) => each.id instanceof Uint8Array && sameBytes(each.id, device)) : undefined;
    const until: unknown = entry?.until;
    return typeof until === "number" ? { until } : undefined;
  }

  /** Whether the pinned chain's last head lists `device` as a full device: an entry with no `passkey` key, which a web entry alone holds (rule 246). */
  fullDevice(device: Uint8Array): boolean {
    const listed = this.#chain?.last().devices.find((each) => sameBytes(each.id, device));
    return listed !== undefined && !listed.keys.some((key) => key.role === "passkey");
  }

  /** The full devices the pinned chain's last head lists, by id; none before it pins a head. */
  listedDevices(): readonly Uint8Array[] {
    return this.#chain === undefined ? [] : this.#chain.last().devices.map((device) => device.id);
  }

  /**
   * Checks a routine, task or renewal intent in the background role (rule 70), as your Sylo does before it keeps one or asks for a release under
   * it: against the pinned chain, which a newer head the intent names moves forward first, its clock and its cancel records; a renewal with the
   * intent it renews.
   */
  async verifyBackground(
    input: { readonly intent: Uint8Array; readonly parent?: Uint8Array; readonly cancelled: readonly CancelRecord[] },
    source: HeadSource,
  ): Promise<Result<VerifiedIntent>> {
    if (!(await this.loadChain(source))) {
      return { ok: false, code: "no_chain" };
    }
    const check = () =>
      this.#requireChain().verifyIntent({
        intent: input.intent,
        now: this.#now(),
        as: "background",
        cancelled: input.cancelled,
        ...(input.parent === undefined ? {} : { parent: input.parent }),
      });
    let verified = check();
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await this.loadChain(source, true))) {
      verified = check();
    }
    return verified;
  }

  /**
   * At home, an intent checked in the reader role against the pinned chain, its clock and the cancel records given, a renewal with the intent it
   * renews, as the backend checks one it is asked to register (the home spec, rule 34): the runtime answers its own registration, since nothing
   * is read at the backend under one.
   */
  verifyAsReader(input: { readonly intent: Uint8Array; readonly parent?: Uint8Array; readonly cancelled: readonly CancelRecord[] }): Result<VerifiedIntent> {
    if (this.#chain === undefined) {
      return { ok: false, code: "no_chain" };
    }
    const { intent, parent, cancelled } = input;
    return this.#chain.verifyIntent({ intent, now: this.#now(), as: "reader", cancelled, ...(parent === undefined ? {} : { parent }) });
  }

  /** The scope epochs the pinned chain's last head lists; none before it pins a head. */
  listedEpochs(): readonly ScopeEpoch[] {
    return this.#chain === undefined ? [] : this.#chain.last().scopes.map(({ scope, epoch }) => ({ scope, epoch }));
  }

  /** The pinned head's `seq` and id in base64url, which answers on the edge's cancel route name (crypto objects spec, rule 98). */
  pin(): { readonly seq: number; readonly id: string } | undefined {
    const last = this.#chain?.last();
    return last === undefined ? undefined : { seq: last.seq, id: encodeBase64url(last.head) };
  }

  /**
   * A head sent on the edge's cancel route (crypto objects spec, rules 66 and 98): `taken` when it is one the pinned chain holds or the next one
   * after it, signed by the chain's current identity, which the pin then moves to; otherwise the chain's code. The genesis starts a chain
   * with none.
   *
   * The route takes no credential, so a head has the object fetch the backend's chain only once the object has verified it itself, and
   * at most once in `SERVED_COOLDOWN_MS` (backend API spec, rule 202). A rotation head that follows on from no pin is verified on the
   * heads this object keeps up to its `prev`, signature and authority included; one whose `prev` it doesn't keep, or that doesn't verify,
   * is refused with no fetch. After a pin reset left a rotation record (rule 342), only this account's own genesis, which verifies alone,
   * asks for the fetch. The chain fetched is then taken or refused as rule 341 says. A fetch that fails throws, and the route answers
   * `unavailable`.
   */
  async takeHead(head: Uint8Array, source: HeadSource): Promise<string> {
    const decoded = this.#crypto.decodeObject("bundle", head);
    if (!decoded.ok) {
      return decoded.code;
    }
    const seq = Number(decoded.object.seq);
    if (this.#chain === undefined && (this.rotations() ?? 0) > 0) {
      return seq === 0 && this.#verifiesAfter([], head) ? this.#lookFor(head, seq, source, "stale_bundle") : "stale_bundle";
    }
    const followed = this.#followOn(head, seq);
    if (followed.follows || !isRotationHead(decoded.object)) {
      return followed.code;
    }
    // A head that failed the check below was just seen: for a few seconds no other such head is read or verified, so junk shaped like a
    // rotation costs one check and then nothing. A genuine head inside that time is refused once, and sent again or cured elsewhere.
    const now = this.#now();
    if (this.#unverifiedAt !== undefined && now - this.#unverifiedAt < UNVERIFIED_COOLDOWN_MS && now >= this.#unverifiedAt) {
      return followed.code;
    }
    const kept = this.#storedHeads();
    const prev = kept[seq - 1];
    const named = decoded.object.prev;
    const follows = prev !== undefined && named instanceof Uint8Array && sameBytes(named, idOf(this.#crypto, prev));
    if (!(follows && this.#verifiesAfter(kept.slice(0, seq), head))) {
      this.#unverifiedAt = now;
      return followed.code;
    }
    return this.#lookFor(head, seq, source, followed.code);
  }

  // Whether `head` verifies as the next head after `kept`, heads of this account from its genesis (rule 65, every step): checked on a chain
  // opened apart from the pinned one and dropped, so the pin never moves here. With no `kept`, whether it is this account's genesis.
  #verifiesAfter(kept: readonly Uint8Array[], head: Uint8Array): boolean {
    const opened = this.#crypto.openChain({ heads: kept.length === 0 ? [head] : [...kept], pinned: { account: this.account } });
    if (!opened.ok) {
      return false;
    }
    try {
      return kept.length === 0 || opened.chain.extend(head).ok;
    } finally {
      opened.chain.drop();
    }
  }

  // The backend's chain, fetched for a head this object verified, at most once in the cooldown; within it the head keeps `refused`, the
  // code it had with no fetch. Then `taken` when the chain taken holds the head, `bundle_fork` when it holds another there.
  async #lookFor(head: Uint8Array, seq: number, source: HeadSource, refused: string): Promise<string> {
    const now = this.#now();
    if (this.#serving > 0 || (this.#servedAt !== undefined && now - this.#servedAt < SERVED_COOLDOWN_MS)) {
      return refused;
    }
    // The cooldown starts once the backend has answered: a fetch that fails costs the next head no wait. One fetch at a time meanwhile.
    this.#serving += 1;
    let served: Result<Empty>;
    try {
      served = await this.#takeServed(source);
    } finally {
      this.#serving -= 1;
    }
    this.#servedAt = now;
    if (!served.ok) {
      return served.code;
    }
    const kept = this.#storedHeads()[seq];
    return kept !== undefined && sameBytes(kept, head) ? "taken" : "bundle_fork";
  }

  // A head taken as it follows on from the pin (rule 98): `follows` is false for one that neither extends the pin nor is a head it holds.
  #followOn(head: Uint8Array, seq: number): { readonly follows: boolean; readonly code: string } {
    if (this.#chain === undefined) {
      if (seq !== 0) {
        return { follows: false, code: "chain_broken" };
      }
      const opened = this.#crypto.openChain({ heads: [head], pinned: { account: this.account } });
      if (!opened.ok) {
        return { follows: true, code: opened.code };
      }
      this.#chain = opened.chain;
      this.#keepHead(0, head);
      this.#movedTo([head]);
      return { follows: true, code: "taken" };
    }
    const last = this.#chain.last().seq;
    if (seq <= last) {
      const [kept] = this.#storage.sql.exec("SELECT head FROM chain_heads WHERE seq = ?", seq).toArray();
      const held = kept?.head instanceof ArrayBuffer ? new Uint8Array(kept.head) : undefined;
      return held !== undefined && sameBytes(held, head) ? { follows: true, code: "taken" } : { follows: false, code: "bundle_fork" };
    }
    const extended = this.#chain.extend(head);
    if (!extended.ok) {
      // A head past the pin whose `prev` is no head this object holds follows on from no pin; any other refusal is the head's own.
      return { follows: extended.code !== "chain_broken", code: extended.code };
    }
    this.#keepHead(extended.seq, head);
    this.#movedTo([head]);
    return { follows: true, code: "taken" };
  }

  /** The rotation record (rule 342): how many rotation heads the pinned chain holds, kept across a pin reset; undefined before any pin. */
  rotations(): number | undefined {
    // With a chain pinned, the count is the chain's own, which the core verified: a stored number is never taken above or below it.
    // The stored record speaks only while no head is pinned, after a reset (rule 342). No package sets it (package.ts, `isOwnKey`).
    const kept = this.#storage.kv.get(ROTATIONS_KEY);
    return this.#chain?.state().rotations ?? (typeof kept === "number" ? kept : undefined);
  }

  /**
   * What the pin's last move did to the devices when it went over a rotation head (rules 52 and 341), or undefined for any other move: the
   * id of the entry the rotation keeps, and the key ids of the keys that entry lists. A connection is the kept device's only by the key
   * that signed for it, never by what an earlier head's entry listed: whoever held the old root key could write any entry.
   */
  rotationKept(): RotationKept | undefined {
    return this.#kept;
  }

  /**
   * A cancel statement on that route, checked against the pinned chain and never one the backend serves (rule 98). The keys it stops go at
   * once: those released under the intent, routine or task it names, and under their renewals.
   */
  takeCancel(cancel: Uint8Array): Result<{ readonly names: "intent" | "routine" | "task" | "device" | "reset"; readonly target: string }> {
    if (this.#chain === undefined) {
      return { ok: false, code: "unknown_bundle_head" };
    }
    const verified = this.#chain.verifyCancel(cancel);
    if (!verified.ok) {
      return verified;
    }
    const { names, target } = verified;
    try {
      if (names === "intent" && target instanceof Uint8Array) {
        this.#made?.dropIntent(target);
      } else if (names === "routine" && typeof target === "string") {
        this.#made?.dropRoutine(target);
      } else if (names === "task" && typeof target === "string") {
        this.#made?.dropTask(target);
      }
      // A web device's retire (crypto objects spec, rule 258) drops no key held here: a vault-only device signs no intent, so none was released
      // under it. The caller records it, and the vault connections of that device end (client protocol, rule 918).
    } finally {
      this.#changed();
    }
    return { ok: true, names, target: target instanceof Uint8Array ? encodeBase64url(target) : target };
  }

  /** Wipes every key and plaintext the instance holds, its activation's included; nothing here works afterwards. */
  destroy(): void {
    try {
      this.#crypto.dropAll();
    } finally {
      this.#changed();
    }
  }

  #requireChain(): BundleChain {
    if (this.#chain === undefined) {
      throw new SealedStoreUnavailable();
    }
    return this.#chain;
  }

  /**
   * A drop (the home spec, rule 67): when the last head names no home and still lists the device the last home head named, that device, that head's
   * id (`bundle`) and the id of the head after it, which dropped the home; undefined otherwise. With `before`, the count of heads pinned before the
   * newest, only when the last of those named a home: the object held that home's Sylo when the drop came. Read as signed, checking nothing.
   */
  homeDropped(
    before?: number,
  ): { readonly head: Uint8Array; readonly bundle: Uint8Array; readonly device: Uint8Array; readonly signer?: Uint8Array } | undefined {
    const stored = this.#storedHeads();
    const homeOf = (bytes: Uint8Array): Uint8Array | undefined => {
      const decoded = this.#crypto.decodeObject("bundle", bytes);
      const ext = decoded.ok ? decoded.object.ext : undefined;
      const named = ext !== null && typeof ext === "object" && !(ext instanceof Uint8Array) ? (ext as Record<string, unknown>)["!home"] : undefined;
      const id = named !== null && typeof named === "object" ? (named as Record<string, unknown>).device : undefined;
      return id instanceof Uint8Array ? id : undefined;
    };
    if (before !== undefined && (before < 1 || homeOf(stored[before - 1] ?? new Uint8Array()) === undefined)) {
      return undefined;
    }
    const last = stored.findLastIndex((bytes) => homeOf(bytes) !== undefined);
    const left = last < 0 ? undefined : homeOf(stored[last] ?? new Uint8Array());
    const dropping = stored[last + 1];
    if (left === undefined || dropping === undefined || !this.listedDevices().some((listed) => sameBytes(listed, left))) {
      return undefined;
    }
    const named = this.#crypto.decodeObject("bundle", stored[last] ?? new Uint8Array());
    const dropped = this.#crypto.decodeObject("bundle", dropping);
    if (!named.ok || !dropped.ok) {
      return undefined;
    }
    const signer = this.#homingSigner(dropped.object.ext);
    return { head: dropped.id, bundle: named.id, device: left, ...(signer === undefined ? {} : { signer }) };
  }

  /** The device whose presence key signed a head's home statement (crypto objects rule 266), as the pinned chain knows its keys; undefined for none. */
  #homingSigner(ext: unknown): Uint8Array | undefined {
    const homing = ext !== null && typeof ext === "object" && !(ext instanceof Uint8Array) ? (ext as Record<string, unknown>).homing : undefined;
    const statement = homing instanceof Uint8Array ? this.#crypto.decodeObject("home", homing) : undefined;
    const by = statement?.ok === true ? statement.object.by : undefined;
    return by instanceof Uint8Array ? (this.#chain?.keyHistory(by)?.device ?? undefined) : undefined;
  }

  /** The account's heads from the genesis that this object pinned, for a box that checks an approval against the chain itself; none before any. */
  chainHeads(): readonly Uint8Array[] | undefined {
    const heads = this.#storedHeads();
    return heads.length === 0 ? undefined : heads;
  }

  #storedHeads(): Uint8Array[] {
    return this.#storage.sql
      .exec("SELECT head FROM chain_heads ORDER BY seq")
      .toArray()
      .map((row) => {
        if (!(row.head instanceof ArrayBuffer)) {
          throw new TypeError("expected a blob column");
        }
        return new Uint8Array(row.head);
      });
  }

  #openStored(): BundleChain | undefined {
    const heads = this.#storedHeads();
    if (heads.length === 0) {
      return undefined;
    }
    const opened = this.#crypto.openChain({ heads, pinned: { account: this.account } });
    return opened.ok ? opened.chain : undefined;
  }

  #keepHead(seq: number, head: Uint8Array): void {
    this.#storage.sql.exec("INSERT OR REPLACE INTO chain_heads (seq, head) VALUES (?, ?)", seq, head.slice().buffer);
  }

  /** The pin moved past `heads`, just kept in order, the last of them the head it holds now; nothing when none was. */
  #movedTo(heads: readonly Uint8Array[]): void {
    if (heads.length === 0) {
      return;
    }
    const chain = this.#chain;
    // The record follows the chain it accepted, whatever was stored: a chain with fewer rotations than a true record was refused before here.
    if (chain !== undefined && this.#storage.kv.get(ROTATIONS_KEY) !== chain.state().rotations) {
      this.#storage.kv.put(ROTATIONS_KEY, chain.state().rotations);
    }
    this.#kept = this.#rotated(heads);
    if (this.#kept !== undefined) {
      // Every secret held is of an epoch older than a rotation epoch, or of a scope the rotation dropped: all of it is forgotten, the kept
      // device's intents with it (rule 341), and older data is read through the rotation's links once a device brings the new epochs' secrets.
      this.dropKeys();
    }
    // A head can retire a device or an epoch: what was opened before it is opened again, under the chain as it is now.
    this.#opened.clear();
    this.#pinMoved?.(heads);
  }

  // The newest rotation head among `heads`: the one entry it keeps, by its id and its keys' ids.
  #rotated(heads: readonly Uint8Array[]): RotationKept | undefined {
    const rotation = heads.findLast((head) => {
      const decoded = this.#crypto.decodeObject("bundle", head);
      return decoded.ok && isRotationHead(decoded.object);
    });
    return rotation === undefined ? undefined : keptOf(this.#crypto, rotation);
  }

  /**
   * Called whenever the pin moves to another head, so the devices it lists can be compared with those before (client protocol, rule 258): once
   * for each batch of heads kept, with all of them in order, once the chain holds every one, so what is decided from the chain is decided on
   * the last of them.
   */
  onPinMoved(listener: (heads: readonly Uint8Array[]) => void): void {
    this.#pinMoved = listener;
  }

  /**
   * Calls `listener` whenever keys come or go: a session's or a release's keys taken, a release or a device's keys dropped, the idle tail,
   * an expired intent or keys the chain no longer lists forgotten, a cancel, or the instance wiped. The sealed store drops what it holds in memory of what it opened then.
   */
  onKeysChanged(listener: () => void): void {
    this.#keysChanged.add(listener);
  }

  #changed(): void {
    this.#opened.clear();
    this.#memoValidUntil = Math.min(Number.POSITIVE_INFINITY, ...[...this.#intents.values()].map((intent) => intent.exp));
    for (const listener of this.#keysChanged) {
      listener();
    }
  }
}

/**
 * Whether an intent is a sub-intent that names `peers` and nothing else: exactly one pair, as a sub-intent names (crypto objects spec, rules 68 and 344), and
 * that pair `peers`. The one test for it, wherever such an intent is told apart: holding and dropping the secret here, and in sylo.ts the opening pass it
 * starts and the registration it never gets.
 */
export function namesPeersAlone(intent: Pick<LiveIntent, "kind" | "scopes">): boolean {
  return intent.kind === "sub" && intent.scopes.length === 1 && intent.scopes[0]?.scope === "peers";
}

/** The scope epochs an activation holds, as one comparable string: what tells whether a forget took any key. */
function scopesOf(held: readonly ScopeEpoch[]): string {
  return held
    .map(({ scope, epoch }) => `${scope}:${epoch}`)
    .sort()
    .join(",");
}

/**
 * Whether a signed web intent says `view` (crypto objects spec, rules 116 and 287), read from its members with no signature checked: the grant's signer
 * wrote it, and the extension checks the grant itself before it takes an offer under it.
 */
export function grantSaysView(crypto: SyloCrypto, grant: Uint8Array): boolean {
  const decoded = crypto.decodeObject("intent", grant);
  if (!decoded.ok || decoded.object.kind !== "web") {
    return false;
  }
  const ext = decoded.object.ext;
  return typeof ext === "object" && ext !== null && !(ext instanceof Uint8Array) && !Array.isArray(ext) && (ext as TapeMap).view === true;
}

/** Whether an intent carries the one-turn mark (crypto objects spec, rule 277), read from its members with no signature checked. */
function isOneTurn(crypto: SyloCrypto, intent: Uint8Array): boolean {
  const decoded = crypto.decodeObject("intent", intent);
  const ext = decoded.ok ? decoded.object.ext : undefined;
  return typeof ext === "object" && ext !== null && !(ext instanceof Uint8Array) && !Array.isArray(ext) && (ext as TapeMap)["!one-turn"] === true;
}

/** A rotation's kept device (rule 341): the id its entry has, and the key ids of the keys it lists (rule 12). */
export interface RotationKept {
  readonly now: Uint8Array;
  readonly keys: readonly Uint8Array[];
}

/** Whether a decoded head carries `!rotate` (crypto objects spec, rule 336): a rotation head, once its chain verifies. */
function isRotationHead(head: Readonly<Record<string, unknown>>): boolean {
  const ext = head.ext;
  return typeof ext === "object" && ext !== null && !(ext instanceof Uint8Array) && Reflect.get(ext, "!rotate") !== undefined;
}

// The one device entry a verified rotation head lists: its id, and each of its keys' ids, computed by the core with the key's own algorithm.
function keptOf(crypto: SyloCrypto, head: Uint8Array): RotationKept | undefined {
  const decoded = crypto.decodeObject("bundle", head);
  const [device]: unknown[] = decoded.ok && Array.isArray(decoded.object.devices) ? decoded.object.devices : [];
  const id: unknown = typeof device === "object" && device !== null ? Reflect.get(device, "id") : undefined;
  const listed: unknown = typeof device === "object" && device !== null ? Reflect.get(device, "keys") : undefined;
  if (!(id instanceof Uint8Array)) {
    return undefined;
  }
  const keys = (Array.isArray(listed) ? listed : []).flatMap((key: unknown) => {
    const pk: unknown = typeof key === "object" && key !== null ? Reflect.get(key, "pk") : undefined;
    const alg: unknown = typeof key === "object" && key !== null ? Reflect.get(key, "alg") : undefined;
    return pk instanceof Uint8Array && typeof alg === "string" ? [crypto.keyId(alg, pk)] : [];
  });
  return { now: id, keys };
}

// The key id an intent names as its signer (`by`), read once the core verified the intent under that key.
function signedBy(crypto: SyloCrypto, intent: Uint8Array): { readonly by?: Uint8Array } {
  const decoded = crypto.decodeObject("intent", intent);
  const by = decoded.ok ? decoded.object.by : undefined;
  return by instanceof Uint8Array ? { by } : {};
}

// A head's id (rule 11), as the core computes it; empty for bytes that are no head.
function idOf(crypto: SyloCrypto, head: Uint8Array): Uint8Array {
  const decoded = crypto.decodeObject("bundle", head);
  return decoded.ok ? decoded.id : new Uint8Array();
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
