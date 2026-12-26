// The Rust crypto core's operations the backend calls. TypeScript runs no keyed operation and no Sylo protocol crypto (AGENTS.md): checking a
// service request's signature, decoding and verifying bundle heads, checking request proofs, intents, activation requests and cancel statements,
// decoding envelopes, and hashing and sealing Unlock Log entries all happen in the core, built as WebAssembly (crypto/wasm). The backend sees
// only this interface; codes are the specs' error codes. A core serves one environment, fixed when it's made: in production it refuses every
// chain that lists a dev device (crypto objects spec, rule 63).

import type { PlaceToken } from "@sylo/protocol/api/routes";
import type { EpochLinkEntry, Header, ScopeEpoch } from "@sylo/protocol/api/rules";
import type { Environment } from "./config.ts";

/** A refusal, with its code: the backend API spec's for a service request, the crypto objects spec's for everything else. */
export type CoreRefusal = { readonly ok: false; readonly code: string };
export type CoreResult<T> = ({ readonly ok: true } & T) | CoreRefusal;

export interface ServiceRequest {
  /** The service public keys the backend knows, by name (rule 14). */
  readonly keys: ReadonlyMap<string, Uint8Array>;
  readonly now: number;
  readonly method: string;
  /** The path and query, exactly as the request line carried them. */
  readonly target: string;
  /** Every value the request carried for each header of rule 11, by lowercase name, in order. */
  readonly headers: Readonly<Record<string, readonly string[]>>;
  /** The SHA-256 of the body's bytes, hashed as they came: the signed string holds only it (rule 12), so the body never enters the core. */
  readonly bodyDigest: Uint8Array;
}

/** A service request whose signature, key and time passed rule 15's steps 1 to 4. Its nonce is the caller's to remember (step 5). */
export interface VerifiedServiceRequest {
  readonly key: string;
  readonly account: Uint8Array;
  readonly intent: Uint8Array | null;
  readonly nonce: Uint8Array;
  readonly time: number;
}

/** What the backend reads from a bundle head before it checks the chain: its place, the ids of the devices it lists, and a genesis's identity key. */
export interface DecodedHead {
  readonly seq: number;
  readonly devices: readonly Uint8Array[];
  /** The identity public key a genesis names; null for any later head, which names none. */
  readonly identity: Uint8Array | null;
  /**
   * The web entries (crypto objects rule 246) the head lists: devices whose keys prove no request that adds a device or connects a browser
   * (rules 32 and 250), and whose requests reach only the routes of backend API rule 148's table.
   */
  readonly web: readonly WebEntry[];
  /** The scope and epoch of each epoch entry the head lists (crypto objects rule 61): the epochs a scope wrap may name (backend API rule 149). */
  readonly epochs: readonly { readonly scope: string; readonly epoch: number }[];
  /** The id of the head before it, which it names as `prev`; null for a genesis. */
  readonly prev: Uint8Array | null;
  /** The id of the recovery wrap it names (crypto objects rule 89), or null when it names none. */
  readonly wrap: Uint8Array | null;
  /** Whether it carries `recovery`, the words' signing key (crypto objects rule 330). */
  readonly recovery: boolean;
  /**
   * Whether it carries statements (`signers`, crypto objects rule 332). A head with none carries no authority, whatever else it says, so it
   * is a plain head if its chain takes it at all.
   */
  readonly signers: boolean;
  /**
   * Whether it carries a device-change statement (`change`, crypto objects rule 114). That is no authority, but where a trusted `biometric` key signed it the head moves
   * the trusted set all the same (rule 331, step 3), and only the chain shows whose key did.
   */
  readonly change: boolean;
  /** Whether it carries `!rotate` (crypto objects rule 336): a rotation head, once the chain with it verifies. */
  readonly rotation: boolean;
  /**
   * One label for each known key it lists (crypto objects rule 58), the same for the same key wherever it is listed: what rule 65's step 7
   * counts by key id, which the reserved space counts too (backend API rule 200).
   */
  readonly keys: readonly string[];
}

