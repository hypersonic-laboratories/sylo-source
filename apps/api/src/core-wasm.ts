// The crypto core's WebAssembly build behind the backend's `Core`. The backend's checks hold no person's keys, so one instance serves the whole
// process (crypto/wasm/README.md); it runs every check here, and this module only moves arguments in and results out, but for an invite's lookup,
// the SHA-256 of a tagged input the core encodes (`inviteLookup`).

import { createHash } from "node:crypto";

import { type BundleChain, type Pin as CorePin, type InstanceOptions, SyloCrypto, SyloCryptoError, type TapeMap } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import type { PlaceToken } from "@sylo/protocol/api/routes";
import type { Header } from "@sylo/protocol/api/rules";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { type Config, ENVIRONMENTS, type Environment } from "./config.ts";
import {
  type CancelRecord,
  type ChainTrust,
  type ChatMessageNames,
  type Core,
  type CoreResult,
  type DecodedEnvelope,
  type DecodedHead,
  type DecodedIntent,
  type DecodedManifest,
  type DecodedPart,
  HEADER_MAX,
  type HeldChain,
  type KeyCaller,
  type KeyNeed,
  type LineStatementNames,
  type LogEntryFields,
  type PartName,
  type PeerItemNames,
  type Pin,
  type ProofForm,
  type ServiceRequest,
  type TalkCardNames,
  type VerifiedActivation,
  type VerifiedCancel,
  type VerifiedChain,
  type VerifiedIntent,
  type VerifiedMove,
  type VerifiedPlace,
  type VerifiedProof,
  type VerifiedServiceRequest,
  type WebEntry,
} from "./core.ts";

/** What a decoded chat message names (crypto objects rule 379): its chat, its sender and its card's number. */
function messageNames(object: TapeMap): ChatMessageNames {
  const { chat, from, card } = object;
  const number = typeof card === "object" && card !== null && !(card instanceof Uint8Array) && !Array.isArray(card) ? (card as TapeMap) : undefined;
  const [rotations, n] = [number?.rotations, number?.n];
  if (typeof chat !== "string" || !(from instanceof Uint8Array) || typeof rotations !== "number" || typeof n !== "number") {
    throw new Error("the core decoded a chat message without its chat, its sender or its card");
  }
  return { chat, from, card: { rotations, n } };
}

/** The tag of an invite's lookup, the hash of its lookup key (the people spec, rule 25). */
const INVITE_LOOKUP_HASH = "sylo/v1/invite-lookup-hash";

/**
 * The most one call into the core takes, the core's own default: a bundle head of 2 MiB (crypto objects spec, rule 49) with room for the rest.
 * Chains go in head by head, and bodies only as their SHA-256, so no call passes it.
 */
export const MAX_CALL_BYTES = 2_162_688;

/**
 * The key of the card `padPeerItemCheck` makes up: a valid Ed25519 public key that is nobody's, the SHA-256 of a fixed label, so no one
 * holds a private key for it. The real-core test shows this label decodes as a key; a changed label must be checked the same way.
 */
const PAD_KEY = createHash("sha256").update("sylo/evidence-pad/0").digest();

/**
 * The card `padPeerItemCheck` checks an item against: one for the item's `from` and epoch, signed by nobody. Rule 359 only decodes a card
 * and checks no signature of the card's own, and this one's `spk` is a valid key, so the check runs to the item's signature and hashes what
 * a real check hashes, then fails there.
 */
export function padCard(crypto: SyloCrypto, names: PeerItemNames): Uint8Array {
  const body = crypto.encodeCbor({ v: 1, type: "peer-card", account: names.from, epoch: names.epoch, kem: 32, pk: PAD_KEY, spk: PAD_KEY, at: 0 });
  const card = body.ok ? crypto.encodeCbor({ body: body.bytes, sig: new Uint8Array(64) }) : body;
  if (!card.ok) {
    throw new Error("the core encoded no card to pad a check with");
  }
  return card.bytes;
}

/** When the core gives memory back: past `renewAbove` bytes, at an idle moment, at most once every `renewEveryMs`. */
export interface CoreLimits {
  readonly renewAbove: number;
  readonly renewEveryMs: number;
}

/**
 * Past 1 GiB the instance is replaced at the next idle moment, at most once every 10 minutes. The held chains' budget (`v1/chains.ts`) keeps
 * what they hold under a quarter of that, so a replacement is never followed by another for want of memory; the instance traps only at 4 GiB.
 */
