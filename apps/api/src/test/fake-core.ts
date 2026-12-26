// A stand-in for the crypto core in the backend's own tests, so the route logic around it (the order of checks, storage, conflicts, retries)
// is tested on inputs the tests make. It checks no signature and is never built into the backend: the real core runs the specs' vectors, and
// the vector runners run the backend with it.
import { createHash } from "node:crypto";
import type { PlaceToken } from "@sylo/protocol/api/routes";
import { serviceString } from "@sylo/protocol/api/service";
import { isAcceptableEd25519Key } from "@sylo/protocol/api/session-token";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { Environment } from "../config.ts";
import type {
  CancelRecord,
  ChainTrust,
  ChatMessageNames,
  Core,
  CoreResult,
  DecodedEnvelope,
  DecodedHead,
  DecodedIntent,
  DecodedManifest,
  DecodedPart,
  HeadKind,
  HeldChain,
  KeyCaller,
  LineState,
  LineStatementNames,
  PeerItemNames,
  Pin,
  ProofForm,
  ServiceRequest,
  TalkCardNames,
  VerifiedCancel,
  VerifiedChain,
  VerifiedIntent,
  VerifiedLine,
  VerifiedPlace,
  VerifiedProof,
  VerifiedServiceRequest,
} from "../core.ts";
import { lookupOf } from "./invites.ts";

const SKEW_MS = 60_000;

// What the fake doesn't stand in for: the tests of intents, envelopes and the Unlock Log run the real core.
function unchecked(what: string): never {
  throw new Error(`the fake core checks no ${what}: test them with the real core`);
}

function sha256(...parts: (Uint8Array | string)[]): Uint8Array {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(part);
  }
  return new Uint8Array(hash.digest());
}

/** A fake head: what the fake core decodes, and what makes it refuse. */
export interface FakeHead {
  readonly seq: number;
  /** The listed devices' ids, base64url of 16 bytes. */
  readonly devices: readonly string[];
  /** A head that lists a dev device, which a production verifier refuses. */
  readonly dev?: boolean;
  /** A code decoding refuses it with. */
  readonly undecodable?: string;
  /** A code verifying a chain with it refuses with. */
  readonly refuse?: string;
  /** Makes heads that are otherwise the same differ. */
  readonly salt?: string;
  /** Bytes to pad the head with, to reach a size. */
  readonly pad?: number;
  /** A genesis's identity key, base64url; `FAKE_IDENTITY` unless given. */
  readonly identity?: string;
  /** The `until` of each web entry the head lists. */
  readonly webUntil?: readonly number[];
  /** The ids of the web entries the head lists, base64url; each is also in `devices`. */
  readonly web?: readonly string[];
  /** The scope and epoch of each epoch entry the head lists, and when it starts if it says: the six scopes at epoch 1, started long ago, unless given. */
  readonly epochs?: readonly { readonly scope: string; readonly epoch: number; readonly from?: number }[];
  /** The device the head names as the home, base64url of 16 bytes: a home head. */
  readonly home?: string;
  /** The device whose presence key signed the device-change statement the head carries, base64url of 16 bytes (the fake's key id is its device's id). */
  readonly changeBy?: string;
  /** The time the device-change statement says it was made, in ms; 0 unless given. */
  readonly changeAt?: number;
  /** The id of the head before it, base64url, as its `prev`; none unless given, which only the hold reads (rule 199). */
  readonly prev?: string;
  /** The id of the recovery wrap it names, base64url of 32 bytes. */
  readonly wrap?: string;
  /** A head that carries `recovery`: the chain commits a recovery key from it on. */
  readonly recovery?: boolean;
  /** A head that carries an authority (`trusted`), or a rotation head (`rotation`), which keeps the one device it lists; plain unless given. */
  readonly kind?: "trusted" | "rotation";
  /** A head that carries statements though it says no `kind`: one whose statements don't verify, with `refuse`. */
  readonly signers?: boolean;
  /** A genesis that lists a `biometric` key: the chain's trusted set is not empty from it on. */
  readonly biometric?: boolean;
  /** The known keys it lists, by any label; the listed devices' ids unless given. */
  readonly keys?: readonly string[];
  /** A rotation head's rotation epochs, by scope. */
  readonly floors?: readonly { readonly scope: string; readonly epoch: number }[];
  /**
   * A head that changes the trusted set (crypto objects rule 331), which a line states with a `set` statement; a rotation head moves the line too. Only a head with a
   * trusted signer's statement (`kind`) or a device change (`changeBy`) can: `fakeHead` makes no other.
   */
  readonly changesSet?: boolean;
}

/** The identity key a fake genesis names unless told otherwise, and the one the test helpers sign in with. */
export const FAKE_IDENTITY = new Uint8Array(32).fill(7);

export function fakeHead(head: FakeHead): Uint8Array {
  if (head.changesSet === true && head.kind === undefined && head.changeBy === undefined) {
    throw new Error("a fake head that changes the trusted set needs `kind` or `changeBy`: no real head does it with neither");
  }
  const { pad = 0, ...rest } = head;
  return new TextEncoder().encode(JSON.stringify({ fake: "head", ...rest, padding: "x".repeat(pad) }));
}

/** The six scopes a web device may hold (crypto objects rule 253), each at epoch 1: the epochs a fake head lists unless it names its own. */
export const FAKE_SCOPES = ["connectors", "conversation", "core", "files", "profile", "vault"];

/** The recipient a fake head gives a web entry: KEM 32 and a key id of its own, which a fake scope wrap is sealed to. */
export function fakeRecipient(device: string): { readonly kem: number; readonly kid: Uint8Array } {
  return { kem: 32, kid: sha256("fake-recipient", device) };
}

export function fakeHeadId(head: Uint8Array): Uint8Array {
  return sha256("head-id", head);
}

/** The identity key a fake chain has after `rotations` rotation heads: `FAKE_IDENTITY` before any. */
export function fakeIdentity(rotations: number): Uint8Array {
  return rotations === 0 ? FAKE_IDENTITY : sha256("identity", String(rotations));
}

/** A fake peer card: what the fake core checks of one against a fake chain (crypto objects rule 347). */
export interface FakeCard {
  /** The account it names, base64url. */
  readonly account: string;
  readonly epoch: number;
  /** The rotation heads the chain held when its identity signed it; 0 unless given. A card of fewer than the chain holds is `old_identity`. */
  readonly rotations?: number;
  /** A code verifying it refuses with. */
  readonly refuse?: string;
  /** A code decoding it refuses with. */
  readonly undecodable?: string;
  readonly salt?: string;
  readonly pad?: number;
}