/** What a head is once its chain verified (crypto objects rule 333): only a `trusted` head and a `rotation` head carry an authority. */
export type HeadKind = "plain" | "trusted" | "rotation";

/**
 * What the backend reads of a verified chain's trust (crypto objects rules 331, 338 and 339), derived by the core as it replays the chain:
 * whether a recovery key is committed, whether the trusted set holds any signer, what each head is, and the newest rotation head with each
 * scope's rotation epoch.
 */
export interface ChainTrust {
  readonly committed: boolean;
  /** Whether the trusted set is not empty: a committed recovery key, or a trusted `biometric` key. */
  readonly trusted: boolean;
  /** What each head is, from the genesis on; the genesis counts as `plain` unless it carries an authority, which none does. */
  readonly kinds: readonly HeadKind[];
  /** The newest rotation head's `seq` and each scope's rotation epoch, or null for a chain no rotation changed. */
  readonly rotation: { readonly seq: number; readonly floors: readonly ScopeEpoch[] } | null;
}

/**
 * What a chain says for its line after its last head (crypto objects rules 356 and 358): the head that last moved it (the genesis, or the
 * newest head that changed the trusted set or rotated), whether that head is a rotation head, the count of rotation heads, and the current
 * identity public key. A head needs a line statement exactly when `seq` is its own (rule 357).
 */
export interface LineState {
  readonly seq: number;
  readonly rotation: boolean;
  readonly rotations: number;
  readonly identity: Uint8Array;
}

/** A line the core checked against its chain (crypto objects rule 358): its tip's number and id, and whether a first statement replaced a held line. */
export interface VerifiedLine {
  readonly n: number;
  readonly line: Uint8Array;
  readonly replaced: boolean;
}

/** A web entry of a head: its device's id, when it ends (`until`), and the id and KEM of the key a scope wrap is sealed to (its `recipient`). */
export interface WebEntry {
  readonly id: Uint8Array;
  readonly until: number;
  readonly recipient: { readonly kem: number; readonly kid: Uint8Array };
}

/** A chain that verified: its account id, and its last head's `seq` and id. */
export interface VerifiedChain {
  readonly account: Uint8Array;
  readonly seq: number;
  readonly head: Uint8Array;
}

/**
 * A verifier's pin (crypto objects spec, rule 66): the account a chain must be, and, both or neither, the `seq` and id of the head it must hold
 * at that place. The backend pins every chain it stores to its user's account and newest stored head.
 */
export type Pin =
  | { readonly account: Uint8Array; readonly seq?: never; readonly head?: never }
  | { readonly account: Uint8Array; readonly seq: number; readonly head: Uint8Array };

/** Which key a request proof may be signed with (crypto objects spec, rule 95, step 5): any known key of the device, or a presence key. */
export type KeyNeed = "any" | "presence";

/** A request proof that verified: the device that made it, the role of its key, and its time and nonce (rule 95). */
export interface VerifiedProof {
  readonly device: Uint8Array;
  readonly role: string;
  readonly at: number;
  readonly nonce: Uint8Array;
}

/** What a request proof says of itself before any chain is read: its time and nonce (rule 95's form, decoded as rule 48 says). */
export interface ProofForm {
  readonly at: number;
  readonly nonce: Uint8Array;
}

/** The most an envelope's header takes (crypto objects spec, rule 33): the core reads it from an envelope's first this many bytes. */
export const HEADER_MAX = 4096;

/** An envelope's header as the core decoded it (crypto objects spec, rules 33 and 34): its members, and how many bytes it takes. */
export interface DecodedEnvelope {
  readonly header: Header;
  readonly headerLength: number;
  /** The envelope's id (crypto objects spec, rule 11), which covers its payload: null when only its first bytes were decoded. */
  readonly id: Uint8Array | null;
}

/** What the backend reads of an intent before it verifies it: its kind, and a renewal's or sub-intent's `parent` (rule 27). */
export interface DecodedIntent {
  readonly kind: string;
  readonly parent: Uint8Array | null;
  /** The routine a routine intent names, or the task a task intent names; null for every other kind. */
  readonly routine: string | null;
  readonly task: string | null;
}