export const CORE_LIMITS: CoreLimits = { renewAbove: 1_073_741_824, renewEveryMs: 600_000 };

/**
 * The release build of the core, loaded from the package's own file, as the verifier of the environment the backend checks under: in production it
 * refuses every dev device. On a standalone server it is made for that server, so it takes only accounts whose chain names it (crypto objects spec,
 * rule 367).
 */
export async function loadCore(placement: Pick<Config, "environment" | "standalone">): Promise<Core> {
  return wasmCore(SyloCrypto.instantiate(await loadModule(), coreOptions(placement)));
}

/** What the backend's one instance is made with: with no standalone server, exactly as before; on one, also its server's key id. */
export function coreOptions(placement: Pick<Config, "environment" | "standalone">): InstanceOptions {
  const { environment, standalone } = placement;
  return standalone === undefined ? { environment, maxCallBytes: MAX_CALL_BYTES } : { environment, maxCallBytes: MAX_CALL_BYTES, server: standalone.server };
}

/**
 * A head's decoded body as the core gives it: its `seq`, each device entry's `id`, a genesis's `identity`, each web entry's `until` and
 * `recipient` (whose key id the core computes: `keyId`), and the scope and epoch of each epoch entry.
 */
function headOf(object: Readonly<Record<string, unknown>>, keyId: (kem: number, pk: Uint8Array) => Uint8Array): DecodedHead {
  const { seq, devices, identity, scopes } = object;
  if (identity !== undefined && !(identity instanceof Uint8Array)) {
    throw new Error("the core decoded a genesis whose identity isn't bytes");
  }
  if (typeof seq !== "number" || !Array.isArray(devices) || !Array.isArray(scopes)) {
    throw new Error("the core decoded a bundle head without its seq, devices or scopes");
  }
  const ids = devices.map((device: unknown) => (typeof device === "object" && device !== null ? Reflect.get(device, "id") : undefined));
  if (!ids.every((id): id is Uint8Array => id instanceof Uint8Array)) {
    throw new Error("the core decoded a device entry without its id");
  }
  const web = devices.flatMap((device: unknown, at): WebEntry[] => {
    if (typeof device !== "object" || device === null || Reflect.get(device, "web") !== true) {
      return [];
    }
    const until: unknown = Reflect.get(device, "until");
    const recipient: unknown = Reflect.get(device, "recipient");
    const kem = typeof recipient === "object" && recipient !== null ? Reflect.get(recipient, "kem") : undefined;
    const pk = typeof recipient === "object" && recipient !== null ? Reflect.get(recipient, "pk") : undefined;
    const id = ids[at];
    if (typeof until !== "number" || typeof kem !== "number" || !(pk instanceof Uint8Array) || id === undefined) {
      throw new Error("the core decoded a web entry without its until or recipient");
    }
    return [{ id, until, recipient: { kem, kid: keyId(kem, pk) } }];
  });
  const epochs = scopes.map((entry: unknown) => {
    const scope = typeof entry === "object" && entry !== null ? Reflect.get(entry, "scope") : undefined;
    const epoch = typeof entry === "object" && entry !== null ? Reflect.get(entry, "epoch") : undefined;
    if (typeof scope !== "string" || typeof epoch !== "number") {
      throw new Error("the core decoded an epoch entry without its scope or epoch");
    }
    return { scope, epoch };
  });
  const { prev, wrap, ext } = object;
  const extensions: Readonly<Record<string, unknown>> = typeof ext === "object" && ext !== null ? (ext as Readonly<Record<string, unknown>>) : {};
  const keys = devices.flatMap((device: unknown): string[] => {
    const listed: unknown = typeof device === "object" && device !== null ? Reflect.get(device, "keys") : undefined;
    return Array.isArray(listed) ? listed.flatMap((key: unknown) => knownKey(key)) : [];
  });
  return {
    seq,
    devices: ids,
    identity: identity ?? null,
    web,
    epochs,
    prev: prev instanceof Uint8Array ? prev : null,
    wrap: wrap instanceof Uint8Array ? wrap : null,
    recovery: extensions.recovery !== undefined,
    signers: extensions.signers !== undefined,
    change: extensions.change !== undefined,
    rotation: extensions["!rotate"] !== undefined,
    keys,
  };
}

const KNOWN_ROLES = new Set(["background", "biometric", "passcode"]);