/**
 * A fake signed peer item (crypto objects rule 351): the accounts and the epoch it names, and `key`, which stands for the key that signed
 * it. The fake's `checkPeerItem` takes it under a fake card of its `from` and its epoch whose `salt` is that `key` (none is the empty one).
 */
export interface FakeItem {
  /** The account it says signed it, base64url. */
  readonly from: string;
  /** The account it is for, base64url. */
  readonly to: string;
  readonly epoch: number;
  readonly key?: string;
  /** What it says, and when: nothing checks either. */
  readonly words?: string;
  readonly at?: number;
  /** A code decoding it refuses with. */
  readonly undecodable?: string;
  readonly pad?: number;
}

export function fakeItem(item: FakeItem): Uint8Array {
  const { pad = 0, ...rest } = item;
  return new TextEncoder().encode(JSON.stringify({ fake: "item", ...rest, padding: "x".repeat(pad) }));
}

function fakeItemNames(item: Uint8Array): CoreResult<PeerItemNames> {
  const raw = parse(item, "item");
  if (raw === undefined) {
    return { ok: false, code: "malformed" };
  }
  if (typeof raw.undecodable === "string") {
    return { ok: false, code: raw.undecodable };
  }
  const [from, to] = [decodeBase64url(String(raw.from)), decodeBase64url(String(raw.to))];
  if (from === undefined || to === undefined || from.length !== 32 || to.length !== 32 || Buffer.from(from).equals(Buffer.from(to))) {
    return { ok: false, code: "invalid_object" };
  }
  return { ok: true, from, to, epoch: Number(raw.epoch) };
}

/** The peer signing key the fake reads from a fake card of `salt`: 32 bytes, one per salt. */
export function fakeCardKey(salt: string): Uint8Array {
  return sha256("fake-peer-signing-key", salt);
}

export function fakeCard(card: FakeCard): Uint8Array {
  const { pad = 0, ...rest } = card;
  return new TextEncoder().encode(JSON.stringify({ fake: "card", ...rest, padding: "x".repeat(pad) }));
}

/** A fake talk card: what the fake core checks of one against a fake chain (crypto objects rule 376). */
export interface FakeTalkCard {
  /** The account it names, base64url. */
  readonly account: string;
  readonly n: number;
  /** The rotation heads the card says its chain holds; 0 unless given. */
  readonly rotations?: number;
  /** The rotation heads the chain held when its identity signed it: as `rotations` unless given. Of fewer than the chain holds is `old_identity`. */
  readonly signed?: number;
  /** A code verifying it refuses with. */
  readonly refuse?: string;
  readonly salt?: string;
  /** The identity that signed it is `fakeIdentityOf(signer)`, for `checkChatMessage` alone; `fakeIdentity(signed)` unless given. */
  readonly signer?: string;
}

export function fakeTalkCard(card: FakeTalkCard): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ fake: "talk-card", ...card }));
}

/**
 * A fake signed chat message (crypto objects rule 379): its chat, its sender, the number of the card it names, and `key`, which stands for the talk
 * signing key that signed it. The fake's `checkChatMessage` takes it under a fake talk card of its sender and that number whose `salt` is that `key`.
 */
export interface FakeChatMessage {
  readonly chat: string;
  /** The sender, base64url. */
  readonly from: string;
  readonly rotations?: number;
  readonly n?: number;
  readonly key?: string;
  /** What it says: nothing checks it. */
  readonly words?: string;
  /** A code decoding it refuses with. */
  readonly undecodable?: string;
  readonly pad?: number;
}

export function fakeChatMessage(message: FakeChatMessage): Uint8Array {
  const { pad = 0, ...rest } = message;
  return new TextEncoder().encode(JSON.stringify({ fake: "chat-message", ...rest, padding: "x".repeat(pad) }));
}

function fakeMessageNames(message: Uint8Array): CoreResult<ChatMessageNames> {
  const raw = parse(message, "chat-message");
  if (raw === undefined) {
    return { ok: false, code: "malformed" };
  }
  if (typeof raw.undecodable === "string") {
    return { ok: false, code: raw.undecodable };
  }
  const from = decodeBase64url(String(raw.from));
  if (from === undefined || from.length !== 32 || typeof raw.chat !== "string") {
    return { ok: false, code: "invalid_object" };
  }
  return { ok: true, chat: raw.chat, from, card: { rotations: Number(raw.rotations ?? 0), n: Number(raw.n ?? 1) } };
}

/** The name the fake gives the direct chat of two accounts: `d.` and 43 characters, the same whichever is given first (crypto objects rule 377). */
export function fakeDirectChat(a: Uint8Array, b: Uint8Array): string {
  const [low, high] = Buffer.compare(Buffer.from(a), Buffer.from(b)) < 0 ? [a, b] : [b, a];
  return `d.${encodeBase64url(sha256("direct-chat", low, high))}`;
}

/** A fake line statement: what the fake core checks of one against a fake chain and the line held (crypto objects rules 356 and 358). */
export interface FakeStatement {
  /** The account it names, base64url. */
  readonly account: string;
  readonly n: number;
  readonly step: "first" | "set" | "rotate";
  /** The `seq` of the head it states: the genesis, or a head that changed the trusted set or rotated. */
  readonly seq: number;
  /** When it says it was signed. */
  readonly at: number;
  /** The id of the statement before it, base64url; none for number 0. */
  readonly prev?: string;
  /** A code verifying it refuses with: `unknown_key` for one a key outside the set signed, `bad_signature`. */
  readonly refuse?: string;
  readonly salt?: string;
  readonly pad?: number;
  /** The rotation heads it says its chain held at it, 0 unless given; it says the identity is `fakeIdentity` of them, or `fakeIdentityOf(identity)`. */
  readonly rotations?: number;
  readonly identity?: string;
}

/** An identity key named by a word, for a fake statement or talk card whose identity isn't the one its count of rotations gives. */
export function fakeIdentityOf(word: string): Uint8Array {
  return sha256("identity-of", word);
}

export function fakeStatement(statement: FakeStatement): Uint8Array {
  const { pad = 0, ...rest } = statement;
  return new TextEncoder().encode(JSON.stringify({ fake: "line", ...rest, padding: "x".repeat(pad) }));
}

export function fakeStatementId(statement: Uint8Array): Uint8Array {
  return sha256("line-id", statement);
}

/** How far ahead of the verifier's clock a first statement may be signed (crypto objects rule 358, step 4). */
const LINE_AHEAD_MS = 120_000;