/** A cancel record the backend keeps (rule 88): an intent by its id, or a routine or a task by its id. */
export type CancelRecord = { readonly intent: Uint8Array } | { readonly routine: string } | { readonly task: string };

/** An intent the core verified in the reader role (crypto objects spec, rule 70): what it names and allows. */
export interface VerifiedIntent {
  readonly id: Uint8Array;
  /** The intent itself, or for a renewal the routine or task intent it renews: whose read budget counts its reads. */
  readonly root: Uint8Array;
  readonly kind: string;
  readonly scopes: readonly ScopeEpoch[];
  readonly nbf: number;
  readonly exp: number;
  /** The intent's read budget; null for a renewal, which spends its root's. */
  readonly reads: number | null;
  /** The routine a routine intent names; null for any other kind, a renewal included. */
  readonly routine: string | null;
  /** The task a task intent names; null for any other kind. */
  readonly task: string | null;
  /** The device whose key signed it, as the chain lists the key, and that key's role: a grant's signer, whose removal ends it (rule 140). */
  readonly device: Uint8Array;
  readonly role: string;
}

/** An activation request the core verified (crypto objects spec, rule 104): the activation it came from, its time and nonce. */
export interface VerifiedActivation {
  readonly activation: Uint8Array;
  readonly at: number;
  readonly nonce: Uint8Array;
}

/** A cancel statement the core verified (crypto objects spec, rules 98 and 101): what it names. */
export interface VerifiedCancel {
  readonly names: "intent" | "routine" | "task" | "reset" | "device";
  /** An intent's or a reset's id, or a routine's or a task's. */
  readonly target: Uint8Array | string;
}

/** An epoch entry of a chain's last head: the scope and epoch, the KEM and key id of its recipient key, and when it starts. */
export interface EpochEntry {
  readonly scope: string;
  readonly epoch: number;
  readonly kem: number;
  readonly kid: Uint8Array;
  readonly from: number;
}

/** A record version or a blob an Unlock Log entry names (rule 77). */
export type LogItem =
  | { readonly scope: string; readonly kind: string; readonly id: string; readonly version: number }
  | { readonly scope: string; readonly blob: string };

/**
 * What an entry the backend writes itself says (rule 76): the envelopes it served, or those your Sylo deleted, overwrote or re-wrapped; or, for the receipt of a
 * release the key-release Worker is about to answer, the receipt it handed the backend (rule 175).
 */
export type BackendEvent =
  | { readonly event: "read" | "write"; readonly intent: Uint8Array; readonly items: readonly LogItem[] }
  | { readonly event: "release"; readonly receipt: Uint8Array };

/** What an Unlock Log entry's hash covers (rule 66). */
export interface LogEntryFields {
  readonly account: Uint8Array;
  readonly seq: number;
  readonly at: number;
  readonly writer: string;
  readonly prev: Uint8Array | null;
  readonly envelope: Uint8Array;
}

/** A move statement the core verified (crypto objects spec, rule 279): its id, the device it moves the Sylo to or the cloud, and its signer. */
export interface VerifiedMove {
  readonly id: Uint8Array;
  readonly to: Uint8Array | "cloud";
  readonly device: Uint8Array;
  readonly exp: number;
}

/** What the backend reads of a package's manifest (crypto objects spec, rule 283) before storing it, checking no signature. */
export interface DecodedManifest {
  readonly account: Uint8Array;
  readonly package: Uint8Array;
  /** The key id of the key that signed it, which the backend checks against the one its writer must use (backend API spec, rule 162). */
  readonly by: Uint8Array;
}

/** The part of a package an upload's blob id names, of the account it is stored under (backend API spec, rule 162). */
export interface PartName {
  readonly account: Uint8Array;
  readonly package: Uint8Array;
  readonly part: number;
}

/** A package part's header (crypto objects spec, rules 231 and 282), read with no key: the key id its content key is wrapped to, and where its
 * sealed segments begin. */