// A known key's label (crypto objects rule 58): a role this version knows with `es256`, or a web entry's passkey. A key id is the hash of the
// algorithm's name and the public key (rule 12), so the two together name the same key wherever a head lists it.
function knownKey(key: unknown): string[] {
  if (typeof key !== "object" || key === null) {
    return [];
  }
  const alg: unknown = Reflect.get(key, "alg");
  const role: unknown = Reflect.get(key, "role");
  const pk: unknown = Reflect.get(key, "pk");
  if (typeof alg !== "string" || typeof role !== "string" || !(pk instanceof Uint8Array)) {
    return [];
  }
  const known = (alg === "es256" && KNOWN_ROLES.has(role)) || (alg === "webauthn-es256" && role === "passkey");
  return known ? [`${alg}:${Buffer.from(pk).toString("base64url")}`] : [];
}

function headerOf(object: TapeMap): Header {
  const { kid, kem, ctx } = object;
  if (!(kid instanceof Uint8Array) || typeof kem !== "number" || typeof ctx !== "object" || ctx === null) {
    throw new Error("the core decoded an envelope header without its kid, kem or ctx");
  }
  return object as Header;
}

function cancelRecord(record: CancelRecord): CancelRecord {
  if ("intent" in record) {
    return { intent: record.intent };
  }
  return "routine" in record ? { routine: record.routine } : { task: record.task };
}

function proofOf(chain: BundleChain, proof: Uint8Array, request: Uint8Array, need: KeyNeed = "any", now?: number): CoreResult<VerifiedProof> {
  const verified = chain.verifyRequestProof({ proof, request, presence: need === "presence", ...(now === undefined ? {} : { now }) });
  return verified.ok ? { ok: true, device: verified.device, role: verified.role, at: verified.at, nonce: verified.nonce } : verified;
}

// The core reads a pin's members only as own members, so a pin carries exactly the ones it has. Half a pin is a broken contract: rule 66's
// rollback and fork checks need both, and it is never taken for an account-only pin.
function corePin(pin: Pin): CorePin {
  if (pin.seq === undefined && pin.head === undefined) {
    return { account: pin.account };
  }
  if (pin.seq === undefined || pin.head === undefined) {
    throw new Error("a pin with a head's seq or id but not both");
  }
  return { account: pin.account, seq: pin.seq, head: pin.head };
}

/** Lets the event loop run what waits, between two heads of an open. */
function turn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** An open that outlived the instance it began in: the request fails, and the chain opens again on its next use. */
class ReplacedDuringOpen extends Error {
  override readonly name = "ReplacedDuringOpen";
}

/**
 * Every call goes through `#use`. A `SyloCryptoError` is a broken contract, and one from inside the module zeroes the instance and ends it,
 * so on any of them the instance is replaced at once (`renew`) and the error goes on to the request, which fails as `internal`. Chains the old
 * instance held die with it: each held chain knows the instance it lives in, and the chain cache opens a dead one again.
 */
class WasmCore implements Core {
  #crypto: SyloCrypto;
  readonly environment: Environment;
  readonly #limits: CoreLimits;
  // Opens under way, which run across turns of the event loop: the instance is never replaced to give memory back while one is.
  #opening = 0;
  #relievedAt = Number.NEGATIVE_INFINITY;

  constructor(crypto: SyloCrypto, environment: Environment, limits: CoreLimits) {
    this.#crypto = crypto;
    this.environment = environment;
    this.#limits = limits;
  }

  get memoryBytes(): number {
    return this.#crypto.memoryBytes;
  }

  #use<T>(run: (crypto: SyloCrypto) => T): T {
    try {
      return run(this.#crypto);
    } catch (error) {
      if (error instanceof SyloCryptoError) {
        this.#crypto = this.#crypto.renew();
      }
      throw error;
    }
  }