// The heads of a fake chain a line states: the genesis, each head that says it changes the trusted set, and each rotation head.
function movingHeads(chain: readonly Uint8Array[]): { readonly seq: number; readonly rotation: boolean }[] {
  return chain.flatMap((head, seq) => {
    const raw = parse(head, "head") ?? {};
    const rotation = raw.kind === "rotation";
    return seq === 0 || rotation || raw.changesSet === true ? [{ seq, rotation }] : [];
  });
}

function fakeLineState(chain: readonly Uint8Array[]): LineState {
  const moving = movingHeads(chain);
  const last = moving.at(-1) ?? { seq: 0, rotation: false };
  const rotations = moving.filter((head) => head.rotation).length;
  return { seq: last.seq, rotation: last.rotation, rotations, identity: fakeIdentity(rotations) };
}

// Rule 347 as the fake reads a fake card, in the rule's order: the account, the identity that signed it, the last head's `peers` entry, the floor.
function fakeVerifiedCard(chain: readonly Uint8Array[], account: Uint8Array, card: Uint8Array): CoreResult<{ readonly epoch: number }> {
  const raw = parse(card, "card");
  if (raw === undefined) {
    return { ok: false, code: "malformed" };
  }
  if (typeof raw.undecodable === "string") {
    return { ok: false, code: raw.undecodable };
  }
  if (raw.account !== encodeBase64url(account)) {
    return { ok: false, code: "wrong_account" };
  }
  if (typeof raw.refuse === "string") {
    return { ok: false, code: raw.refuse };
  }
  const { rotations } = fakeLineState(chain);
  const signed = typeof raw.rotations === "number" ? raw.rotations : 0;
  if (signed !== rotations) {
    return { ok: false, code: signed < rotations ? "old_identity" : "bad_signature" };
  }
  const epoch = Number(raw.epoch);
  const last = decodeHead(chain.at(-1) ?? new Uint8Array());
  if (!last.ok || !last.epochs.some((entry) => entry.scope === "peers" && entry.epoch === epoch)) {
    return { ok: false, code: "key_mismatch" };
  }
  const floor = fakeTrust(chain).rotation?.floors.find((each) => each.scope === "peers")?.epoch ?? 0;
  return epoch < floor ? { ok: false, code: "rotated_epoch" } : { ok: true, epoch };
}

// Rule 376 as the fake reads a fake talk card, in the rule's order: the account, the identity that signed it, the count of rotations.
function fakeVerifiedTalkCard(
  chain: readonly Uint8Array[],
  account: Uint8Array,
  card: Uint8Array,
): CoreResult<{ readonly rotations: number; readonly n: number }> {
  const raw = parse(card, "talk-card");
  if (raw === undefined) {
    return { ok: false, code: "malformed" };
  }
  if (raw.account !== encodeBase64url(account)) {
    return { ok: false, code: "wrong_account" };
  }
  if (typeof raw.refuse === "string") {
    return { ok: false, code: raw.refuse };
  }
  const held = fakeLineState(chain).rotations;
  const rotations = typeof raw.rotations === "number" ? raw.rotations : 0;
  const signed = typeof raw.signed === "number" ? raw.signed : rotations;
  if (signed !== held) {
    return { ok: false, code: signed < held ? "old_identity" : "bad_signature" };
  }
  return rotations === held ? { ok: true, rotations, n: Number(raw.n) } : { ok: false, code: "stale_card" };
}

interface ReadStatement {
  readonly bytes: Uint8Array;
  readonly raw: Record<string, unknown>;
  readonly n: number;
  readonly seq: number;
  readonly at: number;
}

// Fake statements as decoded, or the code that refuses the first that isn't one of `account`'s.
function readStatements(account: Uint8Array, list: readonly Uint8Array[]): ReadStatement[] | string {
  const read: ReadStatement[] = [];
  for (const bytes of list) {
    const raw = parse(bytes, "line");
    if (raw === undefined) {
      return "malformed";
    }
    if (raw.account !== encodeBase64url(account)) {
      return "wrong_account";
    }
    read.push({ bytes, raw, n: Number(raw.n), seq: Number(raw.seq), at: Number(raw.at) });
  }
  return read;
}

// Rule 356 as the fake reads it: each statement against the one before, or as a first statement, then the refusal it says of itself.
function lineRefusal(line: readonly ReadStatement[]): string | undefined {
  for (const [index, statement] of line.entries()) {
    const before = line[index - 1];
    const isFirst = statement.raw.step === "first";
    const follows = before !== undefined && statement.raw.prev === encodeBase64url(fakeStatementId(before.bytes));
    if (statement.n !== index || (index === 0 ? !isFirst : isFirst || !follows)) {
      return "line_broken";
    }
    if (typeof statement.raw.refuse === "string") {
      return statement.raw.refuse;
    }
  }
  return undefined;
}

// Rule 358's step 3 as the fake reads it: the tip states the last head that moved the line, and each statement before it the one before.
function statesChain(chain: readonly Uint8Array[], line: readonly ReadStatement[]): boolean {
  const moving = movingHeads(chain);
  const stated = moving.slice(moving.length - line.length);
  return (
    stated.length === line.length &&
    line.every((statement, index) => {
      const head = stated[index];
      return head !== undefined && statement.seq === head.seq && (index === 0 || (statement.raw.step === "rotate") === head.rotation);
    })
  );
}

// Rule 358's step 4 as the fake reads it: what refuses a new first statement that passed the rest.
function firstRefusal(first: ReadStatement, heldFirst: ReadStatement | undefined, now: number): string | undefined {
  if (heldFirst !== undefined && Buffer.from(heldFirst.bytes).equals(first.bytes)) {
    return "line_broken";
  }
  if (heldFirst !== undefined && first.at <= heldFirst.at) {
    return "stale_line";
  }
  return first.at > now + LINE_AHEAD_MS ? "not_yet_valid" : undefined;
}

// Rule 358 as the fake reads fake statements: the counts, each statement's form and account, each against the one before, each against the
// heads that move the line, and a first statement's own refusals last.
function fakeVerifiedLine(
  chain: readonly Uint8Array[],
  account: Uint8Array,
  check: { readonly held: readonly Uint8Array[]; readonly statements: readonly Uint8Array[]; readonly now: number },
): CoreResult<VerifiedLine> {
  const refuse = (code: string): CoreResult<VerifiedLine> => ({ ok: false, code });
  if (check.held.length > chain.length || check.statements.length > chain.length) {
    return refuse("too_large");
  }
  const held = readStatements(account, check.held);
  if (typeof held === "string") {
    return refuse(held);
  }
  const fresh = readStatements(account, check.statements);
  if (typeof fresh === "string") {
    return refuse(fresh);
  }
  const [first] = fresh;
  const begins = first?.raw.step === "first";
  const line = begins ? fresh : [...held, ...fresh];
  const tip = line.at(-1);
  if (tip === undefined) {
    return refuse("stale_line");
  }
  const refused =
    lineRefusal(line) ?? chainRefusal(chain, line, begins) ?? (begins && first !== undefined ? firstRefusal(first, held[0], check.now) : undefined);
  if (refused !== undefined) {
    return refuse(refused);
  }
  return { ok: true, n: tip.n, line: fakeStatementId(tip.bytes), replaced: begins && held.length > 0 };
}