export interface DecodedPart {
  readonly kid: Uint8Array;
  readonly headerLength: number;
}

/** Whose a service key is (rule 14): the edge's, which signs place tokens too, or the key-release Worker's, which signs none (rule 141). */
export type KeyCaller = "edge" | "keyrelease";

/** What a place token the core verified says: where the edge saw the joiner come from (rule 141). */
export interface VerifiedPlace {
  readonly country: string;
  readonly region: string | null;
  readonly city: string | null;
}

/** What a signed peer item names (crypto objects rule 351): who signed it, for whom, and under which `peers` epoch. */
export interface PeerItemNames {
  readonly from: Uint8Array;
  readonly to: Uint8Array;
  readonly epoch: number;
}

/**
 * What a line statement says of itself (crypto objects rule 356), read with no signature checked: its number, the count of rotation heads its chain held
 * at it, and the account's identity public key after it. The backend checked each statement it stored against the chain (rule 358).
 */
export interface LineStatementNames {
  readonly n: number;
  readonly rotations: number;
  readonly identity: Uint8Array;
}

/** What a chat's signed message says of itself (crypto objects rule 379): its chat, its sender and the number of the talk card whose key signs it. */
export interface ChatMessageNames {
  readonly chat: string;
  readonly from: Uint8Array;
  readonly card: { readonly rotations: number; readonly n: number };
}

/** What a talk card says of itself (crypto objects rule 375): its account and its number. */
export interface TalkCardNames {
  readonly account: Uint8Array;
  readonly rotations: number;
  readonly n: number;
}