  verifyServiceRequest(request: ServiceRequest): CoreResult<VerifiedServiceRequest> {
    const verified = this.#use((crypto) =>
      crypto.verifyRequest({
        keys: Object.fromEntries(request.keys),
        now: request.now,
        method: request.method,
        target: request.target,
        headers: request.headers,
        bodyDigest: request.bodyDigest,
        // The backend's own store remembers nonces (rule 15's step 5), so the core is given none.
        seen: [],
      }),
    );
    if (!verified.ok) {
      return verified;
    }
    const intent = verified.intent === null ? null : decodeBase64url(verified.intent);
    if (intent === undefined) {
      throw new Error("the core accepted an intent that isn't base64url");
    }
    return { ok: true, key: verified.key, account: verified.accountId, intent, nonce: verified.nonce, time: verified.time };
  }

  decodeBundleHead(head: Uint8Array): CoreResult<DecodedHead> {
    const decoded = this.#use((crypto) => crypto.decodeObject("bundle", head));
    return decoded.ok ? { ok: true, ...headOf(decoded.object, (kem, pk) => this.keyId(kem, pk)) } : decoded;
  }

  // The `by` of the statement in a head's `ext.change`, with no signature checked.
  headChange(head: Uint8Array): { readonly by: Uint8Array; readonly at: number } | null {
    const object = this.#use((crypto) => crypto.decodeObject("bundle", head));
    const ext = object.ok ? object.object.ext : undefined;
    const statement = typeof ext === "object" && ext !== null ? Reflect.get(ext, "change") : undefined;
    if (!(statement instanceof Uint8Array)) {
      return null;
    }
    const decoded = this.#use((crypto) => crypto.decodeObject("device-change", statement));
    const by = decoded.ok ? decoded.object.by : undefined;
    const at = decoded.ok ? decoded.object.at : undefined;
    return by instanceof Uint8Array && typeof at === "number" ? { by, at } : null;
  }

  checkPublicKey(key: Uint8Array): boolean {
    return this.#use((crypto) => crypto.checkEd25519PublicKey(key)).ok;
  }

  decodeRequestProof(proof: Uint8Array): CoreResult<ProofForm> {
    const decoded = this.#use((crypto) => crypto.decodeObject("request-proof", proof));
    if (!decoded.ok) {
      return decoded;
    }
    const { at, nonce } = decoded.object;
    if (typeof at !== "number" || !(nonce instanceof Uint8Array)) {
      throw new Error("the core decoded a request proof without its at or nonce");
    }
    return { ok: true, at, nonce };
  }

  decodeEnvelope(prefix: Uint8Array, length: number): CoreResult<DecodedEnvelope> {
    if (prefix.length >= length) {
      const whole = this.#use((crypto) => crypto.decodeObject("envelope", prefix.subarray(0, length)));
      return whole.ok ? { ok: true, header: headerOf(whole.object), headerLength: whole.headerLength, id: whole.id } : whole;
    }
    // The core takes exactly the first 4096 bytes of a longer envelope; fewer would be a broken contract, which ends the instance.
    if (prefix.length < HEADER_MAX) {
      throw new Error("an envelope's prefix shorter than the bytes its header is read from");
    }
    const decoded = this.#use((crypto) => crypto.decodeEnvelopeHeader(prefix.subarray(0, HEADER_MAX), length));
    return decoded.ok ? { ok: true, header: headerOf(decoded.object), headerLength: decoded.headerLength, id: null } : decoded;
  }

  decodeIntent(intent: Uint8Array): CoreResult<DecodedIntent> {
    const decoded = this.#use((crypto) => crypto.decodeObject("intent", intent));
    if (!decoded.ok) {
      return decoded;
    }
    const { kind, parent, routine, task } = decoded.object;
    if (typeof kind !== "string" || (parent !== undefined && !(parent instanceof Uint8Array))) {
      throw new Error("the core decoded an intent without its kind");
    }
    return { ok: true, kind, parent: parent ?? null, routine: typeof routine === "string" ? routine : null, task: typeof task === "string" ? task : null };
  }

  receiptBy(receipt: Uint8Array): Uint8Array | null {
    const decoded = this.#use((crypto) => crypto.decodeObject("receipt", receipt));
    return decoded.ok && decoded.object.by instanceof Uint8Array ? decoded.object.by : null;
  }

  decodeManifest(manifest: Uint8Array): CoreResult<DecodedManifest> {
    const decoded = this.#use((crypto) => crypto.decodeObject("home-manifest", manifest));
    if (!decoded.ok) {
      return decoded;
    }
    const { account, package: id, by } = decoded.object;
    if (!(account instanceof Uint8Array) || !(id instanceof Uint8Array) || !(by instanceof Uint8Array)) {
      throw new Error("the core decoded a manifest without its account, package or by");
    }
    return { ok: true, account, package: id, by };
  }

  decodePart(prefix: Uint8Array, length: number, name: PartName): CoreResult<DecodedPart> {
    const first = Math.min(HEADER_MAX, length);
    // Fewer bytes than the core reads a header from would be a broken contract, which ends the instance.
    if (prefix.length < first) {
      throw new Error("a part's prefix shorter than the bytes its header is read from");
    }
    const { account, package: id, part } = name;
    const read = this.#use((crypto) => crypto.decodePackagePartHeader({ prefix: prefix.subarray(0, first), length, account, package: id, part }));
    return read.ok ? { ok: true, kid: read.kid, headerLength: read.headerLength } : read;
  }

  readPackageFileList(list: Uint8Array): CoreResult<{ readonly files: number }> {
    const read = this.#use((crypto) => crypto.readPackageFileList(list));
    return read.ok ? { ok: true, files: read.files.length } : read;
  }

  activationSigner(activation: Uint8Array): Uint8Array | null {
    const decoded = this.#use((crypto) => crypto.decodeObject("activation-key", activation));
    const sign = decoded.ok ? decoded.object.sign : undefined;
    return sign instanceof Uint8Array ? this.keyId("ed25519", sign) : null;
  }

  keyId(alg: string | number, pk: Uint8Array): Uint8Array {
    return this.#use((crypto) => crypto.keyId(alg, pk));
  }

  logHash(entry: LogEntryFields): Uint8Array {
    const { account, seq, at, writer, prev, envelope } = entry;
    return this.#use((crypto) => crypto.logHash({ account, seq, at, writer, prev, envelope }));
  }

  // The tagged input is the core's canonical CBOR (crypto objects spec, rule 10), and H its SHA-256, which Node computes here as it does every
  // body digest: no key is involved, and the core's own lookup (`invite.keys`) is checked against this one with the people spec's vectors.
  inviteLookup(lookupKey: Uint8Array): Uint8Array {
    const input = this.#use((crypto) => crypto.encodeCbor([INVITE_LOOKUP_HASH, lookupKey]));
    if (!input.ok) {
      throw new Error(`the core refused an invite's tagged input: ${input.code}`);
    }
    return new Uint8Array(createHash("sha256").update(input.bytes).digest());
  }

  async verifyBundle(heads: readonly Uint8Array[], pinned: Pin | null): Promise<CoreResult<VerifiedChain>> {
    const opened = await this.#open(heads, pinned);
    if (!opened.ok) {
      return opened;
    }
    if (this.#crypto === opened.owner) {
      this.#use(() => opened.chain.drop());
    }
    return { ok: true, ...opened.summary };
  }

  verifyPlace(check: {
    readonly keys: ReadonlyMap<string, { readonly pk: Uint8Array; readonly caller: KeyCaller }>;
    readonly now: number;
    readonly place: PlaceToken;
  }): CoreResult<VerifiedPlace> {
    const keys = Object.fromEntries([...check.keys].map(([name, key]) => [name, { pk: key.pk, caller: key.caller }]));
    const verified = this.#use((crypto) => crypto.verifyPlace({ keys, now: check.now, place: check.place }));
    return verified.ok ? { ok: true, country: verified.country, region: verified.region, city: verified.city } : verified;
  }

  requestDigest(request: { readonly method: string; readonly target: string; readonly bodyDigest: Uint8Array }): Uint8Array {
    return this.#use((crypto) => crypto.requestDigest({ method: request.method, target: request.target, bodyDigest: request.bodyDigest }));
  }

  async verifyRequestProof(heads: readonly Uint8Array[], pinned: Pin | null, proof: Uint8Array, request: Uint8Array): Promise<CoreResult<VerifiedProof>> {
    const opened = await this.#open(heads, pinned);
    if (!opened.ok) {
      return opened;
    }
    if (this.#crypto !== opened.owner) {
      throw new ReplacedDuringOpen("the core's instance was replaced while a chain was opening");
    }
    return this.#use(() => {
      try {
        return proofOf(opened.chain, proof, request);
      } finally {
        opened.chain.drop();
      }
    });
  }

  decodePeerItem(item: Uint8Array): CoreResult<PeerItemNames> {
    const decoded = this.#use((crypto) => crypto.decodeObject("peer-item", item));
    if (!decoded.ok) {
      return decoded;
    }
    const { from, to, epoch } = decoded.object;
    if (!(from instanceof Uint8Array && to instanceof Uint8Array) || typeof epoch !== "number") {
      throw new Error("the core decoded a peer item without its accounts or its epoch");
    }
    return { ok: true, from, to, epoch };
  }

  peerCardKey(card: Uint8Array): CoreResult<{ readonly spk: Uint8Array }> {
    const decoded = this.#use((crypto) => crypto.decodeObject("peer-card", card));
    if (!decoded.ok) {
      return decoded;
    }
    const { spk } = decoded.object;
    if (!(spk instanceof Uint8Array)) {
      throw new Error("the core decoded a peer card without its peer signing key");
    }
    return { ok: true, spk };
  }

  checkPeerItem(item: Uint8Array, card: Uint8Array): CoreResult<PeerItemNames> {
    const checked = this.#use((crypto) => crypto.checkPeerItem({ item, card }));
    return checked.ok ? { ok: true, from: checked.from, to: checked.to, epoch: checked.epoch } : checked;
  }

  padPeerItemCheck(item: Uint8Array, names: PeerItemNames): void {
    // Whatever it answers is dropped: a pass here would mean nothing, as the card's key is no account's.
    this.#use((crypto) => crypto.checkPeerItem({ item, card: padCard(crypto, names) }));
  }

  decodeLineStatement(statement: Uint8Array): CoreResult<LineStatementNames> {
    const decoded = this.#use((crypto) => crypto.decodeObject("peer-line", statement));
    if (!decoded.ok) {
      return decoded;
    }
    const { n, rotations, identity } = decoded.object;
    if (typeof n !== "number" || typeof rotations !== "number" || !(identity instanceof Uint8Array)) {
      throw new Error("the core decoded a line statement without its number, its rotations or its identity");
    }
    return { ok: true, n, rotations, identity };
  }

  directChat(a: Uint8Array, b: Uint8Array): CoreResult<{ readonly chat: string }> {
    return this.#use((crypto) => crypto.directChat(a, b));
  }

  decodeChatMessage(message: Uint8Array): CoreResult<ChatMessageNames> {
    const decoded = this.#use((crypto) => crypto.decodeObject("chat-message", message));
    return decoded.ok ? { ok: true, ...messageNames(decoded.object) } : decoded;
  }

  decodeTalkCard(card: Uint8Array): CoreResult<TalkCardNames> {
    const decoded = this.#use((crypto) => crypto.decodeObject("talk-card", card));
    if (!decoded.ok) {
      return decoded;
    }
    const { account, rotations, n } = decoded.object;
    if (!(account instanceof Uint8Array) || typeof rotations !== "number" || typeof n !== "number") {
      throw new Error("the core decoded a talk card without its account or its number");
    }
    return { ok: true, account, rotations, n };
  }

  checkChatMessage(message: Uint8Array, card: Uint8Array, identity: Uint8Array | null): CoreResult<ChatMessageNames & { readonly cardSigned: boolean | null }> {
    const checked = this.#use((crypto) => crypto.checkChatMessage({ message, card, identity }));
    if (!checked.ok) {
      return checked;
    }
    const { chat, from, card: number } = checked.message;
    return { ok: true, chat, from, card: { rotations: number.rotations, n: number.n }, cardSigned: checked.cardSigned };
  }

  async openChain(heads: readonly Uint8Array[], pinned: Pin | null): Promise<CoreResult<{ readonly chain: HeldChain }>> {
    const opened = await this.#open(heads, pinned);
    return opened.ok ? { ok: true, chain: this.#held(opened.owner, opened.chain, opened.summary, opened.named) } : opened;
  }

  relieve(now: number): boolean {
    if (this.#opening > 0 || this.#crypto.memoryBytes <= this.#limits.renewAbove || now - this.#relievedAt < this.#limits.renewEveryMs) {
      return false;
    }
    this.#crypto = this.#crypto.renew();
    this.#relievedAt = now;
    return true;
  }

  /**
   * Opens a chain at its genesis and extends it head by head, letting the event loop run between heads, so neither a call nor the event loop
   * holds more than one head's work however long the chain. The core checks a chain head by head (rule 65) and its pin last (rule 66), so the
   * genesis opens unpinned and the pin is checked once the chain is whole: the same answer, refusal order included, as one call with every head
   * and the pin. A refusal drops what was opened.
   */
  async #open(
    heads: readonly Uint8Array[],
    pinned: Pin | null,
  ): Promise<CoreResult<{ readonly owner: SyloCrypto; readonly chain: BundleChain; readonly summary: VerifiedChain; readonly named: Uint8Array | null }>> {
    const owner = this.#crypto;
    const [genesis, ...rest] = heads;
    if (genesis === undefined || rest.length === 0) {
      const opened = this.#use((crypto) => crypto.openChain({ heads, pinned: pinned === null ? null : corePin(pinned) }));
      if (!opened.ok) {
        return opened;
      }
      const named = this.#use(() => opened.chain.home());
      return { ok: true, owner, chain: opened.chain, summary: { account: opened.account, seq: opened.seq, head: opened.head }, named };
    }
    this.#opening += 1;
    try {
      const opened = this.#use((crypto) => crypto.openChain({ heads: [genesis], pinned: null }));
      if (!opened.ok) {
        return opened;
      }
      const { chain } = opened;
      let summary: VerifiedChain = { account: opened.account, seq: opened.seq, head: opened.head };
      // The home of the last head that named one: the device a head without the home left (backend API rule 158, step 7).
      let named: Uint8Array | null = null;
      for (const head of rest) {
        await turn();
        // Another request's broken contract may have replaced the instance while this one waited: its handles are gone with it.
        if (this.#crypto !== owner) {
          throw new ReplacedDuringOpen("the core's instance was replaced while a chain was opening");
        }
        const extended = this.#use(() => chain.extend(head));
        if (!extended.ok) {
          this.#use(() => chain.drop());
          return extended;
        }
        summary = { account: extended.account, seq: extended.seq, head: extended.head };
        named = this.#use(() => chain.home()) ?? named;
      }
      const checked = pinned === null ? ({ ok: true } as const) : this.#use(() => chain.checkPin(corePin(pinned)));
      if (!checked.ok) {
        this.#use(() => chain.drop());
        return checked;
      }
      return { ok: true, owner, chain, summary, named };
    } finally {
      this.#opening -= 1;
    }
  }

  // A BundleChain behind the backend's HeldChain: its summary moves with each head it takes, and it lives only as long as its instance.
  #held(owner: SyloCrypto, chain: BundleChain, summary: VerifiedChain, homeNamed: Uint8Array | null): HeldChain {
    const core = this;
    let last = summary;
    let named = homeNamed;
    const live = (): BundleChain => {
      // A dead chain's call would only be refused by the instance it lived in, and must not renew the one that replaced it.
      if (core.#crypto !== owner) {
        throw new Error("a held chain of a core instance that was replaced: the chain cache opens it again");
      }
      return chain;
    };
    return {
      get account() {
        return last.account;
      },
      get seq() {
        return last.seq;
      },
      get head() {
        return last.head;
      },
      get alive() {
        return core.#crypto === owner;
      },
      extend(head) {
        const extended = core.#use(() => live().extend(head));
        if (!extended.ok) {
          return extended;
        }
        last = { account: extended.account, seq: extended.seq, head: extended.head };
        named = core.#use(() => live().home()) ?? named;
        return { ok: true, ...last };
      },
      verifyRequestProof: (proof, request, need, now) => core.#use(() => proofOf(live(), proof, request, need, now)),
      verifyIntent(check): CoreResult<VerifiedIntent> {
        const cancelled = check.cancelled.map(cancelRecord);
        const input =
          check.parent === null
            ? { intent: check.intent, now: check.now, as: "reader" as const, cancelled }
            : { intent: check.intent, now: check.now, as: "reader" as const, parent: check.parent, cancelled };
        const verified = core.#use(() => live().verifyIntent(input));
        if (!verified.ok) {
          return verified;
        }
        const { id, root, kind, scopes, nbf, exp, reads, routine, task, device, role } = verified;
        return { ok: true, id, root, kind, scopes, nbf, exp, reads, routine, task, device, role };
      },
      verifyActivationRequest(check): CoreResult<VerifiedActivation> {
        const { intent, activation, request: proof, digest: request, receipt } = check;
        const input =
          receipt === null
            ? { intent, activation, proof, request }
            : { intent, activation, proof, request, receipt: { receipt: receipt.receipt, keyreleasePk: receipt.keyreleasePk } };
        const verified = core.#use(() => live().verifyActivationRequest(input));
        return verified.ok ? { ok: true, activation: verified.activation, at: verified.at, nonce: verified.nonce } : verified;
      },
      verifyCancel(cancel, now): CoreResult<VerifiedCancel> {
        const verified = core.#use(() => live().verifyCancel(cancel, now));
        return verified.ok ? { ok: true, names: verified.names, target: verified.target } : verified;
      },
      keyDevice: (kid) => core.#use(() => live().keyHistory(kid))?.device ?? null,
      epochs: () =>
        core.#use(() => live().last()).scopes.map((entry) => ({ scope: entry.scope, epoch: entry.epoch, kem: entry.kem, kid: entry.kid, from: entry.from })),
      links: () => core.#use(() => live().links()),
      trust(): ChainTrust {
        const state = core.#use(() => live().state());
        const seq = state.kinds.lastIndexOf("rotation");
        return {
          committed: state.recovery !== null,
          trusted: state.recovery !== null || state.trusted.length > 0,
          kinds: state.kinds,
          rotation: seq < 0 ? null : { seq, floors: state.floors },
        };
      },
      lineState() {
        const { seq, rotation, rotations, identity } = core.#use(() => live().lineState());
        return { seq, rotation, rotations, identity };
      },
      verifyOwnCard(card) {
        const verified = core.#use(() => live().verifyOwnCard(card));
        return verified.ok ? { ok: true, epoch: verified.epoch } : verified;
      },
      verifyOwnTalkCard(card) {
        const verified = core.#use(() => live().verifyOwnTalkCard(card));
        return verified.ok ? { ok: true, rotations: verified.rotations, n: verified.n } : verified;
      },
      verifyOwnLine(check) {
        // The backend stores the line, so it always gives its clock (crypto objects rule 358, step 4): never null here.
        const verified = core.#use(() => live().verifyOwnLine({ held: check.held, statements: check.statements, now: check.now }));
        return verified.ok ? { ok: true, n: verified.n, line: verified.line, replaced: verified.replaced } : verified;
      },
      home: () => core.#use(() => live().home()),
      homeKey() {
        const home = core.#use(() => live().home());
        if (home === null) {
          return null;
        }
        const device = core.#use(() => live().last()).devices.find((entry) => Buffer.from(entry.id).equals(home));
        return device?.keys.find((key) => key.role === "background")?.kid ?? null;
      },
      leftHome: () => (core.#use(() => live().home()) === null ? named : null),
      backgroundKey(device) {
        const entry = core.#use(() => live().last()).devices.find((each) => Buffer.from(each.id).equals(device));
        return entry?.keys.find((key) => key.role === "background")?.kid ?? null;
      },
      verifyHomeMove(move, now): CoreResult<VerifiedMove> {
        const verified = core.#use(() => live().verifyHomeMove({ move, now, taken: [], current: null }));
        return verified.ok ? { ok: true, id: verified.id, to: verified.to, device: verified.device, exp: verified.exp } : verified;
      },
      verifyReceipt(receipt, keyreleasePk): CoreResult<{ readonly id: Uint8Array }> {
        // The core's check wants the receipt before this one; the backend keeps none, so the one this receipt names stands in for it (devices check the chain).
        const decoded = core.#use((crypto) => crypto.decodeObject("receipt", receipt));
        if (!decoded.ok) {
          return decoded;
        }
        const { seq, prev } = decoded.object;
        const previous = typeof seq === "number" && seq > 1 && prev instanceof Uint8Array ? { id: prev, seq: seq - 1 } : undefined;
        const verified = core.#use(() => live().verifyReceipt({ keyreleasePk, receipt, ...(previous === undefined ? {} : { previous }) }));
        return verified.ok ? { ok: true, id: verified.id } : verified;
      },
      sealLogEntry(entry, now) {
        const event =
          entry.event === "release"
            ? { event: entry.event, receipt: entry.receipt }
            : { event: entry.event, intent: entry.intent, items: entry.items.map((item) => ({ ...item })) };
        const sealed = core.#use(() => live().sealLogEntry({ entry: event, at: now, now }));
        return sealed.ok ? { ok: true, envelope: sealed.envelope } : sealed;
      },
      drop() {
        if (core.#crypto === owner) {
          core.#use(() => chain.drop());
        }
      },
    };
  }
}

export function wasmCore(crypto: SyloCrypto, limits: CoreLimits = CORE_LIMITS): Core {
  if (crypto.testInputs) {
    throw new Error("the crypto core's test build, with test-only inputs, which the backend never runs");
  }
  // The core still knows environments the backend doesn't run in, and its instance's environment names every signature and digest it checks.
  const environment = ENVIRONMENTS.find((name) => name === crypto.environment);
  if (environment === undefined) {
    throw new Error(`a crypto core made for ${crypto.environment}, an environment the backend doesn't run in`);
  }
  return new WasmCore(crypto, environment, limits);
}