// A line that says what the chain doesn't, or a first statement that isn't alone (rule 358, steps 3 and 4).
function chainRefusal(chain: readonly Uint8Array[], line: readonly ReadStatement[], begins: boolean): string | undefined {
  return !statesChain(chain, line) || (begins && line.length !== 1) ? "line_mismatch" : undefined;
}

/** A fake envelope: the header the fake core decodes, with the bytes of its context written as `{ "$bytes": base64url }`. */
export interface FakeEnvelope {
  readonly kid: Uint8Array;
  readonly kem: number;
  readonly ctx: Readonly<Record<string, string | number | Uint8Array>>;
  /** A code decoding refuses it with. */
  readonly undecodable?: string;
  /** An authenticated envelope (crypto objects rule 36), as a recovery wrap is. */
  readonly auth?: boolean;
}

/** A whole fake envelope's id, which a fake head's `wrap` names. */
export function fakeEnvelopeId(envelope: Uint8Array): Uint8Array {
  return sha256("envelope-id", envelope);
}

const BYTES_KEY = "$bytes";

export function fakeEnvelope(envelope: FakeEnvelope): Uint8Array {
  const ctx = Object.fromEntries(
    Object.entries(envelope.ctx).map(([name, value]) => [name, value instanceof Uint8Array ? { [BYTES_KEY]: encodeBase64url(value) } : value]),
  );
  return new TextEncoder().encode(
    JSON.stringify({
      fake: "envelope",
      kid: encodeBase64url(envelope.kid),
      kem: envelope.kem,
      ctx,
      ...(envelope.undecodable === undefined ? {} : { undecodable: envelope.undecodable }),
      ...(envelope.auth === true ? { auth: true } : {}),
    }),
  );
}

// The web entries a fake head names: its `web`, else the first devices it lists.
function namesOf(raw: Record<string, unknown>): string[] {
  if (Array.isArray(raw.web)) {
    return raw.web.map(String);
  }
  return Array.isArray(raw.devices) ? raw.devices.map(String) : [];
}

// A fake envelope's context as the real core decodes one: bytes as bytes, the rest as written.
function decodedValue(value: unknown): Record<string, string | number | Uint8Array> {
  const out: Record<string, string | number | Uint8Array> = {};
  for (const [name, member] of Object.entries(typeof value === "object" && value !== null ? value : {})) {
    out[name] =
      typeof member === "object" && member !== null && "$bytes" in member
        ? (decodeBase64url(String(member.$bytes)) ?? new Uint8Array())
        : (member as string | number);
  }
  return out;
}

/** A fake request proof: the device that made it and the digest of the request it was made for. */
export interface FakeProof {
  readonly device: string;
  readonly request: Uint8Array;
  readonly at: number;
  readonly nonce: Uint8Array;
  readonly refuse?: string;
  readonly role?: string;
}

export function fakeProof(proof: FakeProof): Uint8Array {
  const { request, nonce, ...rest } = proof;
  return new TextEncoder().encode(JSON.stringify({ fake: "proof", ...rest, request: encodeBase64url(request), nonce: encodeBase64url(nonce) }));
}

/** The fake signature over a service request's signed string: a hash of the key and the string, made 64 bytes long. */
export function fakeServiceSignature(publicKey: Uint8Array, signed: string): Uint8Array {
  const half = sha256(publicKey, signed);
  return Uint8Array.from([...half, ...half]);
}

/** Rule 141's signed text for a place token, as the fake signs and checks it. */
export function fakePlaceInput(env: string, place: Omit<PlaceToken, "sig">): string {
  return ["sylo-place/1", env, place.key, String(place.at), place.country, place.region ?? "", place.city ?? ""].join("\n");
}

/** A place token the edge's key would make, signed the fake way under `publicKey`. */
export function fakePlace(env: string, publicKey: Uint8Array, place: Omit<PlaceToken, "sig">): PlaceToken {
  return { ...place, sig: encodeBase64url(fakeServiceSignature(publicKey, fakePlaceInput(env, place))) };
}

/** A fake intent: what the fake core decodes and verifies, and what makes it refuse. */
export interface FakeIntent {
  readonly kind: string;
  /** Base64url of its 32-byte id. */
  readonly id: string;
  readonly nbf: number;
  readonly exp: number;
  readonly scopes: readonly { readonly scope: string; readonly epoch: number }[];
  readonly reads: number;
  /** The device whose key signed it, base64url of its id, and that key's role: `biometric` unless given. */
  readonly by: string;
  readonly role?: string;
  /** A code verifying it refuses with. */
  readonly refuse?: string;
}

export function fakeIntent(intent: FakeIntent): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ fake: "intent", ...intent }));
}

const PLACE_SKEW_MS = 120_000;