export interface Core {
  /** The environment whose verifier this core is, fixed when it was made. */
  readonly environment: Environment;
  /** The bytes of the core's memory now, which never shrinks until the core replaces its instance. */
  readonly memoryBytes: number;
  /** Rule 15's steps 1 to 4, as the backend API spec's `verify_request` with no nonce seen yet, from the body's SHA-256. */
  verifyServiceRequest(request: ServiceRequest): CoreResult<VerifiedServiceRequest>;
  /** Rule 48 for a bundle head: the crypto objects spec's `decode_object` with type `bundle`. */
  decodeBundleHead(head: Uint8Array): CoreResult<DecodedHead>;
  /**
   * The key id that signed the device-change statement a bundle head carries, and the time it says it was made (crypto objects rule 114), read
   * with no signature checked; null for a head with none, or that doesn't decode, or whose statement doesn't, which extending a chain with it
   * refuses (rule 115).
   */
  headChange(head: Uint8Array): { readonly by: Uint8Array; readonly at: number } | null;
  /** Rule 14's check of an Ed25519 public key (crypto objects spec): 32 bytes that decode, encode back the same, of no small order. */
  checkPublicKey(key: Uint8Array): boolean;
  /** Rule 48 for a request proof, checking no signature: what can be checked of it before its chain is opened. */
  decodeRequestProof(proof: Uint8Array): CoreResult<ProofForm>;
  /**
   * Rule 48 for an envelope (`decode_object` with type `envelope`), payload framing included, from its first bytes and its whole length: `prefix`
   * is the whole envelope, or for one too large to pass whole (a blob), at least its first 4096 bytes, which hold its header.
   */
  decodeEnvelope(prefix: Uint8Array, length: number): CoreResult<DecodedEnvelope>;
  /** Rule 48 for an intent, checking no signature: its kind and parent, which the backend looks up before it verifies it (rule 27). */
  decodeIntent(intent: Uint8Array): CoreResult<DecodedIntent>;
  /**
   * Rule 48 for a line statement (`decode_object` with type `peer-line`), checking no signature: its number, which says whether it is a
   * first statement (number 0, crypto objects rule 356). The backend takes a first statement by `put_line` alone (backend API rule 209).
   */
  decodeLineStatement(statement: Uint8Array): CoreResult<LineStatementNames>;
  /**
   * The name of the direct chat of two accounts (crypto objects rule 377, `direct_chat`), the same whichever is given first; `wrong_account` for one
   * account twice. Anyone who holds both ids works it out.
   */
  directChat(a: Uint8Array, b: Uint8Array): CoreResult<{ readonly chat: string }>;
  /** Rule 48 for a chat's signed message (`decode_object` with type `chat-message`), checking no signature: what it says of itself, which anyone can write. */
  decodeChatMessage(message: Uint8Array): CoreResult<ChatMessageNames>;
  /** Rule 48 for a talk card (`decode_object` with type `talk-card`), checking no signature: what it says of itself, which anyone can write. */
  decodeTalkCard(card: Uint8Array): CoreResult<TalkCardNames>;
  /**
   * Crypto objects rule 379's `check_chat_message`, for a report, with no key: the message against the talk card it names, which anyone can make up. With
   * `identity`, an identity key of the sender's line, `cardSigned` says whether that key signed the card; null without one. Any refusal means this card
   * doesn't bear the message out.
   */
  checkChatMessage(message: Uint8Array, card: Uint8Array, identity: Uint8Array | null): CoreResult<ChatMessageNames & { readonly cardSigned: boolean | null }>;
  /**
   * Rule 48 for a signed peer item (`decode_object` with type `peer-item`), checking no signature: the two accounts and the epoch it names
   * (crypto objects rule 351). What an item says of itself, and no more: anyone can write these members.
   */
  decodePeerItem(item: Uint8Array): CoreResult<PeerItemNames>;
  /**
   * A peer card's peer signing public key, `spk` (crypto objects rule 346), read as rule 48 decodes a card (`decode_object` with type
   * `peer-card`), checking no signature: what rule 203 counts an epoch's keys by, and rule 208 picks one card per key by.
   */
  peerCardKey(card: Uint8Array): CoreResult<{ readonly spk: Uint8Array }>;
  /**
   * Crypto objects rule 359 (`check_peer_item`): a signed item against one card the backend stored, with no key. It passes only when the
   * card is the item's `from`'s, of its epoch, and the item's signature is valid under the card's peer signing key. The card's own signature
   * isn't checked again, and nothing a receiver checks at opening is. Any refusal means this card doesn't bear the item out.
   */
  checkPeerItem(item: Uint8Array, card: Uint8Array): CoreResult<PeerItemNames>;
  /**
   * The work of one `checkPeerItem` that reaches the signature, for an item no stored card is tried against: the item checked under a card
   * made up here for its `from` and epoch, whose key signed nothing. Its outcome is never read. It keeps the time a report takes from
   * saying whether an account has a card of an epoch (backend API rule 208).
   */
  padPeerItemCheck(item: Uint8Array, names: PeerItemNames): void;
  /** The key id a receipt's `by` names, read as rule 48 decodes a receipt, checking no signature; null when it doesn't decode. */
  receiptBy(receipt: Uint8Array): Uint8Array | null;
  /** Rule 48 for a manifest (`decode_object` with type `home-manifest`), checking no signature. */
  decodeManifest(manifest: Uint8Array): CoreResult<DecodedManifest>;
  /**
   * A package part's header, read from its first bytes (`prefix`, its first 4096 or all of a shorter one) as the crypto objects spec's rule
   * 236 reads a backup's own header, with rule 48's codes for an object of the type `backup`, then `wrong_context` unless its context is
   * exactly the part's `name` gives; `length` is the whole part's.
   */
  decodePart(prefix: Uint8Array, length: number, name: PartName): CoreResult<DecodedPart>;
  /** A package's file list (crypto objects spec, rule 286), read with no key as a store of packages checks one: how many files it names. */
  readPackageFileList(list: Uint8Array): CoreResult<{ readonly files: number }>;
  /** The key id of the signing key (`sign`) of an activation key object (crypto objects spec, rule 102); null when it doesn't decode. */
  activationSigner(activation: Uint8Array): Uint8Array | null;
  /** A public key's key id (crypto objects spec, rule 12): `alg` a signature algorithm's name or a KEM id. */
  keyId(alg: string | number, pk: Uint8Array): Uint8Array;
  /** An Unlock Log entry's hash (backend API spec, rule 66). */
  logHash(entry: LogEntryFields): Uint8Array;
  /**
   * An invite's lookup from its lookup key (the people spec, rule 25): `H(T("sylo/v1/invite-lookup-hash", lookup key))`, what a redemption's
   * lookup key is compared with (backend API spec, rule 188, step 3). The backend holds no secret, so it never derives a key: only this hash.
   */
  inviteLookup(lookupKey: Uint8Array): Uint8Array;
  /** Rules 65, 63 and 66 for a whole chain from its genesis: `verify_bundle`, as this core's environment's verifier. */
  verifyBundle(heads: readonly Uint8Array[], pinned: Pin | null): Promise<CoreResult<VerifiedChain>>;
  /**
   * Rule 141's check of a place token (`verify_place`), signed by a key of the edge's among `keys` within two minutes of `now`, in this core's
   * environment: `place_refused` for any other.
   */
  verifyPlace(check: {
    readonly keys: ReadonlyMap<string, { readonly pk: Uint8Array; readonly caller: KeyCaller }>;
    readonly now: number;
    readonly place: PlaceToken;
  }): CoreResult<VerifiedPlace>;
  /** Rule 96, `request_digest` in this core's environment, from the body's SHA-256. */
  requestDigest(request: { readonly method: string; readonly target: string; readonly bodyDigest: Uint8Array }): Uint8Array;
  /** Rule 95 against a chain checked as `verifyBundle` checks it, needing no presence key: `verify_request_proof`. */
  verifyRequestProof(heads: readonly Uint8Array[], pinned: Pin | null, proof: Uint8Array, request: Uint8Array): Promise<CoreResult<VerifiedProof>>;
  /**
   * The chain checked as `verifyBundle` checks it, held in the core to be extended head by head and to check proofs against, so a long chain
   * is verified once rather than on every request. Chains are public data: holding one holds no person's key. The open goes head by head and
   * lets other work run between heads, so a long chain holds no other request up for its whole length.
   */
  openChain(heads: readonly Uint8Array[], pinned: Pin | null): Promise<CoreResult<{ readonly chain: HeldChain }>>;
  /**
   * Replaces the core's instance when its memory has passed the core's threshold, unless it did so lately or a chain is opening: every held
   * chain dies, and opens again on its next use. Only for an idle moment, when no held chain is in use. Says whether it replaced it.
   */
  relieve(now: number): boolean;
}