function parse(bytes: Uint8Array, kind: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return typeof value === "object" && value !== null && Reflect.get(value, "fake") === kind ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function decodeHead(bytes: Uint8Array): CoreResult<DecodedHead & { readonly raw: Record<string, unknown>; readonly changeBy: Uint8Array | null }> {
  const raw = parse(bytes, "head");
  if (raw === undefined) {
    return { ok: false, code: "malformed" };
  }
  if (typeof raw.undecodable === "string") {
    return { ok: false, code: raw.undecodable };
  }
  const devices = Array.isArray(raw.devices) ? raw.devices.map((device) => decodeBase64url(String(device)) ?? new Uint8Array()) : [];
  const seq = Number(raw.seq);
  const identity = seq === 0 ? (decodeBase64url(typeof raw.identity === "string" ? raw.identity : encodeBase64url(FAKE_IDENTITY)) ?? null) : null;
  const untils = Array.isArray(raw.webUntil) ? raw.webUntil.map(Number) : [];
  // A head that gives `webUntil` without naming its web entries means the first devices it lists.
  const names = namesOf(raw);
  const web = Array.from({ length: Array.isArray(raw.web) ? raw.web.length : untils.length }, (_, at) => ({
    id: decodeBase64url(names[at] ?? "") ?? new Uint8Array(),
    until: untils[at] ?? 0,
    recipient: fakeRecipient(names[at] ?? ""),
  }));
  const epochs = Array.isArray(raw.epochs)
    ? raw.epochs.map((entry) => ({ scope: String(Reflect.get(entry, "scope")), epoch: Number(Reflect.get(entry, "epoch")) }))
    : FAKE_SCOPES.map((scope) => ({ scope, epoch: 1 }));
  const changeBy = typeof raw.changeBy === "string" ? (decodeBase64url(raw.changeBy) ?? null) : null;
  return { ok: true, seq, devices, identity, web, epochs, ...rotationOf(raw), change: changeBy !== null, changeBy, raw };
}

// What a root key rotation reads of a fake head: the head before, the wrap named, `recovery`, `!rotate` and the known keys' labels.
function rotationOf(raw: Record<string, unknown>): Pick<DecodedHead, "prev" | "wrap" | "recovery" | "signers" | "rotation" | "keys"> {
  const bytesOf = (value: unknown) => (typeof value === "string" ? (decodeBase64url(value) ?? null) : null);
  const listed = Array.isArray(raw.devices) ? raw.devices.map(String) : [];
  const keys = Array.isArray(raw.keys) ? raw.keys.map(String) : listed;
  // A fake head carries statements when it says what it is, or says so outright (`signers`, for one whose statements don't verify).
  const signers = raw.kind !== undefined || raw.signers === true;
  return { prev: bytesOf(raw.prev), wrap: bytesOf(raw.wrap), recovery: raw.recovery === true, signers, rotation: raw.kind === "rotation", keys };
}

const SERVICE_HEADERS = ["sylo-key", "sylo-account", "sylo-time", "sylo-nonce", "sylo-signature"] as const;

// Rule 15's step 1 as the fake reads it: each header once, in its format.
function readServiceHeaders(headers: Readonly<Record<string, readonly string[]>>): (VerifiedServiceRequest & { readonly signature: string }) | undefined {
  const values = SERVICE_HEADERS.map((name) => (headers[name]?.length === 1 ? headers[name][0] : undefined));
  const [key = "", account = "", time = "", nonce = "", signature = ""] = values;
  const intents = headers["sylo-intent"];
  const intent = intents?.length === 1 ? decodeBase64url(intents[0] ?? "") : undefined;
  const accountBytes = decodeBase64url(account);
  const nonceBytes = decodeBase64url(nonce);
  const wellFormed =
    !values.includes(undefined) &&
    /^(?:0|[1-9][0-9]{0,15})$/.test(time) &&
    accountBytes?.length === 32 &&
    nonceBytes?.length === 16 &&
    (intents === undefined || intent?.length === 32);
  if (!wellFormed || accountBytes === undefined || nonceBytes === undefined) {
    return undefined;
  }
  return { key, account: accountBytes, intent: intent ?? null, nonce: nonceBytes, time: Number(time), signature };
}

export class FakeCore implements Core {
  readonly environment: Environment;
  /** How many chains the backend asked to verify, so a test can see a check was skipped. */
  chainsVerified = 0;

  constructor(environment: Environment = "local") {
    this.environment = environment;
  }

  verifyServiceRequest(request: ServiceRequest): CoreResult<VerifiedServiceRequest> {
    const headers = readServiceHeaders(request.headers);
    if (headers === undefined) {
      return { ok: false, code: "service_auth_malformed" };
    }
    const publicKey = request.keys.get(headers.key);
    if (publicKey === undefined) {
      return { ok: false, code: "unknown_service_key" };
    }
    const signed = serviceString({
      env: this.environment,
      key: headers.key,
      method: request.method,
      target: request.target,
      account: encodeBase64url(headers.account),
      intent: headers.intent === null ? undefined : encodeBase64url(headers.intent),
      time: String(headers.time),
      nonce: encodeBase64url(headers.nonce),
      bodyDigest: encodeBase64url(request.bodyDigest),
    });
    if (headers.signature !== encodeBase64url(fakeServiceSignature(publicKey, signed))) {
      return { ok: false, code: "bad_signature" };
    }
    if (Math.abs(headers.time - request.now) > SKEW_MS) {
      return { ok: false, code: "stale_request" };
    }
    const { signature: _signature, ...verified } = headers;
    return { ok: true, ...verified };
  }

  decodeBundleHead(head: Uint8Array): CoreResult<DecodedHead> {
    const decoded = decodeHead(head);
    return decoded.ok
      ? {
          ok: true,
          seq: decoded.seq,
          devices: decoded.devices,
          identity: decoded.identity,
          web: decoded.web,
          epochs: decoded.epochs,
          prev: decoded.prev,
          wrap: decoded.wrap,
          recovery: decoded.recovery,
          signers: decoded.signers,
          change: decoded.changeBy !== null,
          rotation: decoded.rotation,
          keys: decoded.keys,
        }
      : decoded;
  }

  headChange(head: Uint8Array): { readonly by: Uint8Array; readonly at: number } | null {
    const decoded = decodeHead(head);
    if (!decoded.ok || decoded.changeBy === null) {
      return null;
    }
    return { by: decoded.changeBy, at: typeof decoded.raw.changeAt === "number" ? decoded.raw.changeAt : 0 };
  }

  /** What the fake's memory reads; a test sets it to see the backend give memory back. */
  memoryBytes = 0;
  /** Past this, `relieve` replaces the fake's instance. */
  relieveAbove = Number.POSITIVE_INFINITY;
  /** How many times `relieve` did. */
  relieved = 0;

  relieve(_now: number): boolean {
    if (this.memoryBytes <= this.relieveAbove) {
      return false;
    }
    this.renew();
    this.memoryBytes = 0;
    this.relieved += 1;
    return true;
  }

  checkPublicKey(key: Uint8Array): boolean {
    return isAcceptableEd25519Key(key);
  }

  /** A fake envelope (`fakeEnvelope`) decodes to its header; any other bytes are not an envelope, as the real core says of bytes that aren't one. */
  decodeEnvelope(prefix: Uint8Array, length: number): CoreResult<DecodedEnvelope> {
    const raw = parse(prefix, "envelope");
    if (raw === undefined) {
      return { ok: false, code: "malformed" };
    }
    if (typeof raw.undecodable === "string") {
      return { ok: false, code: raw.undecodable };
    }
    const kid = decodeBase64url(String(raw.kid)) ?? new Uint8Array();
    const header = { kid, kem: Number(raw.kem), ctx: decodedValue(raw.ctx), ...(raw.auth === true ? { auth: true } : {}) } as DecodedEnvelope["header"];
    // Only an authenticated fake has an id: the fake's other envelopes are read by their headers alone.
    return { ok: true, header, headerLength: prefix.length, id: raw.auth === true && prefix.length === length ? fakeEnvelopeId(prefix) : null };
  }

  decodeIntent(intent: Uint8Array): CoreResult<DecodedIntent> {
    const raw = parse(intent, "intent");
    if (raw === undefined) {
      return unchecked("intents but the fake's own");
    }
    return { ok: true, kind: String(raw.kind), parent: null, routine: null, task: null };
  }

  /** Rule 141 as the fake reads it: an edge key's fake signature over the token's text, within two minutes. */
  verifyPlace(check: {
    readonly keys: ReadonlyMap<string, { readonly pk: Uint8Array; readonly caller: KeyCaller }>;
    readonly now: number;
    readonly place: PlaceToken;
  }): CoreResult<VerifiedPlace> {
    const { place } = check;
    const key = check.keys.get(place.key);
    const signed = key === undefined ? undefined : encodeBase64url(fakeServiceSignature(key.pk, fakePlaceInput(this.environment, place)));
    if (!/^[A-Z0-9]{2}$/.test(place.country) || key?.caller !== "edge" || signed !== place.sig || Math.abs(place.at - check.now) > PLACE_SKEW_MS) {
      return { ok: false, code: "place_refused" };
    }
    return { ok: true, country: place.country, region: place.region ?? null, city: place.city ?? null };
  }

  receiptBy(): Uint8Array | null {
    return unchecked("receipts");
  }

  decodeManifest(): CoreResult<DecodedManifest> {
    return unchecked("manifests");
  }

  decodePart(): CoreResult<DecodedPart> {
    return unchecked("package parts");
  }

  readPackageFileList(): CoreResult<{ readonly files: number }> {
    return unchecked("package file lists");
  }

  activationSigner(): Uint8Array | null {
    return unchecked("activation keys");
  }

  keyId(): Uint8Array {
    return unchecked("key ids");
  }

  logHash(): Uint8Array {
    return unchecked("Unlock Log hashes");
  }

  // The real lookup, from the reference the invite tests check against the people vectors: an invite's lookup is a plain hash, with no key.
  inviteLookup(lookupKey: Uint8Array): Uint8Array {
    return lookupOf(lookupKey);
  }

  decodePeerItem(item: Uint8Array): CoreResult<PeerItemNames> {
    return fakeItemNames(item);
  }

  // A fake card's peer signing key stands for its `salt`, the key a fake item's `key` names (none is the empty one).
  peerCardKey(card: Uint8Array): CoreResult<{ readonly spk: Uint8Array }> {
    const held = parse(card, "card");
    if (held === undefined) {
      return { ok: false, code: "malformed" };
    }
    if (typeof held.undecodable === "string") {
      return { ok: false, code: held.undecodable };
    }
    return { ok: true, spk: fakeCardKey(typeof held.salt === "string" ? held.salt : "") };
  }

  // Rule 359 as the fake reads a fake item and a fake card, in the rule's order: the card, the item, the account, the epoch, the key.
  checkPeerItem(item: Uint8Array, card: Uint8Array): CoreResult<PeerItemNames> {
    const held = parse(card, "card");
    if (held === undefined) {
      return { ok: false, code: "malformed" };
    }
    const names = fakeItemNames(item);
    if (!names.ok) {
      return names;
    }
    if (held.account !== encodeBase64url(names.from)) {
      return { ok: false, code: "wrong_account" };
    }
    if (Number(held.epoch) !== names.epoch) {
      return { ok: false, code: names.epoch > Number(held.epoch) ? "unknown_key" : "stale_sender_key" };
    }
    this.itemChecks += 1;
    const signer = parse(item, "item")?.key ?? "";
    return signer === (held.salt ?? "") ? names : { ok: false, code: "bad_signature" };
  }

  /** How many checks reached an item's signature, the padding ones among them: what a test of rule 208's timing counts. */
  itemChecks = 0;

  padPeerItemCheck(): void {
    this.itemChecks += 1;
  }

  decodeLineStatement(statement: Uint8Array): CoreResult<LineStatementNames> {
    const raw = parse(statement, "line");
    if (raw === undefined) {
      return { ok: false, code: "malformed" };
    }
    const rotations = Number(raw.rotations ?? 0);
    return { ok: true, n: Number(raw.n), rotations, identity: typeof raw.identity === "string" ? fakeIdentityOf(raw.identity) : fakeIdentity(rotations) };
  }

  directChat(a: Uint8Array, b: Uint8Array): CoreResult<{ readonly chat: string }> {
    return Buffer.from(a).equals(Buffer.from(b)) ? { ok: false, code: "wrong_account" } : { ok: true, chat: fakeDirectChat(a, b) };
  }

  decodeChatMessage(message: Uint8Array): CoreResult<ChatMessageNames> {
    return fakeMessageNames(message);
  }

  decodeTalkCard(card: Uint8Array): CoreResult<TalkCardNames> {
    const raw = parse(card, "talk-card");
    const account = raw === undefined ? undefined : decodeBase64url(String(raw.account));
    if (raw === undefined || account === undefined || account.length !== 32) {
      return { ok: false, code: "malformed" };
    }
    return { ok: true, account, rotations: Number(raw.rotations ?? 0), n: Number(raw.n) };
  }

  // Rule 379's `check_chat_message` as the fake reads a fake message and a fake talk card, in the rule's order: the card, the message, the account, the
  // number, the key. The identity that signed the card is `fakeIdentity` of its `signed`, its `rotations` unless that is given.
  checkChatMessage(message: Uint8Array, card: Uint8Array, identity: Uint8Array | null): CoreResult<ChatMessageNames & { readonly cardSigned: boolean | null }> {
    const held = parse(card, "talk-card");
    if (held === undefined) {
      return { ok: false, code: "malformed" };
    }
    const names = fakeMessageNames(message);
    if (!names.ok) {
      return names;
    }
    if (held.account !== encodeBase64url(names.from)) {
      return { ok: false, code: "wrong_account" };
    }
    if (Number(held.rotations ?? 0) !== names.card.rotations || Number(held.n) !== names.card.n) {
      return { ok: false, code: "unknown_key" };
    }
    this.messageChecks += 1;
    if ((parse(message, "chat-message")?.key ?? "") !== (held.salt ?? "")) {
      return { ok: false, code: "bad_signature" };
    }
    const signer = typeof held.signer === "string" ? fakeIdentityOf(held.signer) : fakeIdentity(Number(held.signed ?? held.rotations ?? 0));
    return { ...names, cardSigned: identity === null ? null : Buffer.from(identity).equals(Buffer.from(signer)) };
  }

  /** How many chat messages reached their signature: what a test of rule 240 counts. */
  messageChecks = 0;

  decodeRequestProof(proof: Uint8Array): CoreResult<ProofForm> {
    const raw = parse(proof, "proof");
    if (raw === undefined) {
      return { ok: false, code: "malformed" };
    }
    return { ok: true, at: Number(raw.at), nonce: decodeBase64url(String(raw.nonce)) ?? new Uint8Array() };
  }

  verifyBundle(heads: readonly Uint8Array[], pinned: Pin | null): Promise<CoreResult<VerifiedChain>> {
    return Promise.resolve(this.#check(heads, pinned));
  }

  // The chain's checks, then the pin's (rule 66): another account, a chain that ends before the pinned head, or another head there.
  #check(heads: readonly Uint8Array[], pinned: Pin | null): CoreResult<VerifiedChain> {
    const chain = this.#chain(heads);
    if (!chain.ok || pinned === null) {
      return chain;
    }
    if (!Buffer.from(chain.account).equals(pinned.account)) {
      return { ok: false, code: "wrong_account" };
    }
    if (pinned.seq === undefined || pinned.head === undefined) {
      return chain;
    }
    const at = heads[pinned.seq];
    if (at === undefined) {
      return { ok: false, code: "stale_bundle" };
    }
    return Buffer.from(fakeHeadId(at)).equals(pinned.head) ? chain : { ok: false, code: "bundle_fork" };
  }

  #chain(heads: readonly Uint8Array[]): CoreResult<VerifiedChain> {
    this.chainsVerified += 1;
    if (heads.length === 0) {
      return { ok: false, code: "chain_broken" };
    }
    for (const [index, head] of heads.entries()) {
      const decoded = decodeHead(head);
      if (!decoded.ok) {
        return decoded;
      }
      if (decoded.seq !== index) {
        return { ok: false, code: "chain_broken" };
      }
      if (typeof decoded.raw.refuse === "string") {
        return { ok: false, code: decoded.raw.refuse };
      }
      if (this.environment === "production" && decoded.raw.dev === true) {
        return { ok: false, code: "dev_device" };
      }
    }
    const last = heads.at(-1) ?? new Uint8Array();
    return { ok: true, account: fakeHeadId(heads[0] ?? new Uint8Array()), seq: heads.length - 1, head: fakeHeadId(last) };
  }

  requestDigest(request: { readonly method: string; readonly target: string; readonly bodyDigest: Uint8Array }): Uint8Array {
    return sha256(JSON.stringify([this.environment, request.method, request.target, encodeBase64url(request.bodyDigest)]));
  }

  verifyRequestProof(heads: readonly Uint8Array[], pinned: Pin | null, proof: Uint8Array, request: Uint8Array): Promise<CoreResult<VerifiedProof>> {
    return Promise.resolve(this.#proof(heads, pinned, proof, request));
  }

  #proof(heads: readonly Uint8Array[], pinned: Pin | null, proof: Uint8Array, request: Uint8Array): CoreResult<VerifiedProof> {
    const chain = this.#check(heads, pinned);
    if (!chain.ok) {
      return chain;
    }
    const raw = parse(proof, "proof");
    if (raw === undefined) {
      return { ok: false, code: "malformed" };
    }
    if (typeof raw.refuse === "string") {
      return { ok: false, code: raw.refuse };
    }
    const last = decodeHead(heads.at(-1) ?? new Uint8Array());
    const listed = last.ok ? last.devices.map((device) => encodeBase64url(device)) : [];
    if (!listed.includes(String(raw.device))) {
      return { ok: false, code: "unknown_key" };
    }
    if (raw.request !== encodeBase64url(request)) {
      return { ok: false, code: "wrong_request" };
    }
    return {
      ok: true,
      device: decodeBase64url(String(raw.device)) ?? new Uint8Array(),
      role: typeof raw.role === "string" ? raw.role : "background",
      at: Number(raw.at),
      nonce: decodeBase64url(String(raw.nonce)) ?? new Uint8Array(),
    };
  }

  /** Heads given to `openChain`, all told: how much chain the backend has opened, rather than extended head by head. */
  headsOpened = 0;
  /** Chains the backend holds and hasn't dropped. */
  chainsHeld = 0;
  /** The pin of every chain the backend opened, in order. */
  readonly pinsGiven: (Pin | null)[] = [];
  // Which instance the fake is on: a chain opened on an earlier one is dead, as the real core's are once it renews.
  #instance = 0;

  /** What the real core does on a broken contract: replaces its instance, and every chain the old one held dies with it. */
  renew(): void {
    this.#instance += 1;
    this.chainsHeld = 0;
  }

  openChain(heads: readonly Uint8Array[], pinned: Pin | null): Promise<CoreResult<{ readonly chain: HeldChain }>> {
    return Promise.resolve(this.#open(heads, pinned));
  }

  #open(heads: readonly Uint8Array[], pinned: Pin | null): CoreResult<{ readonly chain: HeldChain }> {
    this.headsOpened += heads.length;
    this.pinsGiven.push(pinned);
    const verified = this.#check(heads, pinned);
    if (!verified.ok) {
      return verified;
    }
    this.chainsHeld += 1;
    const chain: Uint8Array[] = [...heads];
    let last: VerifiedChain = verified;
    const core = this;
    const instance = this.#instance;
    let dropped = false;
    // The real core refuses a dropped handle as a broken contract; so does the fake, so a use of a chain dropped under it shows.
    const live = (): void => {
      if (core.#instance !== instance) {
        throw new Error("a chain of a replaced instance");
      }
      if (dropped) {
        throw new Error("a dropped chain");
      }
    };
    return {
      ok: true,
      chain: {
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
          return core.#instance === instance;
        },
        extend(head) {
          live();
          const extended = core.#chain([...chain, head]);
          if (extended.ok) {
            chain.push(head);
            last = extended;
          }
          return extended;
        },
        verifyRequestProof: (proof, request, need) => {
          live();
          const checked = core.#proof(chain, null, proof, request);
          return checked.ok && need === "presence" && checked.role === "background" ? { ok: false, code: "wrong_key_role" } : checked;
        },
        verifyIntent: (check) => {
          live();
          return fakeVerifiedIntent(check);
        },
        verifyActivationRequest: () => unchecked("activation requests"),
        verifyCancel: (cancel) => {
          live();
          return fakeVerifiedCancel(cancel, chain.at(-1) ?? new Uint8Array());
        },
        // A fake key's id is its device's id: a head names the device it was signed by as `changeBy`.
        keyDevice: (kid) => {
          live();
          const listed = decodeHead(chain.at(-1) ?? new Uint8Array());
          return listed.ok && listed.devices.some((device) => Buffer.from(device).equals(kid)) ? kid : null;
        },
        // A fake epoch entry started long ago unless it says when (`from`), so rule 33 takes the highest of a scope as its one writable epoch.
        epochs: () => {
          live();
          const raw = parse(chain.at(-1) ?? new Uint8Array(), "head")?.epochs;
          const listed: readonly unknown[] = Array.isArray(raw) ? raw : FAKE_SCOPES.map((scope) => ({ scope, epoch: 1 }));
          return listed.map((entry) => {
            const scope = String(Reflect.get(entry as object, "scope"));
            const epoch = Number(Reflect.get(entry as object, "epoch"));
            const from = Reflect.get(entry as object, "from");
            return { scope, epoch, kem: 32, kid: sha256("fake-epoch", scope, String(epoch)), from: typeof from === "number" ? from : epoch };
          });
        },
        links: () => unchecked("epoch links"),
        trust: () => {
          live();
          return fakeTrust(chain);
        },
        lineState: () => {
          live();
          return fakeLineState(chain);
        },
        verifyOwnCard: (card) => {
          live();
          return fakeVerifiedCard(chain, last.account, card);
        },
        verifyOwnTalkCard: (card) => {
          live();
          return fakeVerifiedTalkCard(chain, last.account, card);
        },
        verifyOwnLine: (check) => {
          live();
          return fakeVerifiedLine(chain, last.account, check);
        },
        home: () => {
          live();
          const home = parse(chain.at(-1) ?? new Uint8Array(), "head")?.home;
          return typeof home === "string" ? (decodeBase64url(home) ?? null) : null;
        },
        homeKey: () => unchecked("home devices' keys"),
        leftHome: () => {
          live();
          const homeOf = (head: Uint8Array) => parse(head, "head")?.home;
          if (typeof homeOf(chain.at(-1) ?? new Uint8Array()) === "string") {
            return null;
          }
          const named = [...chain]
            .reverse()
            .map(homeOf)
            .find((home) => typeof home === "string");
          return typeof named === "string" ? (decodeBase64url(named) ?? null) : null;
        },
        // A fake key's id is its device's id, as `keyDevice` reads it.
        backgroundKey: (device) => {
          live();
          const listed = decodeHead(chain.at(-1) ?? new Uint8Array());
          return listed.ok && listed.devices.some((each) => Buffer.from(each).equals(device)) ? device : null;
        },
        verifyHomeMove: () => unchecked("move statements"),
        verifyReceipt: () => unchecked("receipts"),
        sealLogEntry: () => unchecked("Unlock Log entries"),
        drop: () => {
          if (core.#instance === instance && !dropped) {
            core.chainsHeld -= 1;
          }
          dropped = true;
        },
      },
    };
  }
}

// A fake chain's trust: a genesis that says `biometric` has a trusted signer, a head that says `recovery` commits a key, and each head is
// what its `kind` says. A rotation head empties the trusted set but for a committed key.
function fakeTrust(chain: readonly Uint8Array[]): ChainTrust {
  let committed = false;
  let biometric = false;
  let rotation: ChainTrust["rotation"] = null;
  const kinds = chain.map((head, seq): HeadKind => {
    const raw = parse(head, "head") ?? {};
    committed ||= raw.recovery === true;
    if (raw.kind === "rotation") {
      const floors = Array.isArray(raw.floors)
        ? raw.floors.map((floor) => ({ scope: String(Reflect.get(floor, "scope")), epoch: Number(Reflect.get(floor, "epoch")) }))
        : [];
      rotation = { seq, floors };
      biometric = raw.biometric === true;
      return "rotation";
    }
    biometric ||= seq === 0 && raw.biometric === true;
    return raw.kind === "trusted" ? "trusted" : "plain";
  });
  return { committed, trusted: committed || biometric, kinds, rotation };
}

// Rule 70 in the reader role, as the fake reads a fake intent: refused when it says so, cancelled by a record naming it, or outside its times.
function fakeVerifiedIntent(check: {
  readonly intent: Uint8Array;
  readonly now: number;
  readonly cancelled: readonly CancelRecord[];
}): CoreResult<VerifiedIntent> {
  const raw = parse(check.intent, "intent");
  if (raw === undefined) {
    return unchecked("intents but the fake's own");
  }
  const id = decodeBase64url(String(raw.id)) ?? new Uint8Array();
  if (typeof raw.refuse === "string") {
    return { ok: false, code: raw.refuse };
  }
  if (check.cancelled.some((record) => "intent" in record && Buffer.from(record.intent).equals(id))) {
    return { ok: false, code: "cancelled" };
  }
  const nbf = Number(raw.nbf);
  const exp = Number(raw.exp);
  if (check.now < nbf || check.now >= exp) {
    return { ok: false, code: "expired" };
  }
  const scopes = Array.isArray(raw.scopes)
    ? raw.scopes.map((pair) => ({ scope: String(Reflect.get(pair, "scope")), epoch: Number(Reflect.get(pair, "epoch")) }))
    : [];
  const device = decodeBase64url(String(raw.by)) ?? new Uint8Array();
  const role = typeof raw.role === "string" ? raw.role : "biometric";
  return { ok: true, id, root: id, kind: String(raw.kind), scopes, nbf, exp, reads: Number(raw.reads), routine: null, task: null, device, role };
}

/** A fake cancel statement naming an intent, a routine or a task by its id, as the fake core reads one. */
export function fakeCancel(names: "intent" | "routine" | "task" | "device", target: string): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ fake: "cancel", names, target }));
}

function fakeVerifiedCancel(cancel: Uint8Array, last: Uint8Array): CoreResult<VerifiedCancel> {
  const raw = parse(cancel, "cancel");
  if (raw === undefined) {
    return unchecked("cancel statements but the fake's own");
  }
  // A web device's retire (crypto objects rule 258): the device is a web entry of the last head, or `wrong_device`.
  if (raw.names === "device") {
    const device = decodeBase64url(String(raw.target)) ?? new Uint8Array();
    const head = decodeHead(last);
    return head.ok && head.web.some((entry) => Buffer.from(entry.id).equals(device))
      ? { ok: true, names: "device", target: device }
      : { ok: false, code: "wrong_device" };
  }
  const names = raw.names === "routine" || raw.names === "task" ? raw.names : "intent";
  return { ok: true, names, target: names === "intent" ? (decodeBase64url(String(raw.target)) ?? new Uint8Array()) : String(raw.target) };
}