/** A chain the core holds, as of its last head. */
export interface HeldChain extends VerifiedChain {
  /** False once the core's instance holding it was replaced (after a broken contract, or to give back memory): open it again. */
  readonly alive: boolean;
  /** Rule 65 for one more head, a dev device's refused in production; on a refusal the chain is unchanged. */
  extend(head: Uint8Array): CoreResult<VerifiedChain>;
  /**
   * Rule 95 against the chain as held: needing no presence key, or with `presence`, one (a deletion's and its cancel's, rules 118 and 119). At
   * `now`, the backend's clock: a web entry's keys are known only before its `until`, and without a clock never (crypto objects rule 251).
   */
  verifyRequestProof(proof: Uint8Array, request: Uint8Array, need?: KeyNeed, now?: number): CoreResult<VerifiedProof>;
  /** Rule 70 in the reader role, at `now`, with the backend's cancel records and, for a renewal, the intent it renews. */
  verifyIntent(check: {
    readonly intent: Uint8Array;
    readonly now: number;
    readonly parent: Uint8Array | null;
    readonly cancelled: readonly CancelRecord[];
  }): CoreResult<VerifiedIntent>;
  /**
   * Rule 104: the request under `intent` comes from the activation `activation` (its key object's bytes) and is the request whose digest is
   * `digest`; under a routine, task or renewal intent, with the receipt the activation holds and the key-release Worker's signing key.
   */
  verifyActivationRequest(check: {
    readonly intent: Uint8Array;
    readonly activation: Uint8Array;
    readonly request: Uint8Array;
    readonly digest: Uint8Array;
    readonly receipt: { readonly receipt: Uint8Array; readonly keyreleasePk: Uint8Array } | null;
  }): CoreResult<VerifiedActivation>;
  /** Rules 98 and 101 for the backend: a cancel statement against the chain as held, at `now` as `verifyRequestProof` reads it. */
  verifyCancel(cancel: Uint8Array, now?: number): CoreResult<VerifiedCancel>;
  /** The device a known key of the chain belongs to, by the key's id, as any head listed it; null for a key none did (backend API spec, rule 73). */
  keyDevice(kid: Uint8Array): Uint8Array | null;
  /** The epoch entries of the chain's last head, with their key ids. */
  epochs(): readonly EpochEntry[];
  /** The chain's trust as of its last head (crypto objects rules 331 and 338): the core's `chain_state`. */
  trust(): ChainTrust;
  /** What the chain says for its line after its last head (crypto objects rules 356 and 358): the core's `chain.line_state`. */
  lineState(): LineState;
  /**
   * Rule 347 against the chain as held, its account's own: a peer card the current identity signed, for a `peers` epoch entry of the last
   * head. The card's epoch, or the crypto objects spec's code.
   */
  verifyOwnCard(card: Uint8Array): CoreResult<{ readonly epoch: number }>;
  /**
   * Rule 376 against the chain as held, its account's own: a talk card the current identity signed for the count of rotations the chain holds.
   * The card's count of rotations and its number, or the crypto objects spec's code.
   */
  verifyOwnTalkCard(card: Uint8Array): CoreResult<{ readonly rotations: number; readonly n: number }>;
  /**
   * Rule 358 against the chain as held: `held`, the whole line already stored, from its statement 0, and `statements`, what follows it. `now`
   * is the backend's clock, which the backend always gives: it stores the line, so a first statement signed more than two minutes ahead of
   * it is `not_yet_valid`.
   */
  verifyOwnLine(check: { readonly held: readonly Uint8Array[]; readonly statements: readonly Uint8Array[]; readonly now: number }): CoreResult<VerifiedLine>;
  /** Where the chain's epoch links go (crypto objects spec, rule 291): each older epoch a newer one's secret reaches, which rule 57 serves by. */
  links(): readonly EpochLinkEntry[];
  /** The account's home (crypto objects spec, rule 267): the device the last head names as the home, or null for a Sylo in the cloud. */
  home(): Uint8Array | null;
  /** The key id of the background key the last head lists for the home device, or null for a Sylo in the cloud. */
  homeKey(): Uint8Array | null;
  /**
   * The device the newest head left (backend API rule 158, step 7): while the last head names no home, the home of the last head that named one;
   * null while a home is named, or none ever was.
   */
  leftHome(): Uint8Array | null;
  /** The key id of the background key the last head lists for `device`, or null for a device it doesn't list. */
  backgroundKey(device: Uint8Array): Uint8Array | null;
  /** Rule 279 against the chain as held, at `now`, as a backend checks a statement it keeps no record of: none taken, no move in progress. */
  verifyHomeMove(move: Uint8Array, now: number): CoreResult<VerifiedMove>;
  /**
   * Rule 87's checks of one receipt of this chain's account, with the Worker's signing key from the build: the account, the key, the signature. Not the receipt's
   * place in the chain, which the backend keeps no record of and devices check against the log (rule 74). The receipt's id.
   */
  verifyReceipt(receipt: Uint8Array, keyreleasePk: Uint8Array): CoreResult<{ readonly id: Uint8Array }>;
  /** Seals an entry the backend writes (rules 59, 67, 75 and 110): unauthenticated, to the current epoch of `core` at `now`; `log_unavailable` if none. */
  sealLogEntry(entry: BackendEvent, now: number): CoreResult<{ readonly envelope: Uint8Array }>;
  /** Frees the chain in the core; nothing for a chain no longer alive. */
  drop(): void;
}
